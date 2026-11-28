import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import * as ytmusic from './src/server/ytmusic.js';
import {
  resolveAudioStream,
  clearStreamCacheForId,
  mp4DurationSec,
} from './src/server/streamResolver.js';
import { fetchSyncedLyrics } from './src/server/lyricsParser.js';
import {
  DICEBEAR_STYLES,
  SUPABASE_ANON_KEY,
  SUPABASE_URL,
  generateUuid,
  getRankFromHours,
  readStatsBoard,
  renderLeaderboardHtml,
  renderProfileHtml,
  writeUserStat,
} from './src/server/statsStore.js';

dotenv.config();

// ---------------------------------------------------------------------------
// Runtime path resolution
// Vercel serverless functions are bundled + relocated (only files listed in
// vercel.json `includeFiles` survive), so __dirname is not reliable there.
// These helpers resolve the asset folders from several candidate roots and
// fall back to an in-memory snapshot when the filesystem has been stripped.
// ---------------------------------------------------------------------------
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROJECT_ROOT = path.resolve(__dirname);
const CANDIDATE_ROOTS = [
  PROJECT_ROOT,
  process.cwd(),
  path.join(process.cwd(), '..'),
  '/var/task',
  '/var/task/user',
  path.join('/var/task', 'user', 'bitriotv3'),
];

function findExistingDir(name: string): string | null {
  for (const root of CANDIDATE_ROOTS) {
    const candidate = path.join(root, name);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        return candidate;
      }
    } catch {
      // ignore unreadable candidates
    }
  }
  return null;
}

const STATIC_DIR = findExistingDir('static');
const TEMPLATES_DIR = findExistingDir('templates');
const PUBLIC_ASSETS_DIR = findExistingDir(path.join('public', 'assets'));

// Last-resort in-memory template cache (keyed by filename) so a stripped
// bundle still renders the UI instead of crashing at request time.
const templateMemoryCache = new Map<string, string>();

const app = express();
const PORT = Number.parseInt(process.env.PORT || '3000', 10);

app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

if (STATIC_DIR) {
  app.use('/static', express.static(STATIC_DIR, { maxAge: '1h', fallthrough: true }));
}
if (PUBLIC_ASSETS_DIR) {
  app.use('/assets', express.static(PUBLIC_ASSETS_DIR, { maxAge: '1d', fallthrough: true }));
}
app.use('/uploads', express.static(path.join(PROJECT_ROOT, 'uploads')));

// In-memory cache index matching /api/cache/* endpoints cleanly on serverless/ephemeral filesystems
const memoryCacheIndex: Array<{ id: string; metadata: any; lyrics?: any; cachedAt: number }> = [];
let externalAuthSession: { timestamp: number; data: any } | null = null;

