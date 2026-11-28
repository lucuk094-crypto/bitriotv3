import { buildJioSaavnStreamUrls } from './desEcb.js';

export interface ResolvedStream {
  url: string;
  mimeType: string;
  source: 'youtube' | 'jiosaavn' | 'soundcloud' | 'deezer' | 'audius' | 'search';
  /** True when `url` points at /api/search/stream (a YouTube Music id we still have to resolve) */
  needsResolve?: boolean;
  userAgent?: string;
  buffer?: Buffer;
  /** Duration of the audio we are about to serve (seconds), 0 when unknown. */
  measuredSec?: number;
  expiresAt: number;
}

const STREAM_TTL_MS = 10 * 60 * 1000;
const MAX_BUFFERED_CACHE_ITEMS = 8;
const streamCache = new Map<string, ResolvedStream>();

let cachedScClientId = '';
let cachedScClientIdExpiresAt = 0;

function setStreamCache(videoId: string, entry: ResolvedStream): void {
  if (streamCache.has(videoId)) {
    streamCache.delete(videoId);
  }
  streamCache.set(videoId, entry);

  // Evict oldest buffered entries so RAM usage stays bounded
  let bufferedCount = 0;
  for (const val of streamCache.values()) {
    if (val.buffer) bufferedCount++;
  }
  if (bufferedCount > MAX_BUFFERED_CACHE_ITEMS) {
    for (const [key, val] of streamCache.entries()) {
      if (val.buffer && bufferedCount > MAX_BUFFERED_CACHE_ITEMS) {
        streamCache.delete(key);
        bufferedCount--;
      }
    }
  }
}

export function normalizeTrackQuery(title: string, artist: string): string {
  const cleanTitle = title
    .replace(/\(official.*?\)/gi, '')
    .replace(/\[official.*?\]/gi, '')
    .replace(/\(lyrics.*?\)/gi, '')
    .replace(/\(audio.*?\)/gi, '')
    .replace(/\(feat\..*?\)/gi, '')
    .replace(/ft\..*$/i, '')
    .trim();
  const cleanArtist = artist
    .replace(/ - Topic$/i, '')
    .split(',')[0]
    .trim();
  return `${cleanTitle} ${cleanArtist}`.trim();
}

function normText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function scoreMatch(
  candidateTitle: string,
  candidateArtist: string,
  targetTitle: string,
  targetArtist: string
): number {
  const ct = normText(candidateTitle);
  const ca = normText(candidateArtist);
  const tt = normText(targetTitle);
  const ta = normText(targetArtist);

  let score = 0;
  if (ct && tt && (ct === tt || ct.includes(tt) || tt.includes(ct))) score += 50;
  const targetWords = tt.split(' ').filter((w) => w.length > 2);
  for (const w of targetWords) {
    if (ct.includes(w)) score += 10;
  }
  if (ta) {
    const artistWords = ta.split(' ').filter((w) => w.length > 2);
    for (const w of artistWords) {
      if (ca.includes(w)) score += 15;
    }
  }
  return score;
}

// ============================================================================
// Playability validation
// ----------------------------------------------------------------------------
// Browsers can only play plain progressive files (MP3/M4A) and PlayReady-free
// fMP4. SoundCloud's *official* tracks are served as SAMPLE-AES / CENC
// (`cbc-encrypted-hls` / `ctr-encrypted-hls`), which decode to silence and make
// <audio> fire `DEMUXER_ERROR_COULD_NOT_OPEN` -> the UI then auto-skips track
// after track. Every candidate must pass these checks before we hand it over.
// ============================================================================

const VARIANT_TOKENS = [
  'slowed',
  'reverb',
  'sped up',
  'nightcore',
  'karaoke',
  'instrumental',
  'remix',
  'cover',
  '8d audio',
];

export function scoreCandidateMatch(
  candTitle: string,
  candArtist: string,
  targetTitle: string,
  targetArtist: string,
  candDurationSec = 0,
  targetDurationSec = 0
): number {
  const ct = normText(candTitle);
  const ca = normText(candArtist);
  const combined = `${ct} ${ca}`.trim();
  const tt = normText(targetTitle);
  const ta = normText(targetArtist);

  let score = 0;
  if (ct && tt) {
    if (ct === tt) score += 60;
    else if (ct.includes(tt) || tt.includes(ct)) score += 45;
  }

  const targetWords = tt.split(' ').filter((w) => w.length > 2);
  for (const w of targetWords) {
    if (ct.includes(w)) score += 10;
  }

  if (ta) {
    const artistWords = ta.split(' ').filter((w) => w.length > 2);
    let matchedArtistWord = false;
    for (const w of artistWords) {
      if (ca.includes(w)) {
        score += 20;
        matchedArtistWord = true;
      } else if (ct.includes(w)) {
        score += 14;
        matchedArtistWord = true;
      }
    }
    if (artistWords.length > 0 && !matchedArtistWord) {
      score -= 30;
    }
  }

  // Penalize unintended slowed/reverb/cover/remix edits
  for (const tok of VARIANT_TOKENS) {
    if (combined.includes(tok) && !tt.includes(tok)) {
      score -= 35;
    }
  }

  if (targetDurationSec > 0 && candDurationSec > 0) {
    const diff = Math.abs(candDurationSec - targetDurationSec);
    if (diff <= 12) score += 25;
    else if (diff <= 30) score += 10;
    else if (diff > 75) score -= 40;
  }

  return score;
}

