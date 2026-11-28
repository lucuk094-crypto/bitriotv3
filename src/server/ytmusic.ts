export interface FormattedArtistRef {
  name: string;
  id: string;
}

export interface FormattedSong {
  id: string;
  name: string;
  title: string;
  subtitle: string;
  image: Array<{ quality: string; url: string }>;
  url: string;
  downloadUrl: Array<{ quality: string; url: string }>;
  has_lyrics: string;
  album: { name: string; id: string };
  primary_artists: string;
  primary_artists_id: string;
  artists: { primary: FormattedArtistRef[] };
  duration: number;
  type: 'song';
  playCount?: number;
}

export interface FormattedArtist {
  id: string;
  name: string;
  title: string;
  subtitle: string;
  type: 'artist';
  image: Array<{ quality: string; url: string }>;
}

export interface FormattedAlbum {
  id: string;
  name: string;
  title: string;
  subtitle: string;
  type: string;
  image: Array<{ quality: string; url: string }>;
  artists?: { primary: Array<{ name: string; id?: string }> };
}

export interface FormattedPlaylist {
  id: string;
  name: string;
  title: string;
  subtitle: string;
  type: 'playlist';
  image: Array<{ quality: string; url: string }>;
}

const YT_MUSIC_BASE = 'https://music.youtube.com/youtubei/v1';

// Search params matching ytmusicapi filter strings
const SEARCH_PARAMS = {
  songs: 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV',
  artists: 'EgWKAQIgAWoMEAMQBBAJEAoQBRAV',
  albums: 'EgWKAQIYAWoMEAMQBBAJEAoQBRAV',
  playlists: 'EgWKAQIoAWoMEAMQBBAJEAoQBRAV',
};