function renderHtmlTemplate(templateName: string): string {
  let html = templateMemoryCache.get(templateName);
  if (html === undefined) {
    const candidates: string[] = [];
    if (TEMPLATES_DIR) candidates.push(path.join(TEMPLATES_DIR, templateName));
    candidates.push(path.join(PROJECT_ROOT, 'templates', templateName));
    candidates.push(path.join(process.cwd(), 'templates', templateName));
    for (const filePath of candidates) {
      try {
        if (fs.existsSync(filePath)) {
          html = fs.readFileSync(filePath, 'utf-8');
          break;
        }
      } catch {
        // try next candidate
      }
    }
    if (html === undefined) {
      // Graceful degradation instead of FUNCTION_INVOCATION_FAILED
      return `<!doctype html><html><head><meta charset="utf-8"><title>BeatRiot</title></head>
<body style="font-family:system-ui;background:#0b0b0f;color:#fff;display:grid;place-items:center;height:100vh;margin:0">
<div style="text-align:center"><h1>BeatRiot</h1><p>Template "${templateName}" is missing from this deployment.</p>
<p style="opacity:.6">Redeploy with the repository root as project root.</p></div></body></html>`;
    }
    templateMemoryCache.set(templateName, html);
  }
  const cacheBust = Date.now().toString();
  html = html.replace(
    /\{\{\s*url_for\('static',\s*filename='([^']+)'\)\s*\}\}\?v=\{\{[^}]+\}\}/g,
    `/static/$1?v=${cacheBust}`
  );
  html = html.replace(
    /\{\{\s*url_for\('static',\s*filename='([^']+)'\)\s*\}\}/g,
    '/static/$1'
  );
  // Jinja-only expressions that have no direct equivalent (e.g. random seeds)
  html = html.replace(/\{\{[^}]*\}\}/g, '');
  html = html.replace(/\{%[^%]*%\}/g, '');
  return html;
}

app.get('/', (_req, res) => {
  res.type('html').send(renderHtmlTemplate('index.html'));
});

app.get(['/landing', '/download', '/releases', '/mobile'], (_req, res) => {
  res.type('html').send(renderHtmlTemplate('landing.html'));
});

app.get(['/favicon.ico', '/favicon.png'], (_req, res) => {
  const iconCandidates = [
    PUBLIC_ASSETS_DIR
      ? path.join(PUBLIC_ASSETS_DIR, 'aistudio', 'WhatsApp_Image_2026-11-28_at_23.58.01_a0cca9a0.jpeg')
      : null,
    PUBLIC_ASSETS_DIR ? path.join(PUBLIC_ASSETS_DIR, 'aistudio') : null,
    STATIC_DIR ? path.join(STATIC_DIR, 'icon.png') : null,
    path.join(PROJECT_ROOT, 'static', 'icon.png'),
  ].filter(Boolean) as string[];
  for (const candidate of iconCandidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return res.sendFile(candidate);
      }
    } catch {
      // try next candidate
    }
  }
  return res.status(204).end();
});

app.get('/robots.txt', (_req, res) => {
  res
    .type('text/plain')
    .send('User-agent: *\nAllow: /\nSitemap: https://airbeats.xyz/sitemap.xml\n');
});