export function isFullLengthSoundCloudTrack(
  track: {
    policy?: string;
    duration?: number;
    full_duration?: number;
    media?: { transcodings?: any[] };
  },
  targetDurationSec = 0
): boolean {
  if (!track || track.policy === 'SNIP') return false;
  const durMs = Number(track.duration || 0);
  const fullDurMs = Number(track.full_duration || durMs);
  if (durMs <= 0) return false;
  // Require at least 60s unless the original target track itself is shorter than 60s
  if (durMs < 60_000 && !(targetDurationSec > 0 && targetDurationSec < 60)) {
    return false;
  }
  // Reject Go+ / preview clips whose streamed duration is truncated below 70% of full_duration
  if (fullDurMs > 0 && durMs < fullDurMs * 0.7) {
    return false;
  }
  const transcodings = track.media?.transcodings;
  return Array.isArray(transcodings) && transcodings.length > 0;
}

async function resolveTrackMetaFromYouTube(
  videoId: string
): Promise<{ title: string; artist: string } | null> {
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&format=json`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { title?: string; author_name?: string };
    return {
      title: data.title || '',
      artist: (data.author_name || '').replace(/ - Topic$/i, ''),
    };
  } catch {
    return null;
  }
}

export function isMp3Frame(buf: Buffer): boolean {
  if (buf.length < 3) return false;
  // ID3 tag or MPEG audio frame sync (0xFF 0xEx/0xFx)
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return true;
  return buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
}

function mp4HasEncryptedSampleEntry(buf: Buffer): boolean {
  // 'enca' = encrypted audio sample entry (CENC / SAMPLE-AES)
  const head = buf.subarray(0, Math.min(buf.length, 400_000));
  return head.includes(Buffer.from('enca'));
}

export function mp4LooksPlayable(buf: Buffer): boolean {
  if (buf.length < 1000) return false;
  const head = buf.subarray(0, 256);
  const brand = head.subarray(4, 8).toString('latin1');
  if (brand !== 'ftyp') return false;
  const headText = buf.subarray(0, Math.min(buf.length, 400_000)).toString('latin1');
  if (!headText.includes('moov')) return false;
  return !mp4HasEncryptedSampleEntry(buf);
}

/** Probes the first bytes of a remote URL and rejects encrypted/broken files. */
async function probePlayableAudio(
  url: string,
  userAgent?: string
): Promise<{ ok: boolean; mimeType?: string }> {
  try {
    const res = await fetch(url, {
      headers: { Range: 'bytes=0-2047', ...(userAgent ? { 'User-Agent': userAgent } : {}) },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok && res.status !== 206) return { ok: false };
    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('mpegurl') || contentType.includes('application/x-mpegurl')) {
      return { ok: false };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (isMp3Frame(buf)) return { ok: true, mimeType: 'audio/mpeg' };
    if (buf.length >= 8 && buf.subarray(4, 8).toString('latin1') === 'ftyp') {
      // ftyp at the very start; full moov lives later, so only reject enca when visible
      if (mp4HasEncryptedSampleEntry(buf)) return { ok: false };
      return { ok: true, mimeType: 'audio/mp4' };
    }
    if (buf.subarray(0, 4).toString('latin1') === 'OggS') return { ok: true, mimeType: 'audio/ogg' };
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
      return { ok: true, mimeType: 'audio/webm' };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

/**
 * Duration tolerance between the reference track (YouTube Music catalog) and a
 * third-party candidate. Uploads that are cut short, extended, or are a totally
 * different song must never be served — the user expects the FULL original track.
 */
export const DURATION_TOLERANCE_SEC = 8;

/**
 * Duration of any audio container we may serve: fragmented MP4 (tfhd/trun),
 * plain MP4/AAC from catalog APIs (mvhd/mdhd) or MP3 frames.
 */
export function containerDurationSec(buf: Buffer): number {
  if (!buf || buf.length < 64) return 0;
  const hasMoof = buf.indexOf('moof') >= 0;
  if (hasMoof) {
    const fragmented = mp4DurationSec(buf);
    if (fragmented > 0) return fragmented;
  }

  // Movie header: version(1) flags(3) creation(4) modification(4) timescale(4) duration(4)
  const mvhdIdx = buf.indexOf('mvhd');
  if (mvhdIdx > 0 && mvhdIdx + 32 <= buf.length) {
    const version = buf[mvhdIdx + 4];
    try {
      if (version === 1 && mvhdIdx + 44 <= buf.length) {
        const scale = buf.readUInt32BE(mvhdIdx + 24);
        const dur = Number(buf.readBigUInt64BE(mvhdIdx + 28));
        if (scale > 0 && dur > 0) return Math.round((dur / scale) * 100) / 100;
      } else {
        const scale = buf.readUInt32BE(mvhdIdx + 16);
        const dur = buf.readUInt32BE(mvhdIdx + 20);
        if (scale > 0 && dur > 0) return Math.round((dur / scale) * 100) / 100;
      }
    } catch {
      /* fall through */
    }
  }

  const fragmented = mp4DurationSec(buf);
  if (fragmented > 0) return fragmented;

  const mp3 = mp3DurationSec(buf);
  if (mp3 > 0) return mp3;

  return 0;
}

export function isDurationAcceptable(
  candidateSec: number,
  targetSec: number,
  tolerance = DURATION_TOLERANCE_SEC
): boolean {
  if (!Number.isFinite(candidateSec) || !Number.isFinite(targetSec)) return true;
  if (targetSec <= 0 || candidateSec <= 0) return true;
  return Math.abs(candidateSec - targetSec) <= tolerance;
}

/** Total playable duration of an HLS playlist (#EXTINF sum) or a progressive file. */
export function hlsPlaylistDurationSec(playlist: string): number {
  let total = 0;
  for (const line of playlist.split('\n')) {
    const m = line.trim().match(/^#EXTINF:\s*([\d.]+)/);
    if (m) total += Number.parseFloat(m[1]) || 0;
  }
  return Math.round(total * 100) / 100;
}

/**
 * Exact duration of a buffered fMP4 (init + media segments).
 * Sums every `trun` sample duration and divides by the `mdhd` timescale.
 */
/** Reads one `tfhd` box: default_sample_duration when the flag is present. */
function parseTfhdDefaultDuration(buf: Buffer, tfhdIdx: number): number | null {
  if (tfhdIdx < 0 || tfhdIdx + 12 > buf.length) return null;
  const flags = buf.readUIntBE(tfhdIdx + 5, 3); // version at +4, flags at +5
  if ((flags & 0x000008) === 0) return null; // default_sample_duration absent
  let off = tfhdIdx + 12; // version/flags(4) + track_ID(4) already behind the type
  if ((flags & 0x000001) !== 0) off += 8; // base_data_offset
  if ((flags & 0x000002) !== 0) off += 4; // sample_description_index
  if (off + 4 > buf.length) return null;
  const value = buf.readUInt32BE(off);
  return Number.isFinite(value) ? value : null;
}

export function mp4DurationSec(buf: Buffer): number {
  if (!buf || buf.length < 64) return 0;

  // `indexOf` returns the position of the box *type* string, i.e. 4 bytes after
  // the box start, so the version byte sits at idx+4 and the fields follow.
  let timescale = 0;
  const mdhdIdx = buf.indexOf('mdhd');
  if (mdhdIdx > 0 && mdhdIdx + 24 < buf.length) {
    const version = buf[mdhdIdx + 4];
    try {
      timescale = version === 1 ? buf.readUInt32BE(mdhdIdx + 24) : buf.readUInt32BE(mdhdIdx + 16);
    } catch {
      timescale = 0;
    }
  }

  // Collect per-fragment default sample durations. SoundCloud's fMP4 puts the
  // timing in `tfhd` (default_sample_duration) and only sample *sizes* in `trun`.
  const tfhdDefaults: Array<{ at: number; duration: number }> = [];
  {
    let cursor = 0;
    while (true) {
      const idx = buf.indexOf('tfhd', cursor);
      if (idx < 0) break;
      cursor = idx + 4;
      const duration = parseTfhdDefaultDuration(buf, idx);
      if (duration !== null && duration <= 44100 * 10) {
        // sanity: one sample can never be 10s+ long
        tfhdDefaults.push({ at: idx, duration });
      }
    }
  }

  let trexDefaultDur = 0;
  const trexIdx = buf.indexOf('trex');
  if (trexIdx > 0 && trexIdx + 24 <= buf.length) {
    // trex: type(4) version/flags(4) trackId(4) defaultDescIdx(4) defaultDuration(4)
    trexDefaultDur = buf.readUInt32BE(trexIdx + 16) || 0;
  }

  const defaultDurFor = (trunAt: number): number => {
    let dur = trexDefaultDur;
    for (const entry of tfhdDefaults) {
      if (entry.at < trunAt) dur = entry.duration;
      else break;
    }
    return dur;
  };

  let sampleUnits = 0;
  let cursor = 0;
  const trunTag = Buffer.from('trun');
  while (true) {
    const idx = buf.indexOf(trunTag, cursor);
    if (idx < 0 || idx + 12 > buf.length) break;
    cursor = idx + 4;
    const flags = buf.readUIntBE(idx + 5, 3); // version at +4, flags at +5
    const sampleCount = buf.readUInt32BE(idx + 8);
    if (sampleCount > 1_000_000) continue; // bogus read, keep scanning
    let offset = idx + 12;
    if (flags & 0x000001) offset += 4; // data_offset
    if (flags & 0x000004) offset += 4; // first_sample_flags
    const hasDuration = (flags & 0x000100) !== 0;
    const hasSize = (flags & 0x000200) !== 0;
    const hasFlags = (flags & 0x000400) !== 0;
    const hasCto = (flags & 0x000800) !== 0;
    const perSample =
      (hasDuration ? 4 : 0) + (hasSize ? 4 : 0) + (hasFlags ? 4 : 0) + (hasCto ? 4 : 0);
    // Never read past the buffer: trust the declared sample count only when it fits,
    // otherwise use whatever samples are fully present.
    const maxSamples = perSample > 0 ? Math.max(0, Math.floor((buf.length - offset) / perSample)) : sampleCount;
    if (maxSamples === 0) continue;
    const counted = Math.min(sampleCount, maxSamples);
    if (hasDuration) {
      for (let i = 0; i < counted; i++) {
        sampleUnits += buf.readUInt32BE(offset + i * perSample);
      }
    } else {
      sampleUnits += counted * defaultDurFor(idx);
    }
  }

  if (!sampleUnits || !timescale) return 0;
  return Math.round((sampleUnits / timescale) * 100) / 100;
}

/** Duration of a progressive MP3 file, parsed from its frame headers. */
export function mp3DurationSec(buf: Buffer): number {
  if (!buf || buf.length < 4) return 0;
  const bitratesV1L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
  const bitratesV2L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
  const sampleRates: Record<number, number[]> = {
    3: [44100, 48000, 32000],
    2: [22050, 24000, 16000],
    0: [11025, 12000, 8000],
  };
  const skipId3 = buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33
    ? 10 + ((buf[6] & 0x7f) << 21 | (buf[7] & 0x7f) << 14 | (buf[8] & 0x7f) << 7 | (buf[9] & 0x7f))
    : 0;

  const scan = (start: number): number => {
    for (let i = start; i < buf.length - 4; i++) {
      if (buf[i] !== 0xff || (buf[i + 1] & 0xe0) !== 0xe0) continue;
      const verBits = (buf[i + 1] >> 3) & 0x03;
      const layer = (buf[i + 1] >> 1) & 0x03;
      if (verBits === 1 || layer !== 0x01) continue;
      const brIdx = (buf[i + 2] >> 4) & 0x0f;
      const srIdx = (buf[i + 2] >> 2) & 0x03;
      if (brIdx === 0 || brIdx === 15 || srIdx === 3) continue;
      const table = verBits === 3 ? bitratesV1L3 : bitratesV2L3;
      const bitrate = table[brIdx] * 1000;
      const sampleRate = sampleRates[verBits === 3 ? 3 : verBits === 2 ? 2 : 0][srIdx];
      if (!bitrate || !sampleRate) continue;
      const mono = ((buf[i + 3] >> 6) & 0x03) === 3;
      const frameLen = Math.floor((144 * bitrate) / sampleRate) + (mono ? 0 : 0);
      if (frameLen <= 4) continue;
      const frames = Math.floor((buf.length - i) / frameLen);
      return Math.round(((frames * 1152) / sampleRate) * 100) / 100;
    }
    return 0;
  };

  return scan(skipId3) || scan(0);
}

export function isEncryptedSoundCloudTranscoding(tc: any): boolean {
  const protocol = String(tc?.format?.protocol || '').toLowerCase();
  if (protocol.includes('encrypted')) return true;
  if (protocol === 'hls' || protocol === 'progressive') return false;
  return true; // unknown protocol -> treat as unplayable
}

async function tryYouTubeInnerTubeStream(
  videoId: string
): Promise<ResolvedStream | null> {
  const ua =
    'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';
  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': ua,
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'ANDROID_VR',
            clientVersion: '1.60.19',
            deviceMake: 'Oculus',
            deviceModel: 'Quest 3',
            androidSdkVersion: 32,
          },
        },
        videoId,
      }),
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as any;
    if (data?.playabilityStatus?.status !== 'OK') return null;

    const formats: any[] = data?.streamingData?.adaptiveFormats || [];
    const audioFormats = formats
      .filter((f) => typeof f.mimeType === 'string' && f.mimeType.startsWith('audio/') && f.url)
      .sort((a, b) => {
        const aMp4 = a.mimeType.includes('audio/mp4') ? 1 : 0;
        const bMp4 = b.mimeType.includes('audio/mp4') ? 1 : 0;
        if (aMp4 !== bMp4) return bMp4 - aMp4;
        return (b.bitrate || 0) - (a.bitrate || 0);
      });

    if (audioFormats.length === 0) return null;
    const chosen = audioFormats[0];
    const probe = await fetch(chosen.url, {
      headers: { Range: 'bytes=0-1', 'User-Agent': ua },
      signal: AbortSignal.timeout(5000),
    });
    if (!probe.ok && probe.status !== 206) return null;

    return {
      url: chosen.url,
      mimeType: chosen.mimeType.split(';')[0] || 'audio/mp4',
      source: 'youtube',
      userAgent: ua,
      expiresAt: Date.now() + STREAM_TTL_MS,
    };
  } catch {
    return null;
  }
}

/** Reads the first few hundred KB of a remote file and returns its duration. */
async function readRemoteDurationSec(url: string): Promise<number> {
  try {
    const res = await fetch(url, {
      headers: { Range: 'bytes=0-524287' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok && res.status !== 206) return 0;
    const head = Buffer.from(await res.arrayBuffer());
    return containerDurationSec(head);
  } catch {
    return 0;
  }
}

async function tryJioSaavnStream(
  title: string,
  artist: string,
  durationHintSec = 0
): Promise<ResolvedStream | null> {
  const query = normalizeTrackQuery(title, artist);
  if (!query) return null;
  try {
    const res = await fetch(
      `https://www.jiosaavn.com/api.php?__call=search.getResults&p=1&q=${encodeURIComponent(query)}&_format=json&_marker=0&api_version=4&ctx=web6dot0`,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(7000),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { results?: any[] };
    const results = data.results || [];
    if (results.length === 0) return null;

    const cleanTargetTitle = normalizeTrackQuery(title, '');
    const cleanTargetArtist = artist.replace(/ - Topic$/i, '').split(',')[0].trim();
    const artistWords = normText(cleanTargetArtist)
      .split(' ')
      .filter((w) => w.length > 2);

    const scored = results
      .filter((r) => r?.more_info?.encrypted_media_url)
      .map((r) => {
        const candArtist =
          r.more_info?.artistMap?.primary_artists?.map((x: any) => x.name).join(' ') ||
          r.subtitle ||
          '';
        const candDur = Number(r.more_info?.duration || 0);
        const s = scoreCandidateMatch(
          r.title || '',
          candArtist,
          cleanTargetTitle || title,
          cleanTargetArtist,
          candDur,
          durationHintSec
        );
        const normCandArt = normText(candArtist);
        const hasArtistMatch =
          artistWords.length === 0 || artistWords.some((w) => normCandArt.includes(w));
        const durationMismatch =
          durationHintSec >= 60 && candDur > 0 && Math.abs(candDur - durationHintSec) > 15;
        return { item: r, score: s, hasArtistMatch, durationMismatch, candDur };
      })
      .filter(
        (entry) =>
          entry.hasArtistMatch &&
          !entry.durationMismatch &&
          entry.score >= (artistWords.length > 0 ? 60 : 50)
      )
      .sort((a, b) => b.score - a.score);

    for (const entry of scored.slice(0, 3)) {
      const urls = buildJioSaavnStreamUrls(entry.item.more_info.encrypted_media_url);
      for (const candidateUrl of urls) {
        try {
          const probe = await fetch(candidateUrl, {
            headers: { Range: 'bytes=0-1' },
            signal: AbortSignal.timeout(5000),
          });
          if (probe.ok || probe.status === 206) {
            const detected = String(probe.headers.get('content-type') || '').toLowerCase();
            const mimeType = detected.includes('mpeg') && !detected.includes('mp4')
              ? 'audio/mpeg'
              : 'audio/mp4';
            // Catalog APIs happily return a different edit (or a karaoke cover).
            // Read the container header and require the original length.
            const headDuration = await readRemoteDurationSec(candidateUrl);
            if (!isDurationAcceptable(headDuration, durationHintSec)) {
              continue;
            }
            return {
              url: candidateUrl,
              mimeType,
              source: 'jiosaavn',
              measuredSec: headDuration,
              expiresAt: Date.now() + STREAM_TTL_MS,
            };
          }
        } catch {
          // try next quality URL
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function getSoundCloudClientId(forceRefresh = false): Promise<string | null> {
  if (!forceRefresh && cachedScClientId && cachedScClientIdExpiresAt > Date.now()) {
    return cachedScClientId;
  }
  try {
    const page = await fetch('https://soundcloud.com/', {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
      signal: AbortSignal.timeout(7000),
    });
    if (!page.ok) return null;
    const html = await page.text();
    const scriptUrls = [
      ...html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"']+\.js/g),
    ].map((m) => m[0]);

    for (const scriptUrl of scriptUrls.slice(-5).reverse()) {
      const jsRes = await fetch(scriptUrl, { signal: AbortSignal.timeout(6000) });
      if (!jsRes.ok) continue;
      const js = await jsRes.text();
      const match = js.match(/client_id:"([a-zA-Z0-9]{20,40})"/);
      if (match?.[1]) {
        cachedScClientId = match[1];
        cachedScClientIdExpiresAt = Date.now() + 6 * 60 * 60 * 1000;
        return cachedScClientId;
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchBuffersInBatches(urls: string[], concurrency = 6): Promise<Buffer[]> {
  const results = new Array<Buffer>(urls.length);
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < urls.length) {
      const idx = cursor++;
      const res = await fetch(urls[idx], { signal: AbortSignal.timeout(10000) });
      if (!res.ok) {
        throw new Error(`Segment HTTP ${res.status}`);
      }
      results[idx] = Buffer.from(await res.arrayBuffer());
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, urls.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/** Picks the best SoundCloud upload for a query and returns its duration in seconds. */
export async function pickSoundCloudCandidateSec(
  title: string,
  artist: string,
  durationHintSec = 0
): Promise<number> {
  const query = normalizeTrackQuery(title, artist);
  if (!query) return 0;
  try {
    const clientId = await getSoundCloudClientId();
    if (!clientId) return 0;
    const res = await fetch(
      `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&limit=25&client_id=${encodeURIComponent(clientId)}`,
      { signal: AbortSignal.timeout(7000) }
    );
    if (!res.ok) return 0;
    const data = (await res.json()) as { collection?: any[] };
    const ranked = (data.collection || [])
      .filter((t) => isFullLengthSoundCloudTrack(t, durationHintSec))
      .map((t) => {
        const durSec = Math.round((t.duration || 0) / 1000);
        return { track: t, durSec, score: scoreCandidateMatch(t.title || '', t.user?.username || '', title, artist, durSec, durationHintSec) };
      })
      .filter((entry) => entry.score >= 55)
      .sort((a, b) => b.score - a.score);
    return ranked[0]?.durSec || 0;
  } catch {
    return 0;
  }
}

async function trySoundCloudStream(
  title: string,
  artist: string,
  durationHintSec = 0
): Promise<ResolvedStream | null> {
  const query = normalizeTrackQuery(title, artist);
  if (!query) return null;

  let clientId = await getSoundCloudClientId(false);
  if (!clientId) return null;

  const searchUrl = (cid: string) =>
    `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&limit=25&client_id=${encodeURIComponent(cid)}`;

  try {
    let res = await fetch(searchUrl(clientId), {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
      signal: AbortSignal.timeout(7000),
    });

    if (res.status === 401 || res.status === 403) {
      clientId = await getSoundCloudClientId(true);
      if (!clientId) return null;
      res = await fetch(searchUrl(clientId), { signal: AbortSignal.timeout(7000) });
    }
    if (!res.ok) return null;

    const data = (await res.json()) as { collection?: any[] };
    const cleanTargetTitle = normalizeTrackQuery(title, '');
    const cleanTargetArtist = artist.replace(/ - Topic$/i, '').split(',')[0].trim();
    const isTargetDjOrRemix = /dj|remix|kane|slowed|reverb|bass|mashup/i.test(`${cleanTargetTitle} ${cleanTargetArtist}`);

    const candidates = (data.collection || [])
      .filter((t) => isFullLengthSoundCloudTrack(t, durationHintSec))
      .map((t) => {
        const durSec = Math.round((t.duration || 0) / 1000);
        const s = scoreCandidateMatch(
          t.title || '',
          t.user?.username || '',
          cleanTargetTitle || title,
          cleanTargetArtist,
          durSec,
          durationHintSec
        );
        // Several uploads of the same song exist; the one whose length matches the
        // original most closely is the master we want to serve.
        let lengthBonus = 0;
        if (durationHintSec > 0 && durSec > 0) {
          const delta = Math.abs(durSec - durationHintSec);
          if (delta <= 5) lengthBonus = 20;
          else if (delta <= DURATION_TOLERANCE_SEC) lengthBonus = 8;
          else lengthBonus = -25;
        }
        let adjustedScore = s + lengthBonus;
        // If target is a DJ / remix track, penalize non-DJ tracks and boost matching DJ tracks
        const candIsDj = /dj|remix|kane|slowed|reverb|bass|mashup/i.test(`${t.title} ${t.user?.username}`);
        if (isTargetDjOrRemix && !candIsDj) {
          adjustedScore -= 25;
        } else if (isTargetDjOrRemix && candIsDj) {
          adjustedScore += 20;
        }

        // Penalty if duration is unreasonably long (e.g., 10-20 min playlists/mixes) when target has a known duration or is a single song
        if (durationHintSec > 0 && durSec > durationHintSec * 2.5 && durSec > 400) {
          adjustedScore -= 50;
        } else if (durationHintSec === 0 && durSec > 500 && !/mix|playlist|set/i.test(t.title)) {
          adjustedScore -= 30;
        }

        return { track: t, score: adjustedScore };
      })
      .filter((entry) => entry.score >= 25)
      .sort((a, b) => b.score - a.score);

    for (const { track } of candidates.slice(0, 15)) {
      const transcodings: any[] = track.media?.transcodings || [];
      const authParam = track.track_authorization
        ? `&track_authorization=${encodeURIComponent(track.track_authorization)}`
        : '';

      // Prefer progressive direct MP3 stream if offered (no segment assembly needed).
      // The file length is verified from its first frames: a truncated re-upload
      // must not be served as if it were the full original track.
      const progressiveMp3 = transcodings.find(
        (tc) => tc.format?.protocol === 'progressive' && tc.url
      );
      if (progressiveMp3) {
        try {
          const r = await fetch(
            `${progressiveMp3.url}?client_id=${encodeURIComponent(clientId)}${authParam}`,
            { signal: AbortSignal.timeout(6000) }
          );
          if (r.ok) {
            const payload = (await r.json()) as { url?: string };
            if (payload.url) {
              const headRes = await fetch(payload.url, {
                headers: { Range: 'bytes=0-1048575' },
                signal: AbortSignal.timeout(8000),
              });
              if (headRes.ok || headRes.status === 206) {
                const head = Buffer.from(await headRes.arrayBuffer());
                // MP3 headers need a good chunk of frames before the estimate is stable.
                const measured = mp3DurationSec(head);
                const contentRange = headRes.headers.get('content-range') || '';
                const totalBytes = Number(contentRange.split('/')[1] || 0);
                // Extrapolate to the whole file when only the head was fetched.
                let effective = measured;
                if (measured > 0 && head.length > 0 && totalBytes > head.length) {
                  effective = measured * (totalBytes / head.length);
                }
                if (isDurationAcceptable(effective, durationHintSec)) {
                  return {
                    url: payload.url,
                    mimeType: 'audio/mpeg',
                    source: 'soundcloud',
                    measuredSec: effective,
                    expiresAt: Date.now() + STREAM_TTL_MS,
                  };
                }
              }
            }
          }
        } catch {
          // Fall through to HLS fMP4 assembly
        }
      }

      // Assemble full-length AAC fMP4 stream.
      // Only plain (`hls`) transcodings are usable: official SoundCloud tracks
      // offer `cbc-encrypted-hls` / `ctr-encrypted-hls`, which produce files with
      // an `enca` sample entry that browsers refuse to decode.
      const aacHls =
        transcodings.find(
          (tc) =>
            tc.preset === 'aac_160k' && tc.url && !isEncryptedSoundCloudTranscoding(tc)
        ) ||
        transcodings.find(
          (tc) => tc.preset === 'aac_96k' && tc.url && !isEncryptedSoundCloudTranscoding(tc)
        ) ||
        transcodings.find(
          (tc) =>
            tc.format?.protocol === 'hls' &&
            String(tc.format?.mime_type || '').includes('audio/mp4') &&
            tc.url &&
            !isEncryptedSoundCloudTranscoding(tc)
        );

      if (!aacHls) continue;

      try {
        const tcRes = await fetch(
          `${aacHls.url}?client_id=${encodeURIComponent(clientId)}${authParam}`,
          { signal: AbortSignal.timeout(6000) }
        );
        if (!tcRes.ok) continue;
        const tcData = (await tcRes.json()) as { url?: string };
        if (!tcData.url) continue;

        const m3u8Res = await fetch(tcData.url, { signal: AbortSignal.timeout(6000) });
        if (!m3u8Res.ok) continue;
        const m3u8 = await m3u8Res.text();
        const lines = m3u8
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        const mapLine = lines.find((l) => l.startsWith('#EXT-X-MAP:'));
        const initUri = mapLine?.match(/URI="([^"]+)"/)?.[1];
        const segments = lines.filter((l) => !l.startsWith('#'));

        if (!initUri || segments.length === 0) continue;

        // Cheap pre-check: the playlist's own duration already tells us whether
        // this upload is the full original track. Skip the download otherwise.
        const playlistSec = hlsPlaylistDurationSec(m3u8);
        if (playlistSec > 0 && !isDurationAcceptable(playlistSec, durationHintSec)) {
          continue;
        }

        const segmentBuffers = await fetchBuffersInBatches([initUri, ...segments], 6);
        const combined = Buffer.concat(segmentBuffers);
        // Never hand the browser an encrypted or truncated container.
        if (!mp4LooksPlayable(combined)) {
          continue;
        }
        // The upload must be the FULL original track, not a cut/edit/re-upload.
        const measuredSec = mp4DurationSec(combined);
        if (!isDurationAcceptable(measuredSec, durationHintSec)) {
          continue;
        }
        if (combined.length > 0) {
          return {
            url: `soundcloud://track/${track.id}`,
            mimeType: 'audio/mp4',
            source: 'soundcloud',
            buffer: combined,
            expiresAt: Date.now() + STREAM_TTL_MS,
          };
        }
      } catch {
        // Try next SoundCloud candidate
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function tryDeezerStream(
  title: string,
  artist: string
): Promise<ResolvedStream | null> {
  const query = normalizeTrackQuery(title, artist);
  if (!query) return null;
  try {
    const res = await fetch(
      `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=5`,
      { signal: AbortSignal.timeout(6000) }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { data?: any[] };
    const cleanTargetTitle = normalizeTrackQuery(title, '');
    const cleanTargetArtist = artist.replace(/ - Topic$/i, '').split(',')[0].trim();
    const match = (data.data || []).find((item) => {
      if (!item?.preview) return false;
      const score = scoreCandidateMatch(
        item.title || '',
        item.artist?.name || '',
        cleanTargetTitle || title,
        cleanTargetArtist,
        30,
        0
      );
      return score >= 55;
    });
    if (!match?.preview) return null;
    return {
      url: match.preview,
      mimeType: 'audio/mpeg',
      source: 'deezer',
      expiresAt: Date.now() + STREAM_TTL_MS,
    };
  } catch {
    return null;
  }
}

export async function resolveAudioStream(
  videoId: string,
  titleHint?: string,
  artistHint?: string,
  durationHintSec = 0
): Promise<ResolvedStream | null> {
  const cached = streamCache.get(videoId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }

  // 1. Try direct YouTube InnerTube full-length stream first
  const ytStream = await tryYouTubeInnerTubeStream(videoId);
  if (ytStream) {
    setStreamCache(videoId, ytStream);
    return ytStream;
  }

  // 2. Resolve metadata for fallback lookup if hints weren't complete
  let title = titleHint || '';
  let artist = artistHint || '';
  if (!title) {
    const meta = await resolveTrackMetaFromYouTube(videoId);
    if (meta) {
      title = meta.title;
      artist = artist || meta.artist;
    }
  }

  // 3. Last resort before giving up: point the client at the YouTube Music
  // catalog entry so the browser can try the official stream directly. This is
  // used when the uploaded (YouTube) video is bot-gated *and* no third-party
  // source produced a decodable file. `/api/search/stream/:id` resolves it.
  if (!title) {
    return null;
  }

  if (title) {
    // 4. Full-length 320kbps fallback via JioSaavn (strict artist/title/duration match)
    const saavn = await tryJioSaavnStream(title, artist, durationHintSec);
    if (saavn) {
      setStreamCache(videoId, saavn);
      return saavn;
    }

    // 5. Full-length 160kbps/MP3 fallback via SoundCloud (filters out 30s snips)
    const sc = await trySoundCloudStream(title, artist, durationHintSec);
    if (sc) {
      setStreamCache(videoId, sc);
      return sc;
    }

    // 6. Nothing full-length could be decoded. Before serving a 30s preview,
    //    ask SoundCloud whether the full upload exists at all: if it does (but
    //    could not be assembled right now) fail loudly instead of playing a
    //    snippet that would look like a wrong/short song.
    const deezer = await tryDeezerStream(title, artist);
    if (deezer) {
      const fullLengthExists = await pickSoundCloudCandidateSec(title, artist, durationHintSec);
      if (fullLengthExists >= 60) {
        return null;
      }
      setStreamCache(videoId, deezer);
      return deezer;
    }
  }

  return null;
}

export function clearStreamCacheForId(videoId: string): void {
  streamCache.delete(videoId);
}