export function parseDurationToSeconds(text: string | number | undefined): number {
  if (typeof text === 'number' && Number.isFinite(text)) return text;
  if (!text || typeof text !== 'string') return 0;
  const trimmed = text.trim();
  if (!trimmed.includes(':')) {
    const num = Number.parseInt(trimmed, 10);
    return Number.isFinite(num) ? num : 0;
  }
  const parts = trimmed.split(':').map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

export function upgradeThumbUrl(url: string): string {
  if (!url) return 'https://via.placeholder.com/150';
  return url.replace(/=w\d+-h\d+/, '=w544-h544');
}

export function buildPlayStreamUrl(
  videoId: string,
  title?: string,
  artist?: string,
  duration?: number
): string {
  const params = new URLSearchParams({ id: videoId });
  if (title) params.set('title', title);
  if (artist) params.set('artist', artist);
  if (duration && duration > 0) params.set('duration', String(Math.round(duration)));
  return `/api/play_stream?${params.toString()}`;
}

export function formatSongObject(params: {
  videoId: string;
  title: string;
  artists: FormattedArtistRef[];
  album?: { name: string; id: string };
  imageUrl?: string;
  duration?: number;
}): FormattedSong {
  const artistNames = params.artists.map((a) => a.name).filter(Boolean).join(', ');
  const streamUrl = buildPlayStreamUrl(
    params.videoId,
    params.title,
    artistNames,
    params.duration
  );
  return {
    id: params.videoId,
    name: params.title,
    title: params.title,
    subtitle: artistNames,
    image: [{ quality: '500x500', url: upgradeThumbUrl(params.imageUrl || '') }],
    url: '',
    downloadUrl: [
      { quality: '128kbps', url: streamUrl },
      { quality: '320kbps', url: streamUrl },
    ],
    has_lyrics: 'true',
    album: params.album || { name: '', id: '' },
    primary_artists: artistNames,
    primary_artists_id: params.artists[0]?.id || '',
    artists: { primary: params.artists },
    duration: params.duration || 0,
    type: 'song',
  };
}

async function ytMusicPost(endpoint: string, body: Record<string, unknown>): Promise<any> {
  const res = await fetch(`${YT_MUSIC_BASE}/${endpoint}?prettyPrint=false`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      Origin: 'https://music.youtube.com',
      Referer: 'https://music.youtube.com/',
    },
    body: JSON.stringify({
      context: {
        client: {
          clientName: 'WEB_REMIX',
          clientVersion: '1.20241120.01.00',
          hl: 'en',
          gl: 'US',
        },
      },
      ...body,
    }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(`YTMusic ${endpoint} HTTP ${res.status}`);
  }
  return res.json();
}

function getRunsText(runs: any[]): string {
  if (!Array.isArray(runs)) return '';
  return runs.map((r) => r?.text || '').join('');
}

function getLastThumb(thumbnails: any[]): string {
  if (!Array.isArray(thumbnails) || thumbnails.length === 0) return '';
  return thumbnails[thumbnails.length - 1]?.url || '';
}

export function parseResponsiveSongItem(renderer: any): FormattedSong | null {
  if (!renderer) return null;
  const flex = renderer.flexColumns || [];
  const col0Runs = flex[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
  const col1Runs = flex[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];

  const videoId =
    renderer.playlistItemData?.videoId ||
    col0Runs[0]?.navigationEndpoint?.watchEndpoint?.videoId ||
    renderer.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
      ?.playNavigationEndpoint?.watchEndpoint?.videoId ||
    '';
  if (!videoId) return null;

  const title = getRunsText(col0Runs) || 'Unknown Title';

  const artists: FormattedArtistRef[] = [];
  let album = { name: '', id: '' };
  let duration = 0;

  for (const run of col1Runs) {
    const text: string = run?.text || '';
    if (!text || text === ' • ' || text === ', ' || text === ' & ') continue;
    const browse = run?.navigationEndpoint?.browseEndpoint;
    const pageType =
      browse?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig
        ?.pageType || '';

    if (pageType === 'MUSIC_PAGE_TYPE_ARTIST' || browse?.browseId?.startsWith('UC')) {
      artists.push({ name: text, id: browse?.browseId || '' });
    } else if (
      pageType === 'MUSIC_PAGE_TYPE_ALBUM' ||
      browse?.browseId?.startsWith('MPREb_')
    ) {
      album = { name: text, id: browse?.browseId || '' };
    } else if (/^\d+:\d{2}(:\d{2})?$/.test(text.trim())) {
      duration = parseDurationToSeconds(text);
    } else if (
      artists.length === 0 &&
      !text.toLowerCase().includes('plays') &&
      !text.toLowerCase().includes('views') &&
      text !== 'Song' &&
      text !== 'Video'
    ) {
      artists.push({ name: text, id: '' });
    }
  }

  if (!duration && renderer.fixedColumns?.[0]) {
    const fixedRuns =
      renderer.fixedColumns[0]?.musicResponsiveListItemFixedColumnRenderer?.text?.runs || [];
    duration = parseDurationToSeconds(getRunsText(fixedRuns));
  }

  const thumbs =
    renderer.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];

  return formatSongObject({
    videoId,
    title,
    artists,
    album,
    imageUrl: getLastThumb(thumbs),
    duration,
  });
}

function extractShelfContents(data: any): any[] {
  const sections =
    data?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents || [];
  const items: any[] = [];
  for (const sec of sections) {
    if (sec.musicShelfRenderer?.contents) {
      items.push(...sec.musicShelfRenderer.contents);
    }
  }
  return items;
}

export async function searchSongs(query: string): Promise<FormattedSong[]> {
  if (!query) return [];
  const lower = query.toLowerCase();
  const isChartQuery = ['latest', 'popular', 'trending', 'hits', 'party'].includes(lower);
  if (isChartQuery) {
    try {
      const charts = await ytMusicPost('browse', {
        browseId: 'FEmusic_charts',
        formData: { selectedValues: ['US'] },
      });
      const sections =
        charts?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer
          ?.content?.sectionListRenderer?.contents || [];
      const songs: FormattedSong[] = [];
      const chartPlaylistIds: string[] = [];

      for (const sec of sections) {
        const titleText = getRunsText(
          sec.musicCarouselShelfRenderer?.header?.musicCarouselShelfBasicHeaderRenderer
            ?.title?.runs || []
        ).toLowerCase();
        if (titleText.includes('artist') || titleText.includes('podcast') || titleText.includes('genre')) {
          continue;
        }
        const carouselItems = sec.musicCarouselShelfRenderer?.contents || [];
        const shelfItems = sec.musicShelfRenderer?.contents || [];
        for (const entry of [...shelfItems, ...carouselItems]) {
          const item =
            entry.musicResponsiveListItemRenderer ||
            entry.musicTwoRowItemRenderer;
          if (entry.musicResponsiveListItemRenderer) {
            const parsed = parseResponsiveSongItem(entry.musicResponsiveListItemRenderer);
            if (parsed && (parsed.duration === 0 || parsed.duration <= 720)) {
              songs.push(parsed);
            }
          } else if (item?.navigationEndpoint?.watchEndpoint?.videoId) {
            const vid = item.navigationEndpoint.watchEndpoint.videoId;
            const title = getRunsText(item.title?.runs || []);
            const sub = getRunsText(item.subtitle?.runs || []);
            const thumbs =
              item.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
            songs.push(
              formatSongObject({
                videoId: vid,
                title,
                artists: sub ? [{ name: sub.split('•')[0].trim(), id: '' }] : [],
                imageUrl: getLastThumb(thumbs),
              })
            );
          } else if (item?.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('VLPL')) {
            chartPlaylistIds.push(item.navigationEndpoint.browseEndpoint.browseId);
          }
        }
        if (songs.length >= 20) break;
      }

      if (songs.length === 0 && chartPlaylistIds.length > 0) {
        for (const plId of chartPlaylistIds.slice(0, 2)) {
          try {
            const pl = await getPlaylist(plId);
            const plSongs: FormattedSong[] = (pl?.songs || []).filter(
              (s: FormattedSong) => s.duration === 0 || s.duration <= 720
            );
            if (plSongs.length > 0) {
              return plSongs.slice(0, 25);
            }
          } catch {
            // Try next chart playlist
          }
        }
      }

      if (songs.length > 0) return songs.slice(0, 25);
    } catch {
      // Fallback to regular search
    }
  }

  const effectiveQuery = isChartQuery ? `${query} popular songs` : query;
  const data = await ytMusicPost('search', {
    query: effectiveQuery,
    params: SEARCH_PARAMS.songs,
  });
  const rawItems = extractShelfContents(data);
  const parsed = rawItems
    .map((x) => parseResponsiveSongItem(x.musicResponsiveListItemRenderer))
    .filter((x): x is FormattedSong => Boolean(x));
  return isChartQuery
    ? parsed.filter((x) => x.duration === 0 || x.duration <= 720)
    : parsed;
}

export async function searchSuggestions(query: string): Promise<string[]> {
  if (!query) return [];
  const data = await ytMusicPost('music/get_search_suggestions', { input: query });
  const contents =
    data?.contents?.[0]?.searchSuggestionsSectionRenderer?.contents || [];
  const out: string[] = [];
  for (const c of contents) {
    const runs = c.searchSuggestionRenderer?.suggestion?.runs;
    if (Array.isArray(runs)) {
      const txt = getRunsText(runs).trim();
      if (txt) out.push(txt);
    }
  }
  return out;
}

export async function searchArtists(query: string): Promise<FormattedArtist[]> {
  if (!query) return [];
  const lower = query.toLowerCase();
  if (['latest', 'popular', 'trending', 'hits', 'party'].includes(lower)) {
    try {
      const charts = await ytMusicPost('browse', {
        browseId: 'FEmusic_charts',
        formData: { selectedValues: ['US'] },
      });
      const sections =
        charts?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer
          ?.content?.sectionListRenderer?.contents || [];
      const topArtistSec = sections.find((s: any) =>
        getRunsText(
          s.musicCarouselShelfRenderer?.header?.musicCarouselShelfBasicHeaderRenderer
            ?.title?.runs || []
        )
          .toLowerCase()
          .includes('artist')
      );
      const items = topArtistSec?.musicCarouselShelfRenderer?.contents || [];
      const chartArtists: FormattedArtist[] = [];
      for (const item of items) {
        const r = item.musicResponsiveListItemRenderer;
        if (!r) continue;
        const browseId = r.navigationEndpoint?.browseEndpoint?.browseId || '';
        const name = getRunsText(
          r.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []
        );
        const thumbs = r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
        if (browseId && name) {
          chartArtists.push({
            id: browseId,
            name,
            title: name,
            subtitle: 'Artist',
            type: 'artist',
            image: [{ quality: '500x500', url: upgradeThumbUrl(getLastThumb(thumbs)) }],
          });
        }
      }
      if (chartArtists.length > 0) return chartArtists.slice(0, 12);
    } catch {
      // Fallback to search
    }
  }

  const q = ['latest', 'popular', 'trending', 'hits', 'party'].includes(lower)
    ? `${query} popular artists`
    : query;
  const data = await ytMusicPost('search', {
    query: q,
    params: SEARCH_PARAMS.artists,
  });
  const rawItems = extractShelfContents(data);
  const out: FormattedArtist[] = [];
  for (const item of rawItems) {
    const r = item.musicResponsiveListItemRenderer;
    if (!r) continue;
    const browseId = r.navigationEndpoint?.browseEndpoint?.browseId || '';
    const name = getRunsText(
      r.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []
    );
    const thumbs = r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
    if (browseId && name) {
      out.push({
        id: browseId,
        name,
        title: name,
        subtitle: 'Artist',
        type: 'artist',
        image: [{ quality: '500x500', url: upgradeThumbUrl(getLastThumb(thumbs)) }],
      });
    }
  }
  return out;
}

export async function searchAlbums(query: string): Promise<FormattedAlbum[]> {
  if (!query) return [];
  const data = await ytMusicPost('search', {
    query,
    params: SEARCH_PARAMS.albums,
  });
  const rawItems = extractShelfContents(data);
  const out: FormattedAlbum[] = [];
  for (const item of rawItems) {
    const r = item.musicResponsiveListItemRenderer;
    if (!r) continue;
    const browseId = r.navigationEndpoint?.browseEndpoint?.browseId || '';
    const title = getRunsText(
      r.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []
    );
    const subRuns =
      r.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
    const subtitle = getRunsText(subRuns);
    const thumbs = r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
    if (browseId && title) {
      out.push({
        id: browseId,
        name: title,
        title,
        subtitle,
        type: 'album',
        image: [{ quality: '500x500', url: upgradeThumbUrl(getLastThumb(thumbs)) }],
      });
    }
  }
  return out;
}

export async function searchPlaylists(query: string): Promise<FormattedPlaylist[]> {
  if (!query) return [];
  const data = await ytMusicPost('search', {
    query,
    params: SEARCH_PARAMS.playlists,
  });
  const rawItems = extractShelfContents(data);
  const out: FormattedPlaylist[] = [];
  for (const item of rawItems) {
    const r = item.musicResponsiveListItemRenderer;
    if (!r) continue;
    const browseId = r.navigationEndpoint?.browseEndpoint?.browseId || '';
    const title = getRunsText(
      r.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []
    );
    const subRuns =
      r.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
    const subtitle = getRunsText(subRuns) || 'Playlist';
    const thumbs = r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
    if (browseId && title) {
      out.push({
        id: browseId,
        name: title,
        title,
        subtitle,
        type: 'playlist',
        image: [{ quality: '500x500', url: upgradeThumbUrl(getLastThumb(thumbs)) }],
      });
    }
  }
  return out;
}

export async function getRelatedSongs(songId: string): Promise<FormattedSong[]> {
  if (!songId) return [];
  const data = await ytMusicPost('next', { videoId: songId, isAudioOnly: true });
  const queueContents =
    data?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer
      ?.watchNextTabbedResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents || [];

  const songs: FormattedSong[] = [];
  for (const item of queueContents) {
    const p = item.playlistPanelVideoRenderer;
    if (!p || !p.videoId || p.videoId === songId) continue;
    const title = getRunsText(p.title?.runs || []);
    const artists: FormattedArtistRef[] = [];
    for (const run of p.longBylineText?.runs || []) {
      const browse = run?.navigationEndpoint?.browseEndpoint;
      if (
        browse?.browseId?.startsWith('UC') ||
        browse?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig
          ?.pageType === 'MUSIC_PAGE_TYPE_ARTIST'
      ) {
        artists.push({ name: run.text, id: browse.browseId });
      }
    }
    if (artists.length === 0 && p.shortBylineText?.runs?.[0]?.text) {
      artists.push({ name: p.shortBylineText.runs[0].text, id: '' });
    }
    const thumbs = p.thumbnail?.thumbnails || [];
    const duration = parseDurationToSeconds(getRunsText(p.lengthText?.runs || []));
    songs.push(
      formatSongObject({
        videoId: p.videoId,
        title,
        artists,
        imageUrl: getLastThumb(thumbs),
        duration,
      })
    );
  }

  // If watch playlist returned <= 1 item, enrich via search of the song title
  if (songs.length === 0) {
    try {
      const oembed = await fetch(
        `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(songId)}&format=json`,
        { signal: AbortSignal.timeout(5000) }
      );
      if (oembed.ok) {
        const meta = (await oembed.json()) as { title?: string; author_name?: string };
        const q = `${meta.author_name?.replace(/ - Topic$/i, '') || ''} ${meta.title || ''}`.trim();
        if (q) {
          const more = await searchSongs(q);
          return more.filter((s) => s.id !== songId).slice(0, 15);
        }
      }
    } catch {
      // ignore
    }
  }
  return songs;
}

export async function getArtist(artistId: string): Promise<any> {
  const data = await ytMusicPost('browse', { browseId: artistId });
  const header =
    data?.header?.musicImmersiveHeaderRenderer ||
    data?.header?.musicVisualHeaderRenderer ||
    data?.header?.musicDetailHeaderRenderer ||
    {};
  const name = getRunsText(header.title?.runs || []);
  const description = getRunsText(header.description?.runs || []);
  const subText = getRunsText(
    header.subscriptionButton?.subscribeButtonRenderer?.subscriberCountText?.runs || []
  );
  let subCount = 0;
  if (subText) {
    const clean = subText.toUpperCase().replace('SUBSCRIBERS', '').trim();
    if (clean.endsWith('M')) subCount = Math.floor(Number.parseFloat(clean) * 1_000_000);
    else if (clean.endsWith('K')) subCount = Math.floor(Number.parseFloat(clean) * 1_000);
    else if (/^\d+$/.test(clean)) subCount = Number.parseInt(clean, 10);
  }
  const thumbs =
    header.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    header.foregroundThumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    [];

  const sections =
    data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents || [];

  const topSongs: FormattedSong[] = [];
  const albums: FormattedAlbum[] = [];
  const singles: FormattedAlbum[] = [];

  for (const sec of sections) {
    if (sec.musicShelfRenderer?.contents) {
      for (const item of sec.musicShelfRenderer.contents) {
        const parsed = parseResponsiveSongItem(item.musicResponsiveListItemRenderer);
        if (parsed) topSongs.push(parsed);
      }
    }
    if (sec.musicCarouselShelfRenderer?.contents) {
      const shelfTitle = getRunsText(
        sec.musicCarouselShelfRenderer.header?.musicCarouselShelfBasicHeaderRenderer?.title
          ?.runs || []
      ).toLowerCase();
      for (const item of sec.musicCarouselShelfRenderer.contents) {
        const twoRow = item.musicTwoRowItemRenderer;
        if (!twoRow) continue;
        const browseId = twoRow.navigationEndpoint?.browseEndpoint?.browseId || '';
        const itemTitle = getRunsText(twoRow.title?.runs || []);
        const itemSub = getRunsText(twoRow.subtitle?.runs || []);
        const itemThumbs =
          twoRow.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
        if (!browseId || !itemTitle) continue;
        const albumObj: FormattedAlbum = {
          id: browseId,
          name: itemTitle,
          title: itemTitle,
          subtitle: itemSub,
          type: shelfTitle.includes('single') ? 'single' : 'album',
          image: [{ quality: '500x500', url: upgradeThumbUrl(getLastThumb(itemThumbs)) }],
        };
        if (shelfTitle.includes('single')) singles.push(albumObj);
        else if (shelfTitle.includes('album')) albums.push(albumObj);
      }
    }
  }

  return {
    id: artistId,
    name,
    followerCount: subCount,
    description,
    image: [{ quality: '500x500', url: upgradeThumbUrl(getLastThumb(thumbs)) }],
    topSongs,
    albums,
    singles,
    playlists: [],
  };
}

export async function getAlbum(albumId: string): Promise<any> {
  const data = await ytMusicPost('browse', { browseId: albumId });
  const header =
    data?.header?.musicResponsiveHeaderRenderer ||
    data?.header?.musicDetailHeaderRenderer ||
    {};
  const title = getRunsText(header.title?.runs || []);
  const thumbs =
    header.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    data?.background?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    [];
  const albumImage = upgradeThumbUrl(getLastThumb(thumbs));

  const subtitleRuns = header.subtitle?.runs || [];
  const yearMatch = getRunsText(subtitleRuns).match(/\b(19|20)\d{2}\b/);
  const artists: FormattedArtistRef[] = [];
  for (const r of header.straplineTextOne?.runs || subtitleRuns) {
    const bid = r?.navigationEndpoint?.browseEndpoint?.browseId;
    if (bid?.startsWith('UC')) {
      artists.push({ name: r.text, id: bid });
    }
  }
  if (artists.length === 0 && header.straplineTextOne?.runs?.[0]?.text) {
    artists.push({ name: header.straplineTextOne.runs[0].text, id: '' });
  }

  const contents =
    data?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents
      ?.sectionListRenderer?.contents?.[0]?.musicShelfRenderer?.contents ||
    data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents?.[0]?.musicShelfRenderer?.contents ||
    [];

  const tracks: FormattedSong[] = [];
  for (const item of contents) {
    const r = item.musicResponsiveListItemRenderer;
    if (!r) continue;
    const parsed = parseResponsiveSongItem(r);
    if (parsed) {
      if (parsed.artists.primary.length === 0 && artists.length > 0) {
        parsed.artists.primary = artists;
        parsed.subtitle = artists.map((a) => a.name).join(', ');
        parsed.primary_artists = parsed.subtitle;
        parsed.downloadUrl = [
          { quality: '128kbps', url: buildPlayStreamUrl(parsed.id, parsed.title, parsed.subtitle) },
          { quality: '320kbps', url: buildPlayStreamUrl(parsed.id, parsed.title, parsed.subtitle) },
        ];
      }
      if (!parsed.image[0]?.url || parsed.image[0].url.includes('placeholder')) {
        parsed.image = [{ quality: '500x500', url: albumImage }];
      }
      parsed.album = { name: title, id: albumId };
      tracks.push(parsed);
    }
  }

  return {
    id: albumId,
    name: title,
    image: [{ quality: '500x500', url: albumImage }],
    songs: tracks,
    year: yearMatch?.[0] || '',
    songCount: tracks.length,
    artists: { primary: artists },
  };
}

export async function getPlaylist(playlistId: string): Promise<any> {
  const normalizedId =
    playlistId.startsWith('VL') || playlistId.startsWith('MP')
      ? playlistId
      : `VL${playlistId}`;
  const data = await ytMusicPost('browse', { browseId: normalizedId });
  const header =
    data?.header?.musicResponsiveHeaderRenderer ||
    data?.header?.musicDetailHeaderRenderer ||
    data?.header?.musicEditablePlaylistDetailHeaderRenderer?.header
      ?.musicResponsiveHeaderRenderer ||
    {};
  const title = getRunsText(header.title?.runs || []);
  const thumbs = header.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
  const playlistImage = upgradeThumbUrl(getLastThumb(thumbs));
  const author =
    getRunsText(header.straplineTextOne?.runs || []) || 'YouTube Music';

  const contents =
    data?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents
      ?.sectionListRenderer?.contents?.[0]?.musicPlaylistShelfRenderer?.contents ||
    data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents?.[0]?.musicPlaylistShelfRenderer?.contents ||
    [];

  const tracks: FormattedSong[] = [];
  for (const item of contents) {
    const parsed = parseResponsiveSongItem(item.musicResponsiveListItemRenderer);
    if (parsed) tracks.push(parsed);
  }

  return {
    id: playlistId,
    name: title,
    image: [{ quality: '500x500', url: playlistImage }],
    songs: tracks,
    songCount: tracks.length,
    author,
  };
}

export async function getSongsByIds(ids: string[]): Promise<FormattedSong[]> {
  const results: FormattedSong[] = [];
  for (const vid of ids) {
    const cleanId = vid.trim();
    if (!cleanId) continue;
    try {
      const oembed = await fetch(
        `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(cleanId)}&format=json`,
        { signal: AbortSignal.timeout(5000) }
      );
      if (oembed.ok) {
        const info = (await oembed.json()) as {
          title?: string;
          author_name?: string;
          thumbnail_url?: string;
        };
        const artistName = (info.author_name || 'Unknown Artist').replace(/ - Topic$/i, '');
        results.push(
          formatSongObject({
            videoId: cleanId,
            title: info.title || 'Unknown Title',
            artists: [{ name: artistName, id: '' }],
            imageUrl: info.thumbnail_url || '',
          })
        );
      }
    } catch {
      // skip failing ID
    }
  }
  return results;
}

export async function getNewReleases(): Promise<FormattedAlbum[]> {
  const data = await ytMusicPost('browse', {
    browseId: 'FEmusic_new_releases_albums',
  });
  const items =
    data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents?.[0]?.gridRenderer?.items || [];
  const releases: FormattedAlbum[] = [];
  for (const item of items) {
    const r = item.musicTwoRowItemRenderer;
    if (!r) continue;
    const title = getRunsText(r.title?.runs || []);
    const browseId = r.navigationEndpoint?.browseEndpoint?.browseId || '';
    const subRuns = r.subtitle?.runs || [];
    let albumType = 'album';
    let artistName = 'Unknown Artist';
    if (subRuns.length >= 3) {
      albumType = (subRuns[0]?.text || 'Album').toLowerCase();
      artistName = subRuns[2]?.text || 'Unknown Artist';
    } else if (subRuns.length === 1) {
      artistName = subRuns[0]?.text || 'Unknown Artist';
    }
    const thumbs =
      r.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
    if (browseId && title) {
      releases.push({
        id: browseId,
        name: title,
        title,
        subtitle: artistName,
        type: albumType,
        image: [{ quality: '500x500', url: upgradeThumbUrl(getLastThumb(thumbs)) }],
        artists: { primary: [{ name: artistName }] },
      });
    }
  }
  return releases;
}

export async function getHome(): Promise<any> {
  const data = await ytMusicPost('browse', { browseId: 'FEmusic_home' });
  return (
    data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents || []
  );
}