app.get('/sitemap.xml', (_req, res) => {
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://airbeats.xyz/</loc>
    <lastmod>2026-06-30</lastmod>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
</urlset>`);
});

// ==================== SEARCH & BROWSE API ====================

app.get('/api/search/songs', async (req, res) => {
  const query = String(req.query.query || '').trim();
  if (!query) return res.json({ success: false, data: [] });
  try {
    const results = await ytmusic.searchSongs(query);
    return res.json({ success: true, data: { results } });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Search failed' });
  }
});

app.get('/api/search/suggestions', async (req, res) => {
  const query = String(req.query.query || '').trim();
  if (!query) return res.json({ success: false, data: [] });
  try {
    const results = await ytmusic.searchSuggestions(query);
    return res.json({ success: true, data: results });
  } catch (err: any) {
    return res.json({ success: false, error: err?.message || 'Suggestions failed' });
  }
});

app.get('/api/search/artists', async (req, res) => {
  const query = String(req.query.query || '').trim();
  if (!query) return res.json({ success: false, data: { results: [] } });
  try {
    const results = await ytmusic.searchArtists(query);
    return res.json({ success: true, data: { results } });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Artist search failed' });
  }
});

app.get('/api/search/albums', async (req, res) => {
  const query = String(req.query.query || '').trim();
  if (!query) return res.json({ success: false, data: { results: [] } });
  try {
    const results = await ytmusic.searchAlbums(query);
    return res.json({ success: true, data: { results } });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Album search failed' });
  }
});

app.get('/api/search/playlists', async (req, res) => {
  const query = String(req.query.query || '').trim();
  if (!query) return res.json({ success: false, data: { results: [] } });
  try {
    const results = await ytmusic.searchPlaylists(query);
    return res.json({ success: true, data: { results } });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Playlist search failed' });
  }
});

app.get('/api/songs/related', async (req, res) => {
  const id = String(req.query.id || '').trim();
  if (!id) return res.json({ success: false, data: [] });
  try {
    const data = await ytmusic.getRelatedSongs(id);
    return res.json({ success: true, data });
  } catch (err: any) {
    return res.json({ success: false, error: err?.message || 'Related songs failed', data: [] });
  }
});

app.get('/api/songs', async (req, res) => {
  const idsParam = String(req.query.ids || '').trim();
  if (!idsParam) return res.json({ success: false, data: [] });
  try {
    const data = await ytmusic.getSongsByIds(idsParam.split(','));
    return res.json({ success: true, data });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Song lookup failed' });
  }
});

app.get('/api/home', async (_req, res) => {
  try {
    const data = await ytmusic.getHome();
    return res.json({ success: true, data });
  } catch (err: any) {
    return res.json({ success: false, error: err?.message || 'Home fetch failed' });
  }
});

app.get('/api/artists', async (req, res) => {
  const id = String(req.query.id || '').trim();
  if (!id) return res.json({ success: false });
  try {
    const data = await ytmusic.getArtist(id);
    return res.json({ success: true, data });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Artist fetch failed' });
  }
});

app.get('/api/artists/:artistId/songs', async (req, res) => {
  try {
    const data = await ytmusic.getArtist(req.params.artistId);
    return res.json({ success: true, data: { songs: data.topSongs || [] } });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Artist songs failed' });
  }
});

app.get('/api/albums', async (req, res) => {
  const id = String(req.query.id || '').trim();
  if (!id) return res.json({ success: false });
  try {
    const data = await ytmusic.getAlbum(id);
    return res.json({ success: true, data });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Album fetch failed' });
  }
});

app.get('/api/playlists', async (req, res) => {
  const id = String(req.query.id || '').trim();
  if (!id) return res.json({ success: false });
  try {
    const data = await ytmusic.getPlaylist(id);
    return res.json({ success: true, data });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Playlist fetch failed' });
  }
});

app.get('/api/new_releases', async (_req, res) => {
  try {
    const data = await ytmusic.getNewReleases();
    return res.json({ success: true, data });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'New releases failed' });
  }
});

// ==================== AUDIO STREAMING PROXY ====================
// Proxies audio bytes directly from upstream with Range support so browser IPs
// never trigger googlevideo 403 IP-mismatch errors, and never returns HTTP 200 JSON on failure.
app.get(['/api/play_stream', '/api/stream'], async (req, res) => {
  const songId = String(req.query.id || '').trim();
  const titleHint = String(req.query.title || '').trim();
  const artistHint = String(req.query.artist || '').trim();
  const durationHint = Number(req.query.duration || 0) || 0;

  if (!songId) {
    return res.status(400).json({ success: false, error: 'Missing song id' });
  }

  try {
    let resolved = await resolveAudioStream(songId, titleHint, artistHint, durationHint);
    if (!resolved) {
      return res.status(404).json({ success: false, error: 'No playable stream found' });
    }

    if (resolved.buffer) {
      const totalLen = resolved.buffer.length;
      res.setHeader('Content-Type', resolved.mimeType || 'audio/mp4');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.setHeader('X-Stream-Source', resolved.source);
      res.setHeader('X-Stream-Duration', String(Math.round(mp4DurationSec(resolved.buffer))));
      res.setHeader('X-Stream-Build', 'duration-gate-v2');

      const rangeHeader = String(req.headers.range || '');
      const rangeMatch = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
      if (rangeMatch) {
        const start = rangeMatch[1] ? Number.parseInt(rangeMatch[1], 10) : 0;
        const end = rangeMatch[2] ? Math.min(Number.parseInt(rangeMatch[2], 10), totalLen - 1) : totalLen - 1;
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalLen) {
          res.setHeader('Content-Range', `bytes */${totalLen}`);
          return res.status(416).end();
        }
        const slice = resolved.buffer.subarray(start, end + 1);
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${totalLen}`);
        res.setHeader('Content-Length', String(slice.length));
        return res.end(slice);
      }

      res.status(200);
      res.setHeader('Content-Length', String(totalLen));
      return res.end(resolved.buffer);
    }

    const reqHeaders: Record<string, string> = {};
    if (req.headers.range) {
      reqHeaders.Range = String(req.headers.range);
    }
    if (resolved.userAgent) {
      reqHeaders['User-Agent'] = resolved.userAgent;
    }

    let upstream = await fetch(resolved.url, {
      headers: reqHeaders,
      signal: AbortSignal.timeout(15000),
    });

    // If cached upstream URL expired or returned 403, clear cache and resolve fresh once
    if ((upstream.status === 403 || upstream.status === 410) && !upstream.ok) {
      clearStreamCacheForId(songId);
      resolved = await resolveAudioStream(songId, titleHint, artistHint, durationHint);
      if (!resolved) {
        return res.status(502).json({ success: false, error: 'Upstream stream unavailable' });
      }
      const retryHeaders: Record<string, string> = {};
      if (req.headers.range) retryHeaders.Range = String(req.headers.range);
      if (resolved.userAgent) retryHeaders['User-Agent'] = resolved.userAgent;
      upstream = await fetch(resolved.url, {
        headers: retryHeaders,
        signal: AbortSignal.timeout(15000),
      });
    }

    if (!upstream.ok && upstream.status !== 206) {
      return res
        .status(502)
        .json({ success: false, error: `Upstream returned ${upstream.status}` });
    }

    if (resolved.measuredSec) {
      res.setHeader('X-Stream-Duration', String(Math.round(resolved.measuredSec)));
    }
    res.setHeader('X-Stream-Build', 'duration-gate-v2');

    const contentType = upstream.headers.get('content-type') || resolved.mimeType || 'audio/mp4';
    const contentLength = upstream.headers.get('content-length');
    const contentRange = upstream.headers.get('content-range');
    const acceptRanges = upstream.headers.get('accept-ranges') || 'bytes';

    res.status(upstream.status);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', acceptRanges);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('X-Stream-Source', resolved.source);
    if (contentLength) res.setHeader('Content-Length', contentLength);
    if (contentRange) res.setHeader('Content-Range', contentRange);

    if (!upstream.body) {
      return res.end();
    }

    const nodeStream = Readable.fromWeb(upstream.body as any);
    req.on('close', () => {
      nodeStream.destroy();
    });
    nodeStream.on('error', () => {
      if (!res.headersSent) res.status(502).end();
      else res.end();
    });
    nodeStream.pipe(res);
  } catch (err: any) {
    if (!res.headersSent) {
      return res.status(502).json({ success: false, error: err?.message || 'Stream error' });
    }
    res.end();
  }
});

// ==================== CACHE & SHUFFLE ====================

app.post('/api/cache/add', (req, res) => {
  const { id, metadata, lyrics } = req.body || {};
  if (!id || !metadata) return res.json({ success: false, error: 'Invalid data' });
  if (!memoryCacheIndex.some((item) => item.id === id)) {
    memoryCacheIndex.push({ id, metadata, lyrics: lyrics || null, cachedAt: Date.now() });
  }
  return res.json({ success: true });
});

app.get('/api/cache/list', (_req, res) => {
  const songs = memoryCacheIndex.map((item) => {
    const title = item.metadata?.title || item.metadata?.name || '';
    const artist = item.metadata?.subtitle || item.metadata?.primary_artists || '';
    const streamUrl = ytmusic.buildPlayStreamUrl(item.id, title, artist);
    return {
      ...item.metadata,
      id: item.id,
      downloadUrl: [
        { quality: '128kbps', url: streamUrl },
        { quality: '320kbps', url: streamUrl },
      ],
    };
  });
  return res.json({ success: true, data: songs });
});

app.get('/api/cache/stream', (req, res) => {
  const songId = String(req.query.id || '').trim();
  if (!songId) return res.status(400).send('No id');
  const cached = memoryCacheIndex.find((item) => item.id === songId);
  const title = cached?.metadata?.title || cached?.metadata?.name || '';
  const artist = cached?.metadata?.subtitle || cached?.metadata?.primary_artists || '';
  return res.redirect(ytmusic.buildPlayStreamUrl(songId, title, artist));
});

app.post('/api/shuffle', (req, res) => {
  const tracks = Array.isArray(req.body?.tracks) ? [...req.body.tracks] : [];
  for (let i = tracks.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [tracks[i], tracks[j]] = [tracks[j], tracks[i]];
  }
  return res.json({ success: true, shuffled: tracks });
});

// ==================== LYRICS ====================

app.get('/api/lyrics', async (req, res) => {
  const songId = String(req.query.song_id || '').trim();
  if (songId) {
    const cached = memoryCacheIndex.find((s) => s.id === songId);
    if (cached?.lyrics) return res.json(cached.lyrics);
  }
  const songName = String(req.query.s || '').trim();
  const artistName = String(req.query.a || '').trim();
  const duration = String(req.query.d || '').trim();
  const forceRefresh = req.query.force === '1';

  const parsed = await fetchSyncedLyrics(songName, artistName, duration || undefined, forceRefresh);
  if (parsed && parsed.length > 0) {
    return res.json(parsed);
  }
  return res.status(404).json({ error: 'No synchronized lyrics found.' });
});

// ==================== STATS & AUTH (SUPABASE) ====================

app.post('/api/stats/onboard', async (req, res) => {
  const name = String(req.body?.name || '').trim();
  let style = String(req.body?.style || 'shapes');
  const seed = String(req.body?.seed || '').trim() || generateUuid().slice(0, 8);
  if (!name) return res.status(400).json({ error: 'Name is required' });
  if (!DICEBEAR_STYLES.has(style)) style = 'shapes';

  const userId = generateUuid();
  const avatarUrl = `https://api.dicebear.com/7.x/${style}/png?seed=${seed}&size=200`;
  await writeUserStat(userId, name, avatarUrl, null, 0, 0);
  return res.json({ success: true, userId, name, profileUrl: avatarUrl });
});

app.post('/api/stats/listen', async (req, res) => {
  try {
    const userId = String(req.body?.userId || '').trim();
    if (!userId) return res.status(400).json({ error: 'Missing userId' });
    const name = String(req.body?.name || 'BeatRiot User');
    const profileUrl = req.body?.profileUrl || null;
    const email = req.body?.email || null;
    const deltaMs = Math.max(Number(req.body?.deltaMs || 0), 0);
    const clientTotalMs =
      req.body?.totalListenMs !== undefined
        ? Number(req.body.totalListenMs)
        : Number(req.body?.listenTime ?? -1);

    const board = await readStatsBoard();
    const userObj = board.users.find(
      (u) => u.id === userId || (email && u.email && u.email.toLowerCase() === String(email).toLowerCase())
    );
    const oldTotal = userObj ? userObj.totalListenMs : 0;
    const oldWeekly = userObj ? userObj.weeklyListenMs : 0;
    const trueTotal = clientTotalMs >= 0 ? Math.max(oldTotal, clientTotalMs) : oldTotal;
    const newTotal = trueTotal + deltaMs;
    const newWeekly = oldWeekly + deltaMs;

    const oldRank = getRankFromHours(oldTotal / 3600000);
    const newRank = getRankFromHours(newTotal / 3600000);
    const rankUp = Boolean(newRank && (!oldRank || newRank.name !== oldRank.name));

    await writeUserStat(
      userId,
      name || userObj?.name || 'BeatRiot User',
      profileUrl || userObj?.profileUrl || null,
      email || userObj?.email || null,
      newTotal,
      newWeekly
    );

    return res.json({
      success: true,
      totalListenMs: newTotal,
      weeklyListenMs: newWeekly,
      rankUp,
      newRank: rankUp ? newRank : null,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Listen error' });
  }
});

app.post('/api/stats/update_profile', async (req, res) => {
  const userId = String(req.body?.userId || '').trim();
  const name = String(req.body?.name || '').trim();
  const profileUrl = String(req.body?.profileUrl || '').trim();
  if (!userId || !name) return res.status(400).json({ error: 'Missing params' });

  const board = await readStatsBoard();
  const userObj = board.users.find((u) => u.id === userId);
  await writeUserStat(
    userId,
    name,
    profileUrl || userObj?.profileUrl || null,
    userObj?.email || null,
    userObj?.totalListenMs || 0,
    userObj?.weeklyListenMs || 0
  );
  return res.json({ success: true });
});

app.get('/api/stats/profile_html', async (req, res) => {
  const userId = String(req.query.userId || '');
  const email = String(req.query.email || '');
  const clientName = String(req.query.name || 'BeatRiot User');
  const clientAvatar = String(req.query.avatar || '');
  const isGuest = String(req.query.isGuest || 'false').toLowerCase() === 'true';
  const board = !isGuest && userId ? await readStatsBoard() : { users: [] };
  return res.type('html').send(
    renderProfileHtml({
      userId,
      email,
      clientName,
      clientAvatar,
      isGuest,
      users: board.users,
    })
  );
});

app.get('/api/stats/leaderboard_html', async (req, res) => {
  const userId = String(req.query.userId || '');
  const email = String(req.query.email || '');
  const isGuest = String(req.query.isGuest || 'false').toLowerCase() === 'true';
  const board = !isGuest && userId ? await readStatsBoard() : { users: [] };
  return res.type('html').send(
    renderLeaderboardHtml({
      userId,
      email,
      isGuest,
      users: board.users,
    })
  );
});

// Restore an Android-app backup (.backup = JSON payload). The client posts
// multipart/form-data, so a raw body parser is used for this route only.
app.post(
  '/api/stats/restore_backup',
  express.raw({ type: '*/*', limit: '25mb' }),
  async (req, res) => {
    try {
      // express.json() may already have parsed a JSON backup body.
      if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
        const pre = req.body as any;
        const preId = String(pre.userId || pre.user_id || pre.uuid || '').trim() || generateUuid();
        await writeUserStat(
          preId,
          String(pre.name || pre.username || 'BeatRiot User').slice(0, 60),
          pre.profileUrl || pre.avatar || null,
          pre.email || null,
          Number.parseInt(String(pre.totalListenMs ?? pre.total_listen_ms ?? 0), 10) || 0,
          Number.parseInt(String(pre.weeklyListenMs ?? pre.weekly_listen_ms ?? 0), 10) || 0
        );
        const preHistory = Array.isArray(pre.history)
          ? pre.history
          : Array.isArray(pre.recentlyPlayed)
            ? pre.recentlyPlayed
            : [];
        return res.json({ success: true, userId: preId, history: preHistory });
      }

      const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf-8') : String(req.body || '');
      // Minimal multipart extraction: pull the first JSON/text part out of the body.
      let payloadText = raw;
      const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(
        String(req.headers['content-type'] || '')
      );
      if (boundaryMatch) {
        const boundary = '--' + (boundaryMatch[1] || boundaryMatch[2] || '').trim();
        const parts = raw.split(boundary);
        for (const part of parts) {
          const splitIdx = part.indexOf('\r\n\r\n');
          if (splitIdx === -1) continue;
          const candidate = part.slice(splitIdx + 4).replace(/\r\n$/, '').trim();
          if (candidate.startsWith('{') || candidate.startsWith('[')) {
            payloadText = candidate;
            break;
          }
        }
      }

      let parsed: any;
      try {
        parsed = JSON.parse(payloadText);
      } catch {
        return res.status(400).json({ success: false, error: 'Backup file is not valid JSON' });
      }

      const userId = String(parsed.userId || parsed.user_id || parsed.uuid || '').trim() || generateUuid();
      const name = String(parsed.name || parsed.username || 'BeatRiot User').slice(0, 60);
      const profileUrl = parsed.profileUrl || parsed.avatar || null;
      const email = parsed.email || null;
      const totalListenMs =
        Number.parseInt(String(parsed.totalListenMs ?? parsed.total_listen_ms ?? 0), 10) || 0;
      const weeklyListenMs =
        Number.parseInt(String(parsed.weeklyListenMs ?? parsed.weekly_listen_ms ?? 0), 10) || 0;

      await writeUserStat(userId, name, profileUrl, email, totalListenMs, weeklyListenMs);

      const history =
        Array.isArray(parsed.history)
          ? parsed.history
          : Array.isArray(parsed.recentlyPlayed)
            ? parsed.recentlyPlayed
            : [];

      return res.json({
        success: true,
        userId,
        name,
        profileUrl,
        totalListenMs,
        history,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Restore failed' });
    }
  }
);

app.get('/api/auth/qr/status', async (req, res) => {
  const token = String(req.query.token || '').trim();
  if (!token) return res.status(400).json({ error: 'Missing token' });
  try {
    const r = await fetch(
      `${SUPABASE_URL}/storage/v1/object/public/backups/qr_sessions/${encodeURIComponent(token)}.json?_t=${Date.now()}`,
      { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(8000) }
    );
    if (r.ok) return res.json(await r.json());
    const r2 = await fetch(
      `${SUPABASE_URL}/rest/v1/auth_qr_sessions?id=eq.${encodeURIComponent(token)}&select=*`,
      {
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (r2.ok) {
      const data = (await r2.json()) as any[];
      if (data && data.length > 0) return res.json(data[0]);
    }
    return res.json({ status: 'pending' });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'QR status error' });
  }
});

app.post('/api/auth/backup', async (req, res) => {
  const email = String(req.query.email || '').trim();
  if (!email) return res.status(400).json({ error: 'Missing email' });
  const folder = email.replace(/@/g, '_at_').replace(/\./g, '_dot_');
  try {
    const r = await fetch(
      `${SUPABASE_URL}/storage/v1/object/backups/desktop_${folder}.json`,
      {
        method: 'POST',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
          'Content-Type': 'application/json',
          'x-upsert': 'true',
        },
        body: JSON.stringify(req.body || {}),
        signal: AbortSignal.timeout(10000),
      }
    );
    return res.status(r.status).json({ success: r.ok });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Backup failed' });
  }
});

app.get('/api/auth/restore', async (req, res) => {
  const email = String(req.query.email || '').trim();
  if (!email) return res.status(400).json({ error: 'Missing email' });
  const folder = email.replace(/@/g, '_at_').replace(/\./g, '_dot_');
  try {
    const r = await fetch(
      `${SUPABASE_URL}/storage/v1/object/public/backups/desktop_${folder}.json?_t=${Date.now()}`,
      { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(10000) }
    );
    if (r.ok) return res.json(await r.json());
    return res.status(404).json({ error: 'Not found' });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Restore failed' });
  }
});

app.all('/api/auth/session', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  if (req.method === 'OPTIONS') return res.json({ status: 'ok' });
  if (req.method === 'POST') {
    externalAuthSession = { timestamp: Date.now(), data: req.body || {} };
    return res.json({ success: true });
  }
  if (externalAuthSession && Date.now() - externalAuthSession.timestamp < 300000) {
    const data = externalAuthSession.data;
    externalAuthSession = null;
    return res.json({ success: true, logged_in: true, session: data });
  }
  return res.json({ success: true, logged_in: false });
});

// ==================== FALLBACKS ====================
// Unknown API routes must answer JSON (never an HTML error page), so client
// fetch() calls can parse the response safely.
app.use('/api', (req, res) => {
  res.status(404).json({
    success: false,
    error: `Unknown API endpoint: ${req.method} ${req.originalUrl}`,
  });
});

// Anything not matched and not an API call falls back to the app shell.
app.get('*', (_req, res) => {
  res.type('html').send(renderHtmlTemplate('index.html'));
});

// Central error handler: keeps the function alive instead of crashing.
app.use((err: any, req: any, res: any, _next: any) => {
  console.error('[BeatRiot] Unhandled error:', err?.message || err);
  if (res.headersSent) return res.end();
  if (String(req.originalUrl || '').startsWith('/api/')) {
    return res.status(500).json({ success: false, error: err?.message || 'Internal error' });
  }
  return res.status(500).type('text').send('Internal server error');
});

// ---------------------------------------------------------------------------
// Startup
// On Vercel the module is imported by the serverless runtime, which needs the
// Express app exported (default export). Locally (`npm run dev` / `npm start`)
// we still bind a port. `process.env.VERCEL` is set automatically by Vercel.
// ---------------------------------------------------------------------------
const isServerlessRuntime = Boolean(process.env.VERCEL);

if (!isServerlessRuntime) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`BeatRiot server listening on http://0.0.0.0:${PORT}`);
  });
}

export default app;
export { app };
