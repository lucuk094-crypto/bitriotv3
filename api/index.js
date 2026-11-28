import { createRequire as __bitriotCreateRequire } from 'node:module';
const require = __bitriotCreateRequire(import.meta.url);

// server.ts
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

// src/server/ytmusic.ts
var YT_MUSIC_BASE = "https://music.youtube.com/youtubei/v1";
var SEARCH_PARAMS = {
  songs: "EgWKAQIIAWoMEAMQBBAJEAoQBRAV",
  artists: "EgWKAQIgAWoMEAMQBBAJEAoQBRAV",
  albums: "EgWKAQIYAWoMEAMQBBAJEAoQBRAV",
  playlists: "EgWKAQIoAWoMEAMQBBAJEAoQBRAV"
};
function parseDurationToSeconds(text) {
  if (typeof text === "number" && Number.isFinite(text)) return text;
  if (!text || typeof text !== "string") return 0;
  const trimmed = text.trim();
  if (!trimmed.includes(":")) {
    const num = Number.parseInt(trimmed, 10);
    return Number.isFinite(num) ? num : 0;
  }
  const parts = trimmed.split(":").map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}
function upgradeThumbUrl(url) {
  if (!url) return "https://via.placeholder.com/150";
  return url.replace(/=w\d+-h\d+/, "=w544-h544");
}
function buildPlayStreamUrl(videoId, title, artist, duration) {
  const params = new URLSearchParams({ id: videoId });
  if (title) params.set("title", title);
  if (artist) params.set("artist", artist);
  if (duration && duration > 0) params.set("duration", String(Math.round(duration)));
  return `/api/play_stream?${params.toString()}`;
}
function formatSongObject(params) {
  const artistNames = params.artists.map((a) => a.name).filter(Boolean).join(", ");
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
    image: [{ quality: "500x500", url: upgradeThumbUrl(params.imageUrl || "") }],
    url: "",
    downloadUrl: [
      { quality: "128kbps", url: streamUrl },
      { quality: "320kbps", url: streamUrl }
    ],
    has_lyrics: "true",
    album: params.album || { name: "", id: "" },
    primary_artists: artistNames,
    primary_artists_id: params.artists[0]?.id || "",
    artists: { primary: params.artists },
    duration: params.duration || 0,
    type: "song"
  };
}
async function ytMusicPost(endpoint, body) {
  const res = await fetch(`${YT_MUSIC_BASE}/${endpoint}?prettyPrint=false`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      Origin: "https://music.youtube.com",
      Referer: "https://music.youtube.com/"
    },
    body: JSON.stringify({
      context: {
        client: {
          clientName: "WEB_REMIX",
          clientVersion: "1.20241120.01.00",
          hl: "en",
          gl: "US"
        }
      },
      ...body
    }),
    signal: AbortSignal.timeout(12e3)
  });
  if (!res.ok) {
    throw new Error(`YTMusic ${endpoint} HTTP ${res.status}`);
  }
  return res.json();
}
function getRunsText(runs) {
  if (!Array.isArray(runs)) return "";
  return runs.map((r) => r?.text || "").join("");
}
function getLastThumb(thumbnails) {
  if (!Array.isArray(thumbnails) || thumbnails.length === 0) return "";
  return thumbnails[thumbnails.length - 1]?.url || "";
}
function parseResponsiveSongItem(renderer) {
  if (!renderer) return null;
  const flex = renderer.flexColumns || [];
  const col0Runs = flex[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
  const col1Runs = flex[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
  const videoId = renderer.playlistItemData?.videoId || col0Runs[0]?.navigationEndpoint?.watchEndpoint?.videoId || renderer.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId || "";
  if (!videoId) return null;
  const title = getRunsText(col0Runs) || "Unknown Title";
  const artists = [];
  let album = { name: "", id: "" };
  let duration = 0;
  for (const run of col1Runs) {
    const text = run?.text || "";
    if (!text || text === " \u2022 " || text === ", " || text === " & ") continue;
    const browse = run?.navigationEndpoint?.browseEndpoint;
    const pageType = browse?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType || "";
    if (pageType === "MUSIC_PAGE_TYPE_ARTIST" || browse?.browseId?.startsWith("UC")) {
      artists.push({ name: text, id: browse?.browseId || "" });
    } else if (pageType === "MUSIC_PAGE_TYPE_ALBUM" || browse?.browseId?.startsWith("MPREb_")) {
      album = { name: text, id: browse?.browseId || "" };
    } else if (/^\d+:\d{2}(:\d{2})?$/.test(text.trim())) {
      duration = parseDurationToSeconds(text);
    } else if (artists.length === 0 && !text.toLowerCase().includes("plays") && !text.toLowerCase().includes("views") && text !== "Song" && text !== "Video") {
      artists.push({ name: text, id: "" });
    }
  }
  if (!duration && renderer.fixedColumns?.[0]) {
    const fixedRuns = renderer.fixedColumns[0]?.musicResponsiveListItemFixedColumnRenderer?.text?.runs || [];
    duration = parseDurationToSeconds(getRunsText(fixedRuns));
  }
  const thumbs = renderer.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
  return formatSongObject({
    videoId,
    title,
    artists,
    album,
    imageUrl: getLastThumb(thumbs),
    duration
  });
}
function extractShelfContents(data) {
  const sections = data?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
  const items = [];
  for (const sec of sections) {
    if (sec.musicShelfRenderer?.contents) {
      items.push(...sec.musicShelfRenderer.contents);
    }
  }
  return items;
}
async function searchSongs(query) {
  if (!query) return [];
  const lower = query.toLowerCase();
  const isChartQuery = ["latest", "popular", "trending", "hits", "party"].includes(lower);
  if (isChartQuery) {
    try {
      const charts = await ytMusicPost("browse", {
        browseId: "FEmusic_charts",
        formData: { selectedValues: ["US"] }
      });
      const sections = charts?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
      const songs = [];
      const chartPlaylistIds = [];
      for (const sec of sections) {
        const titleText = getRunsText(
          sec.musicCarouselShelfRenderer?.header?.musicCarouselShelfBasicHeaderRenderer?.title?.runs || []
        ).toLowerCase();
        if (titleText.includes("artist") || titleText.includes("podcast") || titleText.includes("genre")) {
          continue;
        }
        const carouselItems = sec.musicCarouselShelfRenderer?.contents || [];
        const shelfItems = sec.musicShelfRenderer?.contents || [];
        for (const entry of [...shelfItems, ...carouselItems]) {
          const item = entry.musicResponsiveListItemRenderer || entry.musicTwoRowItemRenderer;
          if (entry.musicResponsiveListItemRenderer) {
            const parsed2 = parseResponsiveSongItem(entry.musicResponsiveListItemRenderer);
            if (parsed2 && (parsed2.duration === 0 || parsed2.duration <= 720)) {
              songs.push(parsed2);
            }
          } else if (item?.navigationEndpoint?.watchEndpoint?.videoId) {
            const vid = item.navigationEndpoint.watchEndpoint.videoId;
            const title = getRunsText(item.title?.runs || []);
            const sub = getRunsText(item.subtitle?.runs || []);
            const thumbs = item.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
            songs.push(
              formatSongObject({
                videoId: vid,
                title,
                artists: sub ? [{ name: sub.split("\u2022")[0].trim(), id: "" }] : [],
                imageUrl: getLastThumb(thumbs)
              })
            );
          } else if (item?.navigationEndpoint?.browseEndpoint?.browseId?.startsWith("VLPL")) {
            chartPlaylistIds.push(item.navigationEndpoint.browseEndpoint.browseId);
          }
        }
        if (songs.length >= 20) break;
      }
      if (songs.length === 0 && chartPlaylistIds.length > 0) {
        for (const plId of chartPlaylistIds.slice(0, 2)) {
          try {
            const pl = await getPlaylist(plId);
            const plSongs = (pl?.songs || []).filter(
              (s) => s.duration === 0 || s.duration <= 720
            );
            if (plSongs.length > 0) {
              return plSongs.slice(0, 25);
            }
          } catch {
          }
        }
      }
      if (songs.length > 0) return songs.slice(0, 25);
    } catch {
    }
  }
  const effectiveQuery = isChartQuery ? `${query} popular songs` : query;
  const data = await ytMusicPost("search", {
    query: effectiveQuery,
    params: SEARCH_PARAMS.songs
  });
  const rawItems = extractShelfContents(data);
  const parsed = rawItems.map((x) => parseResponsiveSongItem(x.musicResponsiveListItemRenderer)).filter((x) => Boolean(x));
  return isChartQuery ? parsed.filter((x) => x.duration === 0 || x.duration <= 720) : parsed;
}
async function searchSuggestions(query) {
  if (!query) return [];
  const data = await ytMusicPost("music/get_search_suggestions", { input: query });
  const contents = data?.contents?.[0]?.searchSuggestionsSectionRenderer?.contents || [];
  const out = [];
  for (const c of contents) {
    const runs = c.searchSuggestionRenderer?.suggestion?.runs;
    if (Array.isArray(runs)) {
      const txt = getRunsText(runs).trim();
      if (txt) out.push(txt);
    }
  }
  return out;
}
async function searchArtists(query) {
  if (!query) return [];
  const lower = query.toLowerCase();
  if (["latest", "popular", "trending", "hits", "party"].includes(lower)) {
    try {
      const charts = await ytMusicPost("browse", {
        browseId: "FEmusic_charts",
        formData: { selectedValues: ["US"] }
      });
      const sections = charts?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
      const topArtistSec = sections.find(
        (s) => getRunsText(
          s.musicCarouselShelfRenderer?.header?.musicCarouselShelfBasicHeaderRenderer?.title?.runs || []
        ).toLowerCase().includes("artist")
      );
      const items = topArtistSec?.musicCarouselShelfRenderer?.contents || [];
      const chartArtists = [];
      for (const item of items) {
        const r = item.musicResponsiveListItemRenderer;
        if (!r) continue;
        const browseId = r.navigationEndpoint?.browseEndpoint?.browseId || "";
        const name = getRunsText(
          r.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []
        );
        const thumbs = r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
        if (browseId && name) {
          chartArtists.push({
            id: browseId,
            name,
            title: name,
            subtitle: "Artist",
            type: "artist",
            image: [{ quality: "500x500", url: upgradeThumbUrl(getLastThumb(thumbs)) }]
          });
        }
      }
      if (chartArtists.length > 0) return chartArtists.slice(0, 12);
    } catch {
    }
  }
  const q = ["latest", "popular", "trending", "hits", "party"].includes(lower) ? `${query} popular artists` : query;
  const data = await ytMusicPost("search", {
    query: q,
    params: SEARCH_PARAMS.artists
  });
  const rawItems = extractShelfContents(data);
  const out = [];
  for (const item of rawItems) {
    const r = item.musicResponsiveListItemRenderer;
    if (!r) continue;
    const browseId = r.navigationEndpoint?.browseEndpoint?.browseId || "";
    const name = getRunsText(
      r.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []
    );
    const thumbs = r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
    if (browseId && name) {
      out.push({
        id: browseId,
        name,
        title: name,
        subtitle: "Artist",
        type: "artist",
        image: [{ quality: "500x500", url: upgradeThumbUrl(getLastThumb(thumbs)) }]
      });
    }
  }
  return out;
}
async function searchAlbums(query) {
  if (!query) return [];
  const data = await ytMusicPost("search", {
    query,
    params: SEARCH_PARAMS.albums
  });
  const rawItems = extractShelfContents(data);
  const out = [];
  for (const item of rawItems) {
    const r = item.musicResponsiveListItemRenderer;
    if (!r) continue;
    const browseId = r.navigationEndpoint?.browseEndpoint?.browseId || "";
    const title = getRunsText(
      r.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []
    );
    const subRuns = r.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
    const subtitle = getRunsText(subRuns);
    const thumbs = r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
    if (browseId && title) {
      out.push({
        id: browseId,
        name: title,
        title,
        subtitle,
        type: "album",
        image: [{ quality: "500x500", url: upgradeThumbUrl(getLastThumb(thumbs)) }]
      });
    }
  }
  return out;
}
async function searchPlaylists(query) {
  if (!query) return [];
  const data = await ytMusicPost("search", {
    query,
    params: SEARCH_PARAMS.playlists
  });
  const rawItems = extractShelfContents(data);
  const out = [];
  for (const item of rawItems) {
    const r = item.musicResponsiveListItemRenderer;
    if (!r) continue;
    const browseId = r.navigationEndpoint?.browseEndpoint?.browseId || "";
    const title = getRunsText(
      r.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []
    );
    const subRuns = r.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
    const subtitle = getRunsText(subRuns) || "Playlist";
    const thumbs = r.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
    if (browseId && title) {
      out.push({
        id: browseId,
        name: title,
        title,
        subtitle,
        type: "playlist",
        image: [{ quality: "500x500", url: upgradeThumbUrl(getLastThumb(thumbs)) }]
      });
    }
  }
  return out;
}
async function getRelatedSongs(songId) {
  if (!songId) return [];
  const data = await ytMusicPost("next", { videoId: songId, isAudioOnly: true });
  const queueContents = data?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents || [];
  const songs = [];
  for (const item of queueContents) {
    const p = item.playlistPanelVideoRenderer;
    if (!p || !p.videoId || p.videoId === songId) continue;
    const title = getRunsText(p.title?.runs || []);
    const artists = [];
    for (const run of p.longBylineText?.runs || []) {
      const browse = run?.navigationEndpoint?.browseEndpoint;
      if (browse?.browseId?.startsWith("UC") || browse?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType === "MUSIC_PAGE_TYPE_ARTIST") {
        artists.push({ name: run.text, id: browse.browseId });
      }
    }
    if (artists.length === 0 && p.shortBylineText?.runs?.[0]?.text) {
      artists.push({ name: p.shortBylineText.runs[0].text, id: "" });
    }
    const thumbs = p.thumbnail?.thumbnails || [];
    const duration = parseDurationToSeconds(getRunsText(p.lengthText?.runs || []));
    songs.push(
      formatSongObject({
        videoId: p.videoId,
        title,
        artists,
        imageUrl: getLastThumb(thumbs),
        duration
      })
    );
  }
  if (songs.length === 0) {
    try {
      const oembed = await fetch(
        `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(songId)}&format=json`,
        { signal: AbortSignal.timeout(5e3) }
      );
      if (oembed.ok) {
        const meta = await oembed.json();
        const q = `${meta.author_name?.replace(/ - Topic$/i, "") || ""} ${meta.title || ""}`.trim();
        if (q) {
          const more = await searchSongs(q);
          return more.filter((s) => s.id !== songId).slice(0, 15);
        }
      }
    } catch {
    }
  }
  return songs;
}
async function getArtist(artistId) {
  const data = await ytMusicPost("browse", { browseId: artistId });
  const header = data?.header?.musicImmersiveHeaderRenderer || data?.header?.musicVisualHeaderRenderer || data?.header?.musicDetailHeaderRenderer || {};
  const name = getRunsText(header.title?.runs || []);
  const description = getRunsText(header.description?.runs || []);
  const subText = getRunsText(
    header.subscriptionButton?.subscribeButtonRenderer?.subscriberCountText?.runs || []
  );
  let subCount = 0;
  if (subText) {
    const clean = subText.toUpperCase().replace("SUBSCRIBERS", "").trim();
    if (clean.endsWith("M")) subCount = Math.floor(Number.parseFloat(clean) * 1e6);
    else if (clean.endsWith("K")) subCount = Math.floor(Number.parseFloat(clean) * 1e3);
    else if (/^\d+$/.test(clean)) subCount = Number.parseInt(clean, 10);
  }
  const thumbs = header.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || header.foregroundThumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
  const sections = data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
  const topSongs = [];
  const albums = [];
  const singles = [];
  for (const sec of sections) {
    if (sec.musicShelfRenderer?.contents) {
      for (const item of sec.musicShelfRenderer.contents) {
        const parsed = parseResponsiveSongItem(item.musicResponsiveListItemRenderer);
        if (parsed) topSongs.push(parsed);
      }
    }
    if (sec.musicCarouselShelfRenderer?.contents) {
      const shelfTitle = getRunsText(
        sec.musicCarouselShelfRenderer.header?.musicCarouselShelfBasicHeaderRenderer?.title?.runs || []
      ).toLowerCase();
      for (const item of sec.musicCarouselShelfRenderer.contents) {
        const twoRow = item.musicTwoRowItemRenderer;
        if (!twoRow) continue;
        const browseId = twoRow.navigationEndpoint?.browseEndpoint?.browseId || "";
        const itemTitle = getRunsText(twoRow.title?.runs || []);
        const itemSub = getRunsText(twoRow.subtitle?.runs || []);
        const itemThumbs = twoRow.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
        if (!browseId || !itemTitle) continue;
        const albumObj = {
          id: browseId,
          name: itemTitle,
          title: itemTitle,
          subtitle: itemSub,
          type: shelfTitle.includes("single") ? "single" : "album",
          image: [{ quality: "500x500", url: upgradeThumbUrl(getLastThumb(itemThumbs)) }]
        };
        if (shelfTitle.includes("single")) singles.push(albumObj);
        else if (shelfTitle.includes("album")) albums.push(albumObj);
      }
    }
  }
  return {
    id: artistId,
    name,
    followerCount: subCount,
    description,
    image: [{ quality: "500x500", url: upgradeThumbUrl(getLastThumb(thumbs)) }],
    topSongs,
    albums,
    singles,
    playlists: []
  };
}
async function getAlbum(albumId) {
  const data = await ytMusicPost("browse", { browseId: albumId });
  const header = data?.header?.musicResponsiveHeaderRenderer || data?.header?.musicDetailHeaderRenderer || {};
  const title = getRunsText(header.title?.runs || []);
  const thumbs = header.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || data?.background?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
  const albumImage = upgradeThumbUrl(getLastThumb(thumbs));
  const subtitleRuns = header.subtitle?.runs || [];
  const yearMatch = getRunsText(subtitleRuns).match(/\b(19|20)\d{2}\b/);
  const artists = [];
  for (const r of header.straplineTextOne?.runs || subtitleRuns) {
    const bid = r?.navigationEndpoint?.browseEndpoint?.browseId;
    if (bid?.startsWith("UC")) {
      artists.push({ name: r.text, id: bid });
    }
  }
  if (artists.length === 0 && header.straplineTextOne?.runs?.[0]?.text) {
    artists.push({ name: header.straplineTextOne.runs[0].text, id: "" });
  }
  const contents = data?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents?.sectionListRenderer?.contents?.[0]?.musicShelfRenderer?.contents || data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]?.musicShelfRenderer?.contents || [];
  const tracks = [];
  for (const item of contents) {
    const r = item.musicResponsiveListItemRenderer;
    if (!r) continue;
    const parsed = parseResponsiveSongItem(r);
    if (parsed) {
      if (parsed.artists.primary.length === 0 && artists.length > 0) {
        parsed.artists.primary = artists;
        parsed.subtitle = artists.map((a) => a.name).join(", ");
        parsed.primary_artists = parsed.subtitle;
        parsed.downloadUrl = [
          { quality: "128kbps", url: buildPlayStreamUrl(parsed.id, parsed.title, parsed.subtitle) },
          { quality: "320kbps", url: buildPlayStreamUrl(parsed.id, parsed.title, parsed.subtitle) }
        ];
      }
      if (!parsed.image[0]?.url || parsed.image[0].url.includes("placeholder")) {
        parsed.image = [{ quality: "500x500", url: albumImage }];
      }
      parsed.album = { name: title, id: albumId };
      tracks.push(parsed);
    }
  }
  return {
    id: albumId,
    name: title,
    image: [{ quality: "500x500", url: albumImage }],
    songs: tracks,
    year: yearMatch?.[0] || "",
    songCount: tracks.length,
    artists: { primary: artists }
  };
}
async function getPlaylist(playlistId) {
  const normalizedId = playlistId.startsWith("VL") || playlistId.startsWith("MP") ? playlistId : `VL${playlistId}`;
  const data = await ytMusicPost("browse", { browseId: normalizedId });
  const header = data?.header?.musicResponsiveHeaderRenderer || data?.header?.musicDetailHeaderRenderer || data?.header?.musicEditablePlaylistDetailHeaderRenderer?.header?.musicResponsiveHeaderRenderer || {};
  const title = getRunsText(header.title?.runs || []);
  const thumbs = header.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
  const playlistImage = upgradeThumbUrl(getLastThumb(thumbs));
  const author = getRunsText(header.straplineTextOne?.runs || []) || "YouTube Music";
  const contents = data?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents?.sectionListRenderer?.contents?.[0]?.musicPlaylistShelfRenderer?.contents || data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]?.musicPlaylistShelfRenderer?.contents || [];
  const tracks = [];
  for (const item of contents) {
    const parsed = parseResponsiveSongItem(item.musicResponsiveListItemRenderer);
    if (parsed) tracks.push(parsed);
  }
  return {
    id: playlistId,
    name: title,
    image: [{ quality: "500x500", url: playlistImage }],
    songs: tracks,
    songCount: tracks.length,
    author
  };
}
async function getSongsByIds(ids) {
  const results = [];
  for (const vid of ids) {
    const cleanId = vid.trim();
    if (!cleanId) continue;
    try {
      const oembed = await fetch(
        `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(cleanId)}&format=json`,
        { signal: AbortSignal.timeout(5e3) }
      );
      if (oembed.ok) {
        const info = await oembed.json();
        const artistName = (info.author_name || "Unknown Artist").replace(/ - Topic$/i, "");
        results.push(
          formatSongObject({
            videoId: cleanId,
            title: info.title || "Unknown Title",
            artists: [{ name: artistName, id: "" }],
            imageUrl: info.thumbnail_url || ""
          })
        );
      }
    } catch {
    }
  }
  return results;
}
async function getNewReleases() {
  const data = await ytMusicPost("browse", {
    browseId: "FEmusic_new_releases_albums"
  });
  const items = data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]?.gridRenderer?.items || [];
  const releases = [];
  for (const item of items) {
    const r = item.musicTwoRowItemRenderer;
    if (!r) continue;
    const title = getRunsText(r.title?.runs || []);
    const browseId = r.navigationEndpoint?.browseEndpoint?.browseId || "";
    const subRuns = r.subtitle?.runs || [];
    let albumType = "album";
    let artistName = "Unknown Artist";
    if (subRuns.length >= 3) {
      albumType = (subRuns[0]?.text || "Album").toLowerCase();
      artistName = subRuns[2]?.text || "Unknown Artist";
    } else if (subRuns.length === 1) {
      artistName = subRuns[0]?.text || "Unknown Artist";
    }
    const thumbs = r.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
    if (browseId && title) {
      releases.push({
        id: browseId,
        name: title,
        title,
        subtitle: artistName,
        type: albumType,
        image: [{ quality: "500x500", url: upgradeThumbUrl(getLastThumb(thumbs)) }],
        artists: { primary: [{ name: artistName }] }
      });
    }
  }
  return releases;
}
async function getHome() {
  const data = await ytMusicPost("browse", { browseId: "FEmusic_home" });
  return data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
}

// src/server/desEcb.ts
var IP = [
  58,
  50,
  42,
  34,
  26,
  18,
  10,
  2,
  60,
  52,
  44,
  36,
  28,
  20,
  12,
  4,
  62,
  54,
  46,
  38,
  30,
  22,
  14,
  6,
  64,
  56,
  48,
  40,
  32,
  24,
  16,
  8,
  57,
  49,
  41,
  33,
  25,
  17,
  9,
  1,
  59,
  51,
  43,
  35,
  27,
  19,
  11,
  3,
  61,
  53,
  45,
  37,
  29,
  21,
  13,
  5,
  63,
  55,
  47,
  39,
  31,
  23,
  15,
  7
];
var FP = [
  40,
  8,
  48,
  16,
  56,
  24,
  64,
  32,
  39,
  7,
  47,
  15,
  55,
  23,
  63,
  31,
  38,
  6,
  46,
  14,
  54,
  22,
  62,
  30,
  37,
  5,
  45,
  13,
  53,
  21,
  61,
  29,
  36,
  4,
  44,
  12,
  52,
  20,
  60,
  28,
  35,
  3,
  43,
  11,
  51,
  19,
  59,
  27,
  34,
  2,
  42,
  10,
  50,
  18,
  58,
  26,
  33,
  1,
  41,
  9,
  49,
  17,
  57,
  25
];
var E = [
  32,
  1,
  2,
  3,
  4,
  5,
  4,
  5,
  6,
  7,
  8,
  9,
  8,
  9,
  10,
  11,
  12,
  13,
  12,
  13,
  14,
  15,
  16,
  17,
  16,
  17,
  18,
  19,
  20,
  21,
  20,
  21,
  22,
  23,
  24,
  25,
  24,
  25,
  26,
  27,
  28,
  29,
  28,
  29,
  30,
  31,
  32,
  1
];
var P = [
  16,
  7,
  20,
  21,
  29,
  12,
  28,
  17,
  1,
  15,
  23,
  26,
  5,
  18,
  31,
  10,
  2,
  8,
  24,
  14,
  32,
  27,
  3,
  9,
  19,
  13,
  30,
  6,
  22,
  11,
  4,
  25
];
var PC1 = [
  57,
  49,
  41,
  33,
  25,
  17,
  9,
  1,
  58,
  50,
  42,
  34,
  26,
  18,
  10,
  2,
  59,
  51,
  43,
  35,
  27,
  19,
  11,
  3,
  60,
  52,
  44,
  36,
  63,
  55,
  47,
  39,
  31,
  23,
  15,
  7,
  62,
  54,
  46,
  38,
  30,
  22,
  14,
  6,
  61,
  53,
  45,
  37,
  29,
  21,
  13,
  5,
  28,
  20,
  12,
  4
];
var PC2 = [
  14,
  17,
  11,
  24,
  1,
  5,
  3,
  28,
  15,
  6,
  21,
  10,
  23,
  19,
  12,
  4,
  26,
  8,
  16,
  7,
  27,
  20,
  13,
  2,
  41,
  52,
  31,
  37,
  47,
  55,
  30,
  40,
  51,
  45,
  33,
  48,
  44,
  49,
  39,
  56,
  34,
  53,
  46,
  42,
  50,
  36,
  29,
  32
];
var SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];
var SBOX = [
  [
    [14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7],
    [0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8],
    [4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0],
    [15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13]
  ],
  [
    [15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10],
    [3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10, 6, 9, 11, 5],
    [0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15],
    [13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9]
  ],
  [
    [10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8],
    [13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1],
    [13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7],
    [1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12]
  ],
  [
    [7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15],
    [13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9],
    [10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4],
    [3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14]
  ],
  [
    [2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9],
    [14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6],
    [4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14],
    [11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3]
  ],
  [
    [12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11],
    [10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8],
    [9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6],
    [4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13]
  ],
  [
    [4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1],
    [13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6],
    [1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2],
    [6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12]
  ],
  [
    [13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7],
    [1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2],
    [7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8],
    [2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11]
  ]
];
function bytesToBits(bytes) {
  const bits = [];
  for (let i = 0; i < bytes.length; i++) {
    for (let b = 7; b >= 0; b--) {
      bits.push(bytes[i] >> b & 1);
    }
  }
  return bits;
}
function bitsToBytes(bits) {
  const bytes = new Uint8Array(bits.length / 8);
  for (let i = 0; i < bytes.length; i++) {
    let val = 0;
    for (let b = 0; b < 8; b++) {
      val = val << 1 | bits[i * 8 + b];
    }
    bytes[i] = val;
  }
  return bytes;
}
function permute(bits, table) {
  return table.map((pos) => bits[pos - 1]);
}
function leftRotate(bits, n) {
  return bits.slice(n).concat(bits.slice(0, n));
}
function generateSubkeys(keyBytes) {
  const keyBits = permute(bytesToBits(keyBytes), PC1);
  let left = keyBits.slice(0, 28);
  let right = keyBits.slice(28, 56);
  const subkeys = [];
  for (let i = 0; i < 16; i++) {
    left = leftRotate(left, SHIFTS[i]);
    right = leftRotate(right, SHIFTS[i]);
    subkeys.push(permute(left.concat(right), PC2));
  }
  return subkeys;
}
function feistel(right, subkey) {
  const expanded = permute(right, E);
  const xored = expanded.map((b, i) => b ^ subkey[i]);
  const sOut = [];
  for (let i = 0; i < 8; i++) {
    const chunk = xored.slice(i * 6, i * 6 + 6);
    const row = chunk[0] << 1 | chunk[5];
    const col = chunk[1] << 3 | chunk[2] << 2 | chunk[3] << 1 | chunk[4];
    const val = SBOX[i][row][col];
    for (let b = 3; b >= 0; b--) {
      sOut.push(val >> b & 1);
    }
  }
  return permute(sOut, P);
}
function decryptBlock(block, subkeys) {
  const bits = permute(bytesToBits(block), IP);
  let left = bits.slice(0, 32);
  let right = bits.slice(32, 64);
  for (let i = 15; i >= 0; i--) {
    const f = feistel(right, subkeys[i]);
    const nextRight = left.map((b, idx) => b ^ f[idx]);
    left = right;
    right = nextRight;
  }
  return bitsToBytes(permute(right.concat(left), FP));
}
function decryptDesEcbBase64(encryptedBase64, key = "38346591") {
  const raw = Buffer.from(encryptedBase64, "base64");
  if (raw.length === 0 || raw.length % 8 !== 0) {
    throw new Error("Invalid DES-ECB ciphertext length");
  }
  const keyBytes = Buffer.from(key, "utf8");
  const subkeys = generateSubkeys(keyBytes);
  const out = Buffer.alloc(raw.length);
  for (let offset = 0; offset < raw.length; offset += 8) {
    const dec = decryptBlock(raw.subarray(offset, offset + 8), subkeys);
    out.set(dec, offset);
  }
  const pad = out[out.length - 1];
  if (pad >= 1 && pad <= 8) {
    const validPad = out.subarray(out.length - pad).every((b) => b === pad);
    if (validPad) {
      return out.subarray(0, out.length - pad).toString("utf8");
    }
  }
  return out.toString("utf8");
}
function buildJioSaavnStreamUrls(encryptedMediaUrl) {
  const decoded = decryptDesEcbBase64(encryptedMediaUrl, "38346591").trim();
  const candidates = [
    decoded.replace("_96.mp4", "_320.mp4"),
    decoded.replace("_96.mp4", "_160.mp4"),
    decoded
  ];
  return [...new Set(candidates)].filter((u) => u.startsWith("http"));
}

// src/server/streamResolver.ts
var STREAM_TTL_MS = 10 * 60 * 1e3;
var MAX_BUFFERED_CACHE_ITEMS = 8;
var streamCache = /* @__PURE__ */ new Map();
var cachedScClientId = "";
var cachedScClientIdExpiresAt = 0;
function setStreamCache(videoId, entry) {
  if (streamCache.has(videoId)) {
    streamCache.delete(videoId);
  }
  streamCache.set(videoId, entry);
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
function normalizeTrackQuery(title, artist) {
  const cleanTitle = title.replace(/\(official.*?\)/gi, "").replace(/\[official.*?\]/gi, "").replace(/\(lyrics.*?\)/gi, "").replace(/\(audio.*?\)/gi, "").replace(/\(feat\..*?\)/gi, "").replace(/ft\..*$/i, "").trim();
  const cleanArtist = artist.replace(/ - Topic$/i, "").split(",")[0].trim();
  return `${cleanTitle} ${cleanArtist}`.trim();
}
function normText(s) {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}
var VARIANT_TOKENS = [
  "slowed",
  "reverb",
  "sped up",
  "nightcore",
  "karaoke",
  "instrumental",
  "remix",
  "cover",
  "8d audio"
];
function scoreCandidateMatch(candTitle, candArtist, targetTitle, targetArtist, candDurationSec = 0, targetDurationSec = 0) {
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
  const targetWords = tt.split(" ").filter((w) => w.length > 2);
  for (const w of targetWords) {
    if (ct.includes(w)) score += 10;
  }
  if (ta) {
    const artistWords = ta.split(" ").filter((w) => w.length > 2);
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
function isFullLengthSoundCloudTrack(track, targetDurationSec = 0) {
  if (!track || track.policy === "SNIP") return false;
  const durMs = Number(track.duration || 0);
  const fullDurMs = Number(track.full_duration || durMs);
  if (durMs <= 0) return false;
  if (durMs < 6e4 && !(targetDurationSec > 0 && targetDurationSec < 60)) {
    return false;
  }
  if (fullDurMs > 0 && durMs < fullDurMs * 0.7) {
    return false;
  }
  const transcodings = track.media?.transcodings;
  return Array.isArray(transcodings) && transcodings.length > 0;
}
async function resolveTrackMetaFromYouTube(videoId) {
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&format=json`,
      { signal: AbortSignal.timeout(5e3) }
    );
    if (!res.ok) return null;
    const data = await res.json();
    return {
      title: data.title || "",
      artist: (data.author_name || "").replace(/ - Topic$/i, "")
    };
  } catch {
    return null;
  }
}
function mp4HasEncryptedSampleEntry(buf) {
  const head = buf.subarray(0, Math.min(buf.length, 4e5));
  return head.includes(Buffer.from("enca"));
}
function mp4LooksPlayable(buf) {
  if (buf.length < 1e3) return false;
  const head = buf.subarray(0, 256);
  const brand = head.subarray(4, 8).toString("latin1");
  if (brand !== "ftyp") return false;
  const headText = buf.subarray(0, Math.min(buf.length, 4e5)).toString("latin1");
  if (!headText.includes("moov")) return false;
  return !mp4HasEncryptedSampleEntry(buf);
}
var DURATION_TOLERANCE_SEC = 8;
function containerDurationSec(buf) {
  if (!buf || buf.length < 64) return 0;
  const hasMoof = buf.indexOf("moof") >= 0;
  if (hasMoof) {
    const fragmented2 = mp4DurationSec(buf);
    if (fragmented2 > 0) return fragmented2;
  }
  const mvhdIdx = buf.indexOf("mvhd");
  if (mvhdIdx > 0 && mvhdIdx + 32 <= buf.length) {
    const version = buf[mvhdIdx + 4];
    try {
      if (version === 1 && mvhdIdx + 44 <= buf.length) {
        const scale = buf.readUInt32BE(mvhdIdx + 24);
        const dur = Number(buf.readBigUInt64BE(mvhdIdx + 28));
        if (scale > 0 && dur > 0) return Math.round(dur / scale * 100) / 100;
      } else {
        const scale = buf.readUInt32BE(mvhdIdx + 16);
        const dur = buf.readUInt32BE(mvhdIdx + 20);
        if (scale > 0 && dur > 0) return Math.round(dur / scale * 100) / 100;
      }
    } catch {
    }
  }
  const fragmented = mp4DurationSec(buf);
  if (fragmented > 0) return fragmented;
  const mp3 = mp3DurationSec(buf);
  if (mp3 > 0) return mp3;
  return 0;
}
function isDurationAcceptable(candidateSec, targetSec, tolerance = DURATION_TOLERANCE_SEC) {
  if (!Number.isFinite(candidateSec) || !Number.isFinite(targetSec)) return true;
  if (targetSec <= 0 || candidateSec <= 0) return true;
  return Math.abs(candidateSec - targetSec) <= tolerance;
}
function hlsPlaylistDurationSec(playlist) {
  let total = 0;
  for (const line of playlist.split("\n")) {
    const m = line.trim().match(/^#EXTINF:\s*([\d.]+)/);
    if (m) total += Number.parseFloat(m[1]) || 0;
  }
  return Math.round(total * 100) / 100;
}
function parseTfhdDefaultDuration(buf, tfhdIdx) {
  if (tfhdIdx < 0 || tfhdIdx + 12 > buf.length) return null;
  const flags = buf.readUIntBE(tfhdIdx + 5, 3);
  if ((flags & 8) === 0) return null;
  let off = tfhdIdx + 12;
  if ((flags & 1) !== 0) off += 8;
  if ((flags & 2) !== 0) off += 4;
  if (off + 4 > buf.length) return null;
  const value = buf.readUInt32BE(off);
  return Number.isFinite(value) ? value : null;
}
function mp4DurationSec(buf) {
  if (!buf || buf.length < 64) return 0;
  let timescale = 0;
  const mdhdIdx = buf.indexOf("mdhd");
  if (mdhdIdx > 0 && mdhdIdx + 24 < buf.length) {
    const version = buf[mdhdIdx + 4];
    try {
      timescale = version === 1 ? buf.readUInt32BE(mdhdIdx + 24) : buf.readUInt32BE(mdhdIdx + 16);
    } catch {
      timescale = 0;
    }
  }
  const tfhdDefaults = [];
  {
    let cursor2 = 0;
    while (true) {
      const idx = buf.indexOf("tfhd", cursor2);
      if (idx < 0) break;
      cursor2 = idx + 4;
      const duration = parseTfhdDefaultDuration(buf, idx);
      if (duration !== null && duration <= 44100 * 10) {
        tfhdDefaults.push({ at: idx, duration });
      }
    }
  }
  let trexDefaultDur = 0;
  const trexIdx = buf.indexOf("trex");
  if (trexIdx > 0 && trexIdx + 24 <= buf.length) {
    trexDefaultDur = buf.readUInt32BE(trexIdx + 16) || 0;
  }
  const defaultDurFor = (trunAt) => {
    let dur = trexDefaultDur;
    for (const entry of tfhdDefaults) {
      if (entry.at < trunAt) dur = entry.duration;
      else break;
    }
    return dur;
  };
  let sampleUnits = 0;
  let cursor = 0;
  const trunTag = Buffer.from("trun");
  while (true) {
    const idx = buf.indexOf(trunTag, cursor);
    if (idx < 0 || idx + 12 > buf.length) break;
    cursor = idx + 4;
    const flags = buf.readUIntBE(idx + 5, 3);
    const sampleCount = buf.readUInt32BE(idx + 8);
    if (sampleCount > 1e6) continue;
    let offset = idx + 12;
    if (flags & 1) offset += 4;
    if (flags & 4) offset += 4;
    const hasDuration = (flags & 256) !== 0;
    const hasSize = (flags & 512) !== 0;
    const hasFlags = (flags & 1024) !== 0;
    const hasCto = (flags & 2048) !== 0;
    const perSample = (hasDuration ? 4 : 0) + (hasSize ? 4 : 0) + (hasFlags ? 4 : 0) + (hasCto ? 4 : 0);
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
  return Math.round(sampleUnits / timescale * 100) / 100;
}
function mp3DurationSec(buf) {
  if (!buf || buf.length < 4) return 0;
  const bitratesV1L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
  const bitratesV2L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
  const sampleRates = {
    3: [44100, 48e3, 32e3],
    2: [22050, 24e3, 16e3],
    0: [11025, 12e3, 8e3]
  };
  const skipId3 = buf[0] === 73 && buf[1] === 68 && buf[2] === 51 ? 10 + ((buf[6] & 127) << 21 | (buf[7] & 127) << 14 | (buf[8] & 127) << 7 | buf[9] & 127) : 0;
  const scan = (start) => {
    for (let i = start; i < buf.length - 4; i++) {
      if (buf[i] !== 255 || (buf[i + 1] & 224) !== 224) continue;
      const verBits = buf[i + 1] >> 3 & 3;
      const layer = buf[i + 1] >> 1 & 3;
      if (verBits === 1 || layer !== 1) continue;
      const brIdx = buf[i + 2] >> 4 & 15;
      const srIdx = buf[i + 2] >> 2 & 3;
      if (brIdx === 0 || brIdx === 15 || srIdx === 3) continue;
      const table = verBits === 3 ? bitratesV1L3 : bitratesV2L3;
      const bitrate = table[brIdx] * 1e3;
      const sampleRate = sampleRates[verBits === 3 ? 3 : verBits === 2 ? 2 : 0][srIdx];
      if (!bitrate || !sampleRate) continue;
      const mono = (buf[i + 3] >> 6 & 3) === 3;
      const frameLen = Math.floor(144 * bitrate / sampleRate) + (mono ? 0 : 0);
      if (frameLen <= 4) continue;
      const frames = Math.floor((buf.length - i) / frameLen);
      return Math.round(frames * 1152 / sampleRate * 100) / 100;
    }
    return 0;
  };
  return scan(skipId3) || scan(0);
}
function isEncryptedSoundCloudTranscoding(tc) {
  const protocol = String(tc?.format?.protocol || "").toLowerCase();
  if (protocol.includes("encrypted")) return true;
  if (protocol === "hls" || protocol === "progressive") return false;
  return true;
}
async function tryYouTubeInnerTubeStream(videoId) {
  const ua = "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip";
  try {
    const res = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": ua
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: "ANDROID_VR",
            clientVersion: "1.60.19",
            deviceMake: "Oculus",
            deviceModel: "Quest 3",
            androidSdkVersion: 32
          }
        },
        videoId
      }),
      signal: AbortSignal.timeout(7e3)
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.playabilityStatus?.status !== "OK") return null;
    const formats = data?.streamingData?.adaptiveFormats || [];
    const audioFormats = formats.filter((f) => typeof f.mimeType === "string" && f.mimeType.startsWith("audio/") && f.url).sort((a, b) => {
      const aMp4 = a.mimeType.includes("audio/mp4") ? 1 : 0;
      const bMp4 = b.mimeType.includes("audio/mp4") ? 1 : 0;
      if (aMp4 !== bMp4) return bMp4 - aMp4;
      return (b.bitrate || 0) - (a.bitrate || 0);
    });
    if (audioFormats.length === 0) return null;
    const chosen = audioFormats[0];
    const probe = await fetch(chosen.url, {
      headers: { Range: "bytes=0-1", "User-Agent": ua },
      signal: AbortSignal.timeout(5e3)
    });
    if (!probe.ok && probe.status !== 206) return null;
    return {
      url: chosen.url,
      mimeType: chosen.mimeType.split(";")[0] || "audio/mp4",
      source: "youtube",
      userAgent: ua,
      expiresAt: Date.now() + STREAM_TTL_MS
    };
  } catch {
    return null;
  }
}
async function readRemoteDurationSec(url) {
  try {
    const res = await fetch(url, {
      headers: { Range: "bytes=0-524287" },
      signal: AbortSignal.timeout(8e3)
    });
    if (!res.ok && res.status !== 206) return 0;
    const head = Buffer.from(await res.arrayBuffer());
    return containerDurationSec(head);
  } catch {
    return 0;
  }
}
async function tryJioSaavnStream(title, artist, durationHintSec = 0) {
  const query = normalizeTrackQuery(title, artist);
  if (!query) return null;
  try {
    const res = await fetch(
      `https://www.jiosaavn.com/api.php?__call=search.getResults&p=1&q=${encodeURIComponent(query)}&_format=json&_marker=0&api_version=4&ctx=web6dot0`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        },
        signal: AbortSignal.timeout(7e3)
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const results = data.results || [];
    if (results.length === 0) return null;
    const cleanTargetTitle = normalizeTrackQuery(title, "");
    const cleanTargetArtist = artist.replace(/ - Topic$/i, "").split(",")[0].trim();
    const artistWords = normText(cleanTargetArtist).split(" ").filter((w) => w.length > 2);
    const scored = results.filter((r) => r?.more_info?.encrypted_media_url).map((r) => {
      const candArtist = r.more_info?.artistMap?.primary_artists?.map((x) => x.name).join(" ") || r.subtitle || "";
      const candDur = Number(r.more_info?.duration || 0);
      const s = scoreCandidateMatch(
        r.title || "",
        candArtist,
        cleanTargetTitle || title,
        cleanTargetArtist,
        candDur,
        durationHintSec
      );
      const normCandArt = normText(candArtist);
      const hasArtistMatch = artistWords.length === 0 || artistWords.some((w) => normCandArt.includes(w));
      const durationMismatch = durationHintSec >= 60 && candDur > 0 && Math.abs(candDur - durationHintSec) > 15;
      return { item: r, score: s, hasArtistMatch, durationMismatch, candDur };
    }).filter(
      (entry) => entry.hasArtistMatch && !entry.durationMismatch && entry.score >= (artistWords.length > 0 ? 60 : 50)
    ).sort((a, b) => b.score - a.score);
    for (const entry of scored.slice(0, 3)) {
      const urls = buildJioSaavnStreamUrls(entry.item.more_info.encrypted_media_url);
      for (const candidateUrl of urls) {
        try {
          const probe = await fetch(candidateUrl, {
            headers: { Range: "bytes=0-1" },
            signal: AbortSignal.timeout(5e3)
          });
          if (probe.ok || probe.status === 206) {
            const detected = String(probe.headers.get("content-type") || "").toLowerCase();
            const mimeType = detected.includes("mpeg") && !detected.includes("mp4") ? "audio/mpeg" : "audio/mp4";
            const headDuration = await readRemoteDurationSec(candidateUrl);
            if (!isDurationAcceptable(headDuration, durationHintSec)) {
              continue;
            }
            return {
              url: candidateUrl,
              mimeType,
              source: "jiosaavn",
              measuredSec: headDuration,
              expiresAt: Date.now() + STREAM_TTL_MS
            };
          }
        } catch {
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}
async function getSoundCloudClientId(forceRefresh = false) {
  if (!forceRefresh && cachedScClientId && cachedScClientIdExpiresAt > Date.now()) {
    return cachedScClientId;
  }
  try {
    const page = await fetch("https://soundcloud.com/", {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
      },
      signal: AbortSignal.timeout(7e3)
    });
    if (!page.ok) return null;
    const html = await page.text();
    const scriptUrls = [
      ...html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"']+\.js/g)
    ].map((m) => m[0]);
    for (const scriptUrl of scriptUrls.slice(-5).reverse()) {
      const jsRes = await fetch(scriptUrl, { signal: AbortSignal.timeout(6e3) });
      if (!jsRes.ok) continue;
      const js = await jsRes.text();
      const match = js.match(/client_id:"([a-zA-Z0-9]{20,40})"/);
      if (match?.[1]) {
        cachedScClientId = match[1];
        cachedScClientIdExpiresAt = Date.now() + 6 * 60 * 60 * 1e3;
        return cachedScClientId;
      }
    }
    return null;
  } catch {
    return null;
  }
}
async function fetchBuffersInBatches(urls, concurrency = 6) {
  const results = new Array(urls.length);
  let cursor = 0;
  async function worker() {
    while (cursor < urls.length) {
      const idx = cursor++;
      const res = await fetch(urls[idx], { signal: AbortSignal.timeout(1e4) });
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
async function pickSoundCloudCandidateSec(title, artist, durationHintSec = 0) {
  const query = normalizeTrackQuery(title, artist);
  if (!query) return 0;
  try {
    const clientId = await getSoundCloudClientId();
    if (!clientId) return 0;
    const res = await fetch(
      `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&limit=25&client_id=${encodeURIComponent(clientId)}`,
      { signal: AbortSignal.timeout(7e3) }
    );
    if (!res.ok) return 0;
    const data = await res.json();
    const ranked = (data.collection || []).filter((t) => isFullLengthSoundCloudTrack(t, durationHintSec)).map((t) => {
      const durSec = Math.round((t.duration || 0) / 1e3);
      return { track: t, durSec, score: scoreCandidateMatch(t.title || "", t.user?.username || "", title, artist, durSec, durationHintSec) };
    }).filter((entry) => entry.score >= 55).sort((a, b) => b.score - a.score);
    return ranked[0]?.durSec || 0;
  } catch {
    return 0;
  }
}
async function trySoundCloudStream(title, artist, durationHintSec = 0) {
  const query = normalizeTrackQuery(title, artist);
  if (!query) return null;
  let clientId = await getSoundCloudClientId(false);
  if (!clientId) return null;
  const searchUrl = (cid) => `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&limit=25&client_id=${encodeURIComponent(cid)}`;
  try {
    let res = await fetch(searchUrl(clientId), {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
      },
      signal: AbortSignal.timeout(7e3)
    });
    if (res.status === 401 || res.status === 403) {
      clientId = await getSoundCloudClientId(true);
      if (!clientId) return null;
      res = await fetch(searchUrl(clientId), { signal: AbortSignal.timeout(7e3) });
    }
    if (!res.ok) return null;
    const data = await res.json();
    const cleanTargetTitle = normalizeTrackQuery(title, "");
    const cleanTargetArtist = artist.replace(/ - Topic$/i, "").split(",")[0].trim();
    const isTargetDjOrRemix = /dj|remix|kane|slowed|reverb|bass|mashup/i.test(`${cleanTargetTitle} ${cleanTargetArtist}`);
    const candidates = (data.collection || []).filter((t) => isFullLengthSoundCloudTrack(t, durationHintSec)).map((t) => {
      const durSec = Math.round((t.duration || 0) / 1e3);
      const s = scoreCandidateMatch(
        t.title || "",
        t.user?.username || "",
        cleanTargetTitle || title,
        cleanTargetArtist,
        durSec,
        durationHintSec
      );
      let lengthBonus = 0;
      if (durationHintSec > 0 && durSec > 0) {
        const delta = Math.abs(durSec - durationHintSec);
        if (delta <= 5) lengthBonus = 20;
        else if (delta <= DURATION_TOLERANCE_SEC) lengthBonus = 8;
        else lengthBonus = -25;
      }
      let adjustedScore = s + lengthBonus;
      const candIsDj = /dj|remix|kane|slowed|reverb|bass|mashup/i.test(`${t.title} ${t.user?.username}`);
      if (isTargetDjOrRemix && !candIsDj) {
        adjustedScore -= 25;
      } else if (isTargetDjOrRemix && candIsDj) {
        adjustedScore += 20;
      }
      if (durationHintSec > 0 && durSec > durationHintSec * 2.5 && durSec > 400) {
        adjustedScore -= 50;
      } else if (durationHintSec === 0 && durSec > 500 && !/mix|playlist|set/i.test(t.title)) {
        adjustedScore -= 30;
      }
      return { track: t, score: adjustedScore };
    }).filter((entry) => entry.score >= 25).sort((a, b) => b.score - a.score);
    for (const { track } of candidates.slice(0, 15)) {
      const transcodings = track.media?.transcodings || [];
      const authParam = track.track_authorization ? `&track_authorization=${encodeURIComponent(track.track_authorization)}` : "";
      const progressiveMp3 = transcodings.find(
        (tc) => tc.format?.protocol === "progressive" && tc.url
      );
      if (progressiveMp3) {
        try {
          const r = await fetch(
            `${progressiveMp3.url}?client_id=${encodeURIComponent(clientId)}${authParam}`,
            { signal: AbortSignal.timeout(6e3) }
          );
          if (r.ok) {
            const payload = await r.json();
            if (payload.url) {
              const headRes = await fetch(payload.url, {
                headers: { Range: "bytes=0-1048575" },
                signal: AbortSignal.timeout(8e3)
              });
              if (headRes.ok || headRes.status === 206) {
                const head = Buffer.from(await headRes.arrayBuffer());
                const measured = mp3DurationSec(head);
                const contentRange = headRes.headers.get("content-range") || "";
                const totalBytes = Number(contentRange.split("/")[1] || 0);
                let effective = measured;
                if (measured > 0 && head.length > 0 && totalBytes > head.length) {
                  effective = measured * (totalBytes / head.length);
                }
                if (isDurationAcceptable(effective, durationHintSec)) {
                  return {
                    url: payload.url,
                    mimeType: "audio/mpeg",
                    source: "soundcloud",
                    measuredSec: effective,
                    expiresAt: Date.now() + STREAM_TTL_MS
                  };
                }
              }
            }
          }
        } catch {
        }
      }
      const aacHls = transcodings.find(
        (tc) => tc.preset === "aac_160k" && tc.url && !isEncryptedSoundCloudTranscoding(tc)
      ) || transcodings.find(
        (tc) => tc.preset === "aac_96k" && tc.url && !isEncryptedSoundCloudTranscoding(tc)
      ) || transcodings.find(
        (tc) => tc.format?.protocol === "hls" && String(tc.format?.mime_type || "").includes("audio/mp4") && tc.url && !isEncryptedSoundCloudTranscoding(tc)
      );
      if (!aacHls) continue;
      try {
        const tcRes = await fetch(
          `${aacHls.url}?client_id=${encodeURIComponent(clientId)}${authParam}`,
          { signal: AbortSignal.timeout(6e3) }
        );
        if (!tcRes.ok) continue;
        const tcData = await tcRes.json();
        if (!tcData.url) continue;
        const m3u8Res = await fetch(tcData.url, { signal: AbortSignal.timeout(6e3) });
        if (!m3u8Res.ok) continue;
        const m3u8 = await m3u8Res.text();
        const lines = m3u8.split("\n").map((l) => l.trim()).filter(Boolean);
        const mapLine = lines.find((l) => l.startsWith("#EXT-X-MAP:"));
        const initUri = mapLine?.match(/URI="([^"]+)"/)?.[1];
        const segments = lines.filter((l) => !l.startsWith("#"));
        if (!initUri || segments.length === 0) continue;
        const playlistSec = hlsPlaylistDurationSec(m3u8);
        if (playlistSec > 0 && !isDurationAcceptable(playlistSec, durationHintSec)) {
          continue;
        }
        const segmentBuffers = await fetchBuffersInBatches([initUri, ...segments], 6);
        const combined = Buffer.concat(segmentBuffers);
        if (!mp4LooksPlayable(combined)) {
          continue;
        }
        const measuredSec = mp4DurationSec(combined);
        if (!isDurationAcceptable(measuredSec, durationHintSec)) {
          continue;
        }
        if (combined.length > 0) {
          return {
            url: `soundcloud://track/${track.id}`,
            mimeType: "audio/mp4",
            source: "soundcloud",
            buffer: combined,
            expiresAt: Date.now() + STREAM_TTL_MS
          };
        }
      } catch {
      }
    }
    return null;
  } catch {
    return null;
  }
}
async function tryDeezerStream(title, artist) {
  const query = normalizeTrackQuery(title, artist);
  if (!query) return null;
  try {
    const res = await fetch(
      `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=5`,
      { signal: AbortSignal.timeout(6e3) }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const cleanTargetTitle = normalizeTrackQuery(title, "");
    const cleanTargetArtist = artist.replace(/ - Topic$/i, "").split(",")[0].trim();
    const match = (data.data || []).find((item) => {
      if (!item?.preview) return false;
      const score = scoreCandidateMatch(
        item.title || "",
        item.artist?.name || "",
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
      mimeType: "audio/mpeg",
      source: "deezer",
      expiresAt: Date.now() + STREAM_TTL_MS
    };
  } catch {
    return null;
  }
}
async function resolveAudioStream(videoId, titleHint, artistHint, durationHintSec = 0) {
  const cached = streamCache.get(videoId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }
  const ytStream = await tryYouTubeInnerTubeStream(videoId);
  if (ytStream) {
    setStreamCache(videoId, ytStream);
    return ytStream;
  }
  let title = titleHint || "";
  let artist = artistHint || "";
  if (!title) {
    const meta = await resolveTrackMetaFromYouTube(videoId);
    if (meta) {
      title = meta.title;
      artist = artist || meta.artist;
    }
  }
  if (!title) {
    return null;
  }
  if (title) {
    const saavn = await tryJioSaavnStream(title, artist, durationHintSec);
    if (saavn) {
      setStreamCache(videoId, saavn);
      return saavn;
    }
    const sc = await trySoundCloudStream(title, artist, durationHintSec);
    if (sc) {
      setStreamCache(videoId, sc);
      return sc;
    }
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
function clearStreamCacheForId(videoId) {
  streamCache.delete(videoId);
}

// src/server/lyricsParser.ts
function parseTimeMs(timeStr) {
  if (!timeStr) return 0;
  if (!timeStr.includes(":")) {
    const num = Number.parseFloat(timeStr);
    return Number.isFinite(num) ? Math.floor(num * 1e3) : 0;
  }
  const parts = timeStr.split(":");
  let seconds = 0;
  if (parts.length === 3) {
    seconds = Number.parseFloat(parts[0]) * 3600 + Number.parseFloat(parts[1]) * 60 + Number.parseFloat(parts[2]);
  } else if (parts.length === 2) {
    seconds = Number.parseFloat(parts[0]) * 60 + Number.parseFloat(parts[1]);
  }
  return Number.isFinite(seconds) ? Math.floor(seconds * 1e3) : 0;
}
function stripTags(str) {
  return str.replace(/<[^>]+>/g, "").trim();
}
function parseTtml(xmlString) {
  try {
    const parsedLines = [];
    const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
    let pMatch;
    while ((pMatch = pRegex.exec(xmlString)) !== null) {
      const attrs = pMatch[1];
      const inner = pMatch[2];
      const beginMatch = attrs.match(/\bbegin=["']([^"']+)["']/i);
      const endMatch = attrs.match(/\bend=["']([^"']+)["']/i);
      const lineBegin = parseTimeMs(beginMatch?.[1]);
      const lineEnd = parseTimeMs(endMatch?.[1]);
      const words = [];
      const spanRegex = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;
      let spanMatch;
      while ((spanMatch = spanRegex.exec(inner)) !== null) {
        const sAttrs = spanMatch[1];
        const sBegin = sAttrs.match(/\bbegin=["']([^"']+)["']/i)?.[1];
        const sEnd = sAttrs.match(/\bend=["']([^"']+)["']/i)?.[1];
        words.push({
          text: stripTags(spanMatch[2]),
          begin: parseTimeMs(sBegin),
          end: parseTimeMs(sEnd)
        });
      }
      const rawText = stripTags(inner).replace(/\s+/g, " ").trim();
      if (words.length === 0) {
        const parts = rawText.split(" ").filter(Boolean);
        const totalChars = parts.join("").length || 1;
        let currentBegin = lineBegin;
        for (const part of parts) {
          const duration = (lineEnd - lineBegin) * part.length / totalChars;
          words.push({
            text: part,
            begin: Math.floor(currentBegin),
            end: Math.floor(currentBegin + duration)
          });
          currentBegin += duration;
        }
      }
      parsedLines.push({
        begin: lineBegin,
        end: lineEnd,
        words,
        rawText
      });
    }
    return parsedLines;
  } catch {
    return [];
  }
}
function parseLrc(lrcString) {
  const lines = lrcString.split("\n");
  const parsedLines = [];
  const timeRegex = /\[(\d{2}):(\d{2}\.\d{2,3})\]/;
  for (const line of lines) {
    const match = timeRegex.exec(line);
    if (match) {
      const minutes = Number.parseInt(match[1], 10);
      const seconds = Number.parseFloat(match[2]);
      const beginMs = Math.floor((minutes * 60 + seconds) * 1e3);
      const text = line.replace(/\[\d{2}:\d{2}\.\d{2,3}\]/g, "").trim();
      parsedLines.push({
        begin: beginMs,
        end: 0,
        words: [],
        rawText: text
      });
    }
  }
  for (let i = 0; i < parsedLines.length; i++) {
    const currentLine = parsedLines[i];
    const endMs = i < parsedLines.length - 1 ? parsedLines[i + 1].begin : currentLine.begin + 5e3;
    currentLine.end = endMs;
    const parts = currentLine.rawText.split(" ").filter(Boolean);
    if (parts.length === 0) {
      currentLine.words = [{ text: "", begin: currentLine.begin, end: currentLine.end }];
    } else {
      const timePerWord = Math.floor((currentLine.end - currentLine.begin) / parts.length);
      let currentWordBegin = currentLine.begin;
      for (const part of parts) {
        currentLine.words.push({
          text: part,
          begin: currentWordBegin,
          end: currentWordBegin + timePerWord
        });
        currentWordBegin += timePerWord;
      }
    }
  }
  return parsedLines;
}
async function fetchSyncedLyrics(songName, artistName, duration, forceRefresh = false) {
  const headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    Accept: "application/json, text/plain, */*"
  };
  const artistQueries = [artistName];
  if (artistName.includes(",")) {
    for (const part of artistName.split(",")) {
      const trimmed = part.trim();
      if (trimmed && !artistQueries.includes(trimmed)) {
        artistQueries.push(trimmed);
      }
    }
  }
  for (const artistQ of artistQueries) {
    if (!forceRefresh) {
      try {
        const u = new URL("https://lyrics-api.boidu.dev/getLyrics");
        u.searchParams.set("s", songName);
        u.searchParams.set("a", artistQ);
        if (duration) u.searchParams.set("d", duration);
        const res = await fetch(u.toString(), { headers, signal: AbortSignal.timeout(6e3) });
        if (res.ok) {
          const data = await res.json();
          if (data.ttml) {
            const parsed = parseTtml(data.ttml);
            if (parsed.length > 0) return parsed;
          }
        }
      } catch {
      }
      try {
        const u = new URL("https://lyrics-api.boidu.dev/kugou/getLyrics");
        u.searchParams.set("s", songName);
        u.searchParams.set("a", artistQ);
        if (duration) u.searchParams.set("d", duration);
        const res = await fetch(u.toString(), { headers, signal: AbortSignal.timeout(6e3) });
        if (res.ok) {
          const data = await res.json();
          if (data.ttml) {
            const parsed = parseTtml(data.ttml);
            if (parsed.length > 0) return parsed;
          }
        }
      } catch {
      }
    }
    try {
      const q = `${songName} ${artistQ}`.trim();
      const res = await fetch(
        `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`,
        { headers, signal: AbortSignal.timeout(6e3) }
      );
      if (res.ok) {
        const items = await res.json();
        if (Array.isArray(items)) {
          for (const item of items) {
            if (item.syncedLyrics) {
              const parsed = parseLrc(item.syncedLyrics);
              if (parsed.length > 0) return parsed;
            }
          }
        }
      }
    } catch {
    }
  }
  try {
    const res = await fetch(
      `https://lrclib.net/api/search?q=${encodeURIComponent(songName)}`,
      { headers, signal: AbortSignal.timeout(6e3) }
    );
    if (res.ok) {
      const items = await res.json();
      if (Array.isArray(items)) {
        for (const item of items) {
          if (item.syncedLyrics) {
            const parsed = parseLrc(item.syncedLyrics);
            if (parsed.length > 0) return parsed;
          }
        }
      }
    }
  } catch {
  }
  return null;
}

// src/server/statsStore.ts
import crypto from "node:crypto";
var SUPABASE_URL = process.env.SUPABASE_URL || "https://jiytrtynlucsbbjpbybr.supabase.co";
var SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImppeXRydHlubHVjc2JianBieWJyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODk0MDg4ODQsImV4cCI6MjEwNDk4NDg4NH0.BQQVZ8GghQqGIHPpUWx9n3VKc8Vqx0gQfDjYR2fEhDo";
var MAX_GLOBAL_USERS = Number.parseInt(
  process.env.MAX_GLOBAL_USERS || "100",
  10
);
var RANK_DEFINITIONS = [
  { name: "Echo", thresholdHours: 1, colors: ["#00F2FE", "#4FACFE"] },
  { name: "Pulse", thresholdHours: 5, colors: ["#00FF87", "#60EFFF"] },
  { name: "Bronze", thresholdHours: 10, colors: ["#CA7345", "#EAA17C"] },
  { name: "Silver", thresholdHours: 20, colors: ["#BDC3C7", "#E5E9F0"] },
  { name: "Gold", thresholdHours: 35, colors: ["#FFD700", "#FFA500"] },
  { name: "Platinum", thresholdHours: 50, colors: ["#E5E9F0", "#B0C4DE"] },
  { name: "Diamond", thresholdHours: 75, colors: ["#00F2FE", "#9B51E0"] },
  { name: "Elite", thresholdHours: 100, colors: ["#8E2DE2", "#4A00E0"] },
  { name: "Master", thresholdHours: 150, colors: ["#FF007F", "#FF5E62"] },
  { name: "Legend", thresholdHours: 250, colors: ["#F12711", "#F5AF19"] },
  { name: "Mythic", thresholdHours: 400, colors: ["#0575E6", "#00F260"] },
  { name: "Immortal", thresholdHours: 600, colors: ["#1F1C2C", "#928DAB"] },
  { name: "Cosmic", thresholdHours: 1e3, colors: ["#1A1A2E", "#E94560"] },
  { name: "Nova", thresholdHours: 1500, colors: ["#FF416C", "#FF4B2B"] },
  { name: "Celestial", thresholdHours: 2500, colors: ["#7F00FF", "#E100FF"] },
  { name: "Godlike", thresholdHours: 4e3, colors: ["#FF007F", "#FFD700", "#00F2FE"] },
  { name: "Universal", thresholdHours: 6e3, colors: ["#00C6FF", "#0072FF"] },
  { name: "Eternal", thresholdHours: 1e4, colors: ["#8A2387", "#E94057", "#F27121"] }
];
var DICEBEAR_STYLES = /* @__PURE__ */ new Set([
  "adventurer",
  "avataaars",
  "big-ears",
  "bottts",
  "fun-emoji",
  "lorelei",
  "micah",
  "miniavs",
  "open-peeps",
  "personas",
  "pixel-art",
  "shapes"
]);
function getRankFromHours(hours) {
  let active = null;
  for (const r of RANK_DEFINITIONS) {
    if (hours >= r.thresholdHours) active = r;
  }
  return active;
}
function getNextRank(current) {
  if (!current) return RANK_DEFINITIONS[0];
  const idx = RANK_DEFINITIONS.findIndex((r) => r.name === current.name);
  if (idx >= 0 && idx < RANK_DEFINITIONS.length - 1) {
    return RANK_DEFINITIONS[idx + 1];
  }
  return null;
}
function formatHoursString(ms) {
  const hours = ms / 36e5;
  if (hours >= 10) return `${Math.floor(hours)}h`;
  if (hours >= 1) return `${hours.toFixed(1)}h`;
  const mins = ms / 6e4;
  return mins >= 1 ? `${Math.floor(mins)}m` : "0m";
}
function getBadgeHtml(rank, sizePx = 22) {
  if (!rank) return "";
  const gradient = rank.colors.join(", ");
  const bgStyle = rank.colors.length > 2 ? `linear-gradient(135deg, ${gradient})` : `linear-gradient(135deg, ${rank.colors[0]}, ${rank.colors[1]})`;
  return `<span class="rank-badge" style="width:${sizePx}px; height:${sizePx}px; background:${bgStyle}; display:inline-block; border-radius:50%; border:2px solid rgba(0,0,0,0.4); box-shadow:0 0 8px ${rank.colors[0]}88;" title="${rank.name}"></span>`;
}
async function readStatsBoard() {
  try {
    const url = `${SUPABASE_URL}/rest/v1/user_stats?select=*&order=total_listen_ms.desc&limit=${MAX_GLOBAL_USERS}`;
    const res = await fetch(url, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        "Cache-Control": "no-cache"
      },
      signal: AbortSignal.timeout(8e3)
    });
    if (!res.ok) return { users: [], updatedAt: 0 };
    const rows = await res.json();
    const normalized = [];
    for (const u of rows) {
      const uid = u.id || "";
      if (!uid || uid === "00000000-0000-0000-0000-000000000000") continue;
      let profileUrl = u.profile_url || null;
      if (profileUrl && (!profileUrl.trim() || profileUrl.toLowerCase() === "null")) {
        profileUrl = null;
      }
      normalized.push({
        id: uid,
        name: u.name || "BeatRiot Listener",
        email: u.email || "",
        profileUrl,
        totalListenMs: Number.parseInt(String(u.total_listen_ms || 0), 10) || 0,
        weeklyListenMs: Number.parseInt(String(u.weekly_listen_ms || 0), 10) || 0,
        lastUpdatedAt: Number.parseInt(String(u.last_updated_at || 0), 10) || 0,
        rank: 0
      });
    }
    normalized.sort((a, b) => b.totalListenMs - a.totalListenMs);
    normalized.forEach((u, i) => {
      u.rank = i + 1;
    });
    return { users: normalized, updatedAt: Date.now() };
  } catch {
    return { users: [], updatedAt: 0 };
  }
}
async function writeUserStat(userId, name, profileUrl = null, email = null, totalMs = 0, weeklyMs = 0) {
  try {
    const payload = {
      id: userId,
      name,
      profile_url: profileUrl,
      total_listen_ms: totalMs,
      weekly_listen_ms: weeklyMs,
      last_updated_at: Date.now()
    };
    if (email) payload.email = email;
    const res = await fetch(`${SUPABASE_URL}/rest/v1/user_stats?on_conflict=id`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates"
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8e3)
    });
    return res.ok;
  } catch {
    return false;
  }
}
function generateUuid() {
  return crypto.randomUUID();
}
function renderProfileHtml(params) {
  const { userId, email, clientName, clientAvatar, isGuest, users } = params;
  if (isGuest || !userId) {
    return `
      <div class="stats-profile-page">
        <div class="leaderboard-guest-card" style="text-align: center; padding: 50px 24px; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 18px; margin: 30px auto; max-width: 520px; box-shadow: 0 12px 30px rgba(0,0,0,0.3);">
          <div style="width: 76px; height: 76px; border-radius: 50%; background: linear-gradient(135deg, rgba(30,215,96,0.2), rgba(0,242,254,0.2)); display: flex; align-items: center; justify-content: center; margin: 0 auto 20px; border: 1.5px solid rgba(30,215,96,0.4);">
            <i class="fas fa-lock" style="font-size: 32px; color: #1ed760;"></i>
          </div>
          <h3 style="font-size: 22px; font-weight: 700; margin-bottom: 12px; color: var(--text-primary, #ffffff);">Wajib Masuk Akun</h3>
          <p style="color: var(--text-secondary, #b3b3b3); font-size: 14px; line-height: 1.6; margin-bottom: 28px;">
            Statistik jam dengar, tier lencana musik, dan pencapaian tersimpan di akun Anda. Silakan hubungkan akun dengan scan QR dari aplikasi HP atau masuk akun Anda.
          </p>
          <div style="display: flex; gap: 14px; justify-content: center; flex-wrap: wrap;">
            <button class="stats-btn-primary" onclick="window.triggerLoginModal()" style="display: inline-flex; align-items: center; gap: 8px; padding: 12px 26px; border-radius: 25px; font-weight: 600; cursor: pointer;">
              <i class="fas fa-qrcode"></i> Scan QR dari HP / Masuk
            </button>
          </div>
        </div>
      </div>
    `;
  }
  const userObj = users.find(
    (u) => u.id === userId || email && u.email && u.email.toLowerCase() === email.toLowerCase()
  );
  const name = userObj ? userObj.name : clientName;
  let profileUrl = userObj?.profileUrl || clientAvatar || "";
  if (profileUrl.toLowerCase() === "null") profileUrl = "";
  const totalMs = userObj ? userObj.totalListenMs : 0;
  const weeklyMs = userObj ? userObj.weeklyListenMs : 0;
  const hours = totalMs / 36e5;
  const currentRank = getRankFromHours(hours);
  const nextRank = getNextRank(currentRank);
  let progress = 100;
  if (currentRank && nextRank) {
    progress = (hours - currentRank.thresholdHours) / (nextRank.thresholdHours - currentRank.thresholdHours) * 100;
  } else if (!currentRank && nextRank) {
    progress = hours / nextRank.thresholdHours * 100;
  }
  const badgesHtml = RANK_DEFINITIONS.map((r) => {
    const unlocked = hours >= r.thresholdHours;
    const statusClass = unlocked ? "unlocked" : "locked";
    const badgeIcon = getBadgeHtml(r, 48);
    const lockIcon = !unlocked ? '<div class="badge-lock"><i class="fas fa-lock"></i></div>' : "";
    return `
      <div class="badge-card ${statusClass}">
        <div class="badge-badge-wrapper">
          ${badgeIcon}
          ${lockIcon}
        </div>
        <div class="badge-name">${r.name}</div>
        <div class="badge-hours">${r.thresholdHours}h</div>
      </div>
    `;
  }).join("");
  const progressBarHtml = nextRank ? `<div class="rank-progress-card">
        <div class="rank-progress-header">
          <span>Progress to ${nextRank.name}</span>
          <span>${progress.toFixed(0)}%</span>
        </div>
        <div class="rank-progress-bar">
          <div class="rank-progress-fill" style="width: ${Math.min(progress, 100).toFixed(1)}%; background: ${currentRank ? `linear-gradient(90deg, ${currentRank.colors.join(", ")})` : "var(--accent)"};"></div>
        </div>
        <div class="rank-progress-footer">
          <span>${formatHoursString(totalMs)} listened</span>
          <span>${nextRank.thresholdHours}h needed</span>
        </div>
      </div>` : `<div class="rank-progress-card">
        <div class="rank-progress-header" style="justify-content: center;">
          <span style="color: #FFD700; font-weight: bold; letter-spacing: 1px;">MAXIMUM RANK ACHIEVED!</span>
        </div>
      </div>`;
  const hasImg = Boolean(profileUrl && profileUrl.trim() && profileUrl.toLowerCase() !== "null");
  const firstLetter = name ? name[0].toUpperCase() : "A";
  return `
    <div class="stats-profile-page">
      <div class="profile-header-card">
        <div class="profile-avatar-section">
          <img class="profile-avatar-large" src="${profileUrl}" alt="avatar" id="profileAvatarImg" style="display:${hasImg ? "block" : "none"};" onerror="this.style.display='none'; document.getElementById('profileAvatarPlaceholder').style.display='flex';">
          <div class="profile-avatar-large-css" id="profileAvatarPlaceholder" style="display:${hasImg ? "none" : "flex"};">${firstLetter}</div>
          <button class="avatar-edit-btn" onclick="window.showAvatarPicker()"><i class="fas fa-camera"></i></button>
        </div>
        <div class="profile-info">
          <div class="profile-name-row">
            <h2 id="profileDisplayName">${name}</h2>
            <button class="edit-name-btn" onclick="window.editProfileName()"><i class="fas fa-pen"></i></button>
          </div>
          <div class="profile-rank-row">
            ${currentRank ? getBadgeHtml(currentRank, 24) : ""}
            <span class="profile-rank-name">${currentRank ? currentRank.name : "No tier reached"}</span>
          </div>
        </div>
      </div>
      <div class="stats-cards-row">
        <div class="stat-card">
          <div class="stat-value">${formatHoursString(totalMs)}</div>
          <div class="stat-label">Total Listen Time</div>
        </div>
        <div class="stat-card">
          <div class="stat-value">${currentRank ? currentRank.name : "--"}</div>
          <div class="stat-label">Current Tier</div>
        </div>
        <div class="stat-card">
          <div class="stat-value">${formatHoursString(weeklyMs)}</div>
          <div class="stat-label">This Week</div>
        </div>
      </div>
      ${progressBarHtml}
      <div class="badges-section">
        <h3>Achievement Tiers</h3>
        <div class="badges-grid">${badgesHtml}</div>
      </div>
    </div>
  `;
}
function renderLeaderboardHtml(params) {
  const { userId, email, isGuest, users } = params;
  if (isGuest || !userId) {
    return `
      <div class="stats-leaderboard-page">
        <div class="leaderboard-header">
          <h2><i class="fas fa-trophy" style="color:#FFD700; margin-right:12px;"></i>Global Stats Leaderboard</h2>
        </div>
        <div class="leaderboard-guest-card" style="text-align: center; padding: 50px 24px; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 18px; margin: 30px auto; max-width: 520px;">
          <h3 style="font-size: 22px; font-weight: 700; margin-bottom: 12px; color: var(--text-primary, #ffffff);">Wajib Masuk Akun</h3>
          <p style="color: var(--text-secondary, #b3b3b3); font-size: 14px; line-height: 1.6; margin-bottom: 28px;">
            Papan peringkat global menampilkan total waktu dengar dan tier semua pengguna BeatRiot. Silakan masuk terlebih dahulu.
          </p>
          <button class="stats-btn-primary" onclick="window.triggerLoginModal()" style="display: inline-flex; align-items: center; gap: 8px; padding: 12px 26px; border-radius: 25px; font-weight: 600; cursor: pointer;">
            <i class="fas fa-qrcode"></i> Scan QR dari HP / Masuk
          </button>
        </div>
      </div>
    `;
  }
  const topUser = users[0] || null;
  const myUser = users.find(
    (u) => u.id === userId || email && u.email && u.email.toLowerCase() === email.toLowerCase()
  );
  const rowsHtml = users.map((u) => {
    const isMe = u.id === userId;
    const rank = getRankFromHours(u.totalListenMs / 36e5);
    const badgeImg = rank ? getBadgeHtml(rank, 20) : "";
    const firstLetter = u.name ? u.name[0].toUpperCase() : "A";
    const avatarHtml = u.profileUrl ? `<div class="lb-avatar-container"><img class="lb-avatar" src="${u.profileUrl}" alt="" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';"><div class="lb-avatar-css" style="display:none;">${firstLetter}</div></div>` : `<div class="lb-avatar-container"><div class="lb-avatar-css" style="display: flex;">${firstLetter}</div></div>`;
    return `
        <div class="${isMe ? "lb-row me" : "lb-row"}">
          <div class="lb-rank">#${u.rank}</div>
          ${avatarHtml}
          <div class="lb-name-col">
            <span class="lb-name">${u.name}${isMe ? " (You)" : ""}</span>
            ${badgeImg}
          </div>
          <div class="lb-hours">${formatHoursString(u.totalListenMs)}</div>
        </div>
      `;
  }).join("");
  return `
    <div class="stats-leaderboard-page">
      <div class="leaderboard-header">
        <h2><i class="fas fa-trophy" style="color:#FFD700; margin-right:12px;"></i>Global Stats Leaderboard</h2>
        <button class="stats-btn-secondary" onclick="window.renderGlobalStats()"><i class="fas fa-sync-alt"></i> Refresh</button>
      </div>
      <div class="leaderboard-summary">
        <div class="stat-card">
          <div class="stat-value">${topUser ? topUser.name : "--"}</div>
          <div class="stat-label">Top Listener</div>
        </div>
        <div class="stat-card">
          <div class="stat-value">#${myUser ? myUser.rank : "--"}</div>
          <div class="stat-label">Your Rank</div>
        </div>
        <div class="stat-card">
          <div class="stat-value">${users.length}</div>
          <div class="stat-label">Total Users</div>
        </div>
      </div>
      <div class="leaderboard-list">
        ${rowsHtml || '<p class="no-data">No listener stats available. Start listening!</p>'}
      </div>
    </div>
  `;
}

// server.ts
dotenv.config();
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
var PROJECT_ROOT = path.resolve(__dirname);
var CANDIDATE_ROOTS = [
  PROJECT_ROOT,
  process.cwd(),
  path.join(process.cwd(), ".."),
  "/var/task",
  "/var/task/user",
  path.join("/var/task", "user", "bitriotv3")
];
function findExistingDir(name) {
  for (const root of CANDIDATE_ROOTS) {
    const candidate = path.join(root, name);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        return candidate;
      }
    } catch {
    }
  }
  return null;
}
var STATIC_DIR = findExistingDir("static");
var TEMPLATES_DIR = findExistingDir("templates");
var PUBLIC_ASSETS_DIR = findExistingDir(path.join("public", "assets"));
var templateMemoryCache = /* @__PURE__ */ new Map();
var app = express();
var PORT = Number.parseInt(process.env.PORT || "3000", 10);
app.set("trust proxy", true);
app.disable("x-powered-by");
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
if (STATIC_DIR) {
  app.use("/static", express.static(STATIC_DIR, { maxAge: "1h", fallthrough: true }));
}
if (PUBLIC_ASSETS_DIR) {
  app.use("/assets", express.static(PUBLIC_ASSETS_DIR, { maxAge: "1d", fallthrough: true }));
}
app.use("/uploads", express.static(path.join(PROJECT_ROOT, "uploads")));
var memoryCacheIndex = [];
var externalAuthSession = null;
function renderHtmlTemplate(templateName) {
  let html = templateMemoryCache.get(templateName);
  if (html === void 0) {
    const candidates = [];
    if (TEMPLATES_DIR) candidates.push(path.join(TEMPLATES_DIR, templateName));
    candidates.push(path.join(PROJECT_ROOT, "templates", templateName));
    candidates.push(path.join(process.cwd(), "templates", templateName));
    for (const filePath of candidates) {
      try {
        if (fs.existsSync(filePath)) {
          html = fs.readFileSync(filePath, "utf-8");
          break;
        }
      } catch {
      }
    }
    if (html === void 0) {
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
    "/static/$1"
  );
  html = html.replace(/\{\{[^}]*\}\}/g, "");
  html = html.replace(/\{%[^%]*%\}/g, "");
  return html;
}
app.get("/", (_req, res) => {
  res.type("html").send(renderHtmlTemplate("index.html"));
});
app.get(["/landing", "/download", "/releases", "/mobile"], (_req, res) => {
  res.type("html").send(renderHtmlTemplate("landing.html"));
});
app.get(["/favicon.ico", "/favicon.png"], (_req, res) => {
  const iconCandidates = [
    PUBLIC_ASSETS_DIR ? path.join(PUBLIC_ASSETS_DIR, "aistudio", "WhatsApp_Image_2026-11-28_at_23.58.01_a0cca9a0.jpeg") : null,
    PUBLIC_ASSETS_DIR ? path.join(PUBLIC_ASSETS_DIR, "aistudio") : null,
    STATIC_DIR ? path.join(STATIC_DIR, "icon.png") : null,
    path.join(PROJECT_ROOT, "static", "icon.png")
  ].filter(Boolean);
  for (const candidate of iconCandidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return res.sendFile(candidate);
      }
    } catch {
    }
  }
  return res.status(204).end();
});
app.get("/robots.txt", (_req, res) => {
  res.type("text/plain").send("User-agent: *\nAllow: /\nSitemap: https://airbeats.xyz/sitemap.xml\n");
});
app.get("/sitemap.xml", (_req, res) => {
  res.type("application/xml").send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://airbeats.xyz/</loc>
    <lastmod>2026-06-30</lastmod>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
</urlset>`);
});
app.get("/api/search/songs", async (req, res) => {
  const query = String(req.query.query || "").trim();
  if (!query) return res.json({ success: false, data: [] });
  try {
    const results = await searchSongs(query);
    return res.json({ success: true, data: { results } });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Search failed" });
  }
});
app.get("/api/search/suggestions", async (req, res) => {
  const query = String(req.query.query || "").trim();
  if (!query) return res.json({ success: false, data: [] });
  try {
    const results = await searchSuggestions(query);
    return res.json({ success: true, data: results });
  } catch (err) {
    return res.json({ success: false, error: err?.message || "Suggestions failed" });
  }
});
app.get("/api/search/artists", async (req, res) => {
  const query = String(req.query.query || "").trim();
  if (!query) return res.json({ success: false, data: { results: [] } });
  try {
    const results = await searchArtists(query);
    return res.json({ success: true, data: { results } });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Artist search failed" });
  }
});
app.get("/api/search/albums", async (req, res) => {
  const query = String(req.query.query || "").trim();
  if (!query) return res.json({ success: false, data: { results: [] } });
  try {
    const results = await searchAlbums(query);
    return res.json({ success: true, data: { results } });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Album search failed" });
  }
});
app.get("/api/search/playlists", async (req, res) => {
  const query = String(req.query.query || "").trim();
  if (!query) return res.json({ success: false, data: { results: [] } });
  try {
    const results = await searchPlaylists(query);
    return res.json({ success: true, data: { results } });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Playlist search failed" });
  }
});
app.get("/api/songs/related", async (req, res) => {
  const id = String(req.query.id || "").trim();
  if (!id) return res.json({ success: false, data: [] });
  try {
    const data = await getRelatedSongs(id);
    return res.json({ success: true, data });
  } catch (err) {
    return res.json({ success: false, error: err?.message || "Related songs failed", data: [] });
  }
});
app.get("/api/songs", async (req, res) => {
  const idsParam = String(req.query.ids || "").trim();
  if (!idsParam) return res.json({ success: false, data: [] });
  try {
    const data = await getSongsByIds(idsParam.split(","));
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Song lookup failed" });
  }
});
app.get("/api/home", async (_req, res) => {
  try {
    const data = await getHome();
    return res.json({ success: true, data });
  } catch (err) {
    return res.json({ success: false, error: err?.message || "Home fetch failed" });
  }
});
app.get("/api/artists", async (req, res) => {
  const id = String(req.query.id || "").trim();
  if (!id) return res.json({ success: false });
  try {
    const data = await getArtist(id);
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Artist fetch failed" });
  }
});
app.get("/api/artists/:artistId/songs", async (req, res) => {
  try {
    const data = await getArtist(req.params.artistId);
    return res.json({ success: true, data: { songs: data.topSongs || [] } });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Artist songs failed" });
  }
});
app.get("/api/albums", async (req, res) => {
  const id = String(req.query.id || "").trim();
  if (!id) return res.json({ success: false });
  try {
    const data = await getAlbum(id);
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Album fetch failed" });
  }
});
app.get("/api/playlists", async (req, res) => {
  const id = String(req.query.id || "").trim();
  if (!id) return res.json({ success: false });
  try {
    const data = await getPlaylist(id);
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Playlist fetch failed" });
  }
});
app.get("/api/new_releases", async (_req, res) => {
  try {
    const data = await getNewReleases();
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "New releases failed" });
  }
});
app.get(["/api/play_stream", "/api/stream"], async (req, res) => {
  const songId = String(req.query.id || "").trim();
  const titleHint = String(req.query.title || "").trim();
  const artistHint = String(req.query.artist || "").trim();
  const durationHint = Number(req.query.duration || 0) || 0;
  if (!songId) {
    return res.status(400).json({ success: false, error: "Missing song id" });
  }
  try {
    let resolved = await resolveAudioStream(songId, titleHint, artistHint, durationHint);
    if (!resolved) {
      return res.status(404).json({ success: false, error: "No playable stream found" });
    }
    if (resolved.buffer) {
      const totalLen = resolved.buffer.length;
      res.setHeader("Content-Type", resolved.mimeType || "audio/mp4");
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Cache-Control", "public, max-age=300");
      res.setHeader("X-Stream-Source", resolved.source);
      res.setHeader("X-Stream-Duration", String(Math.round(mp4DurationSec(resolved.buffer))));
      res.setHeader("X-Stream-Build", "duration-gate-v2");
      const rangeHeader = String(req.headers.range || "");
      const rangeMatch = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
      if (rangeMatch) {
        const start = rangeMatch[1] ? Number.parseInt(rangeMatch[1], 10) : 0;
        const end = rangeMatch[2] ? Math.min(Number.parseInt(rangeMatch[2], 10), totalLen - 1) : totalLen - 1;
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalLen) {
          res.setHeader("Content-Range", `bytes */${totalLen}`);
          return res.status(416).end();
        }
        const slice = resolved.buffer.subarray(start, end + 1);
        res.status(206);
        res.setHeader("Content-Range", `bytes ${start}-${end}/${totalLen}`);
        res.setHeader("Content-Length", String(slice.length));
        return res.end(slice);
      }
      res.status(200);
      res.setHeader("Content-Length", String(totalLen));
      return res.end(resolved.buffer);
    }
    const reqHeaders = {};
    if (req.headers.range) {
      reqHeaders.Range = String(req.headers.range);
    }
    if (resolved.userAgent) {
      reqHeaders["User-Agent"] = resolved.userAgent;
    }
    let upstream = await fetch(resolved.url, {
      headers: reqHeaders,
      signal: AbortSignal.timeout(15e3)
    });
    if ((upstream.status === 403 || upstream.status === 410) && !upstream.ok) {
      clearStreamCacheForId(songId);
      resolved = await resolveAudioStream(songId, titleHint, artistHint, durationHint);
      if (!resolved) {
        return res.status(502).json({ success: false, error: "Upstream stream unavailable" });
      }
      const retryHeaders = {};
      if (req.headers.range) retryHeaders.Range = String(req.headers.range);
      if (resolved.userAgent) retryHeaders["User-Agent"] = resolved.userAgent;
      upstream = await fetch(resolved.url, {
        headers: retryHeaders,
        signal: AbortSignal.timeout(15e3)
      });
    }
    if (!upstream.ok && upstream.status !== 206) {
      return res.status(502).json({ success: false, error: `Upstream returned ${upstream.status}` });
    }
    if (resolved.measuredSec) {
      res.setHeader("X-Stream-Duration", String(Math.round(resolved.measuredSec)));
    }
    res.setHeader("X-Stream-Build", "duration-gate-v2");
    const contentType = upstream.headers.get("content-type") || resolved.mimeType || "audio/mp4";
    const contentLength = upstream.headers.get("content-length");
    const contentRange = upstream.headers.get("content-range");
    const acceptRanges = upstream.headers.get("accept-ranges") || "bytes";
    res.status(upstream.status);
    res.setHeader("Content-Type", contentType);
    res.setHeader("Accept-Ranges", acceptRanges);
    res.setHeader("Cache-Control", "public, max-age=300");
    res.setHeader("X-Stream-Source", resolved.source);
    if (contentLength) res.setHeader("Content-Length", contentLength);
    if (contentRange) res.setHeader("Content-Range", contentRange);
    if (!upstream.body) {
      return res.end();
    }
    const nodeStream = Readable.fromWeb(upstream.body);
    req.on("close", () => {
      nodeStream.destroy();
    });
    nodeStream.on("error", () => {
      if (!res.headersSent) res.status(502).end();
      else res.end();
    });
    nodeStream.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      return res.status(502).json({ success: false, error: err?.message || "Stream error" });
    }
    res.end();
  }
});
app.post("/api/cache/add", (req, res) => {
  const { id, metadata, lyrics } = req.body || {};
  if (!id || !metadata) return res.json({ success: false, error: "Invalid data" });
  if (!memoryCacheIndex.some((item) => item.id === id)) {
    memoryCacheIndex.push({ id, metadata, lyrics: lyrics || null, cachedAt: Date.now() });
  }
  return res.json({ success: true });
});
app.get("/api/cache/list", (_req, res) => {
  const songs = memoryCacheIndex.map((item) => {
    const title = item.metadata?.title || item.metadata?.name || "";
    const artist = item.metadata?.subtitle || item.metadata?.primary_artists || "";
    const streamUrl = buildPlayStreamUrl(item.id, title, artist);
    return {
      ...item.metadata,
      id: item.id,
      downloadUrl: [
        { quality: "128kbps", url: streamUrl },
        { quality: "320kbps", url: streamUrl }
      ]
    };
  });
  return res.json({ success: true, data: songs });
});
app.get("/api/cache/stream", (req, res) => {
  const songId = String(req.query.id || "").trim();
  if (!songId) return res.status(400).send("No id");
  const cached = memoryCacheIndex.find((item) => item.id === songId);
  const title = cached?.metadata?.title || cached?.metadata?.name || "";
  const artist = cached?.metadata?.subtitle || cached?.metadata?.primary_artists || "";
  return res.redirect(buildPlayStreamUrl(songId, title, artist));
});
app.post("/api/shuffle", (req, res) => {
  const tracks = Array.isArray(req.body?.tracks) ? [...req.body.tracks] : [];
  for (let i = tracks.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [tracks[i], tracks[j]] = [tracks[j], tracks[i]];
  }
  return res.json({ success: true, shuffled: tracks });
});
app.get("/api/lyrics", async (req, res) => {
  const songId = String(req.query.song_id || "").trim();
  if (songId) {
    const cached = memoryCacheIndex.find((s) => s.id === songId);
    if (cached?.lyrics) return res.json(cached.lyrics);
  }
  const songName = String(req.query.s || "").trim();
  const artistName = String(req.query.a || "").trim();
  const duration = String(req.query.d || "").trim();
  const forceRefresh = req.query.force === "1";
  const parsed = await fetchSyncedLyrics(songName, artistName, duration || void 0, forceRefresh);
  if (parsed && parsed.length > 0) {
    return res.json(parsed);
  }
  return res.status(404).json({ error: "No synchronized lyrics found." });
});
app.post("/api/stats/onboard", async (req, res) => {
  const name = String(req.body?.name || "").trim();
  let style = String(req.body?.style || "shapes");
  const seed = String(req.body?.seed || "").trim() || generateUuid().slice(0, 8);
  if (!name) return res.status(400).json({ error: "Name is required" });
  if (!DICEBEAR_STYLES.has(style)) style = "shapes";
  const userId = generateUuid();
  const avatarUrl = `https://api.dicebear.com/7.x/${style}/png?seed=${seed}&size=200`;
  await writeUserStat(userId, name, avatarUrl, null, 0, 0);
  return res.json({ success: true, userId, name, profileUrl: avatarUrl });
});
app.post("/api/stats/listen", async (req, res) => {
  try {
    const userId = String(req.body?.userId || "").trim();
    if (!userId) return res.status(400).json({ error: "Missing userId" });
    const name = String(req.body?.name || "BeatRiot User");
    const profileUrl = req.body?.profileUrl || null;
    const email = req.body?.email || null;
    const deltaMs = Math.max(Number(req.body?.deltaMs || 0), 0);
    const clientTotalMs = req.body?.totalListenMs !== void 0 ? Number(req.body.totalListenMs) : Number(req.body?.listenTime ?? -1);
    const board = await readStatsBoard();
    const userObj = board.users.find(
      (u) => u.id === userId || email && u.email && u.email.toLowerCase() === String(email).toLowerCase()
    );
    const oldTotal = userObj ? userObj.totalListenMs : 0;
    const oldWeekly = userObj ? userObj.weeklyListenMs : 0;
    const trueTotal = clientTotalMs >= 0 ? Math.max(oldTotal, clientTotalMs) : oldTotal;
    const newTotal = trueTotal + deltaMs;
    const newWeekly = oldWeekly + deltaMs;
    const oldRank = getRankFromHours(oldTotal / 36e5);
    const newRank = getRankFromHours(newTotal / 36e5);
    const rankUp = Boolean(newRank && (!oldRank || newRank.name !== oldRank.name));
    await writeUserStat(
      userId,
      name || userObj?.name || "BeatRiot User",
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
      newRank: rankUp ? newRank : null
    });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Listen error" });
  }
});
app.post("/api/stats/update_profile", async (req, res) => {
  const userId = String(req.body?.userId || "").trim();
  const name = String(req.body?.name || "").trim();
  const profileUrl = String(req.body?.profileUrl || "").trim();
  if (!userId || !name) return res.status(400).json({ error: "Missing params" });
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
app.get("/api/stats/profile_html", async (req, res) => {
  const userId = String(req.query.userId || "");
  const email = String(req.query.email || "");
  const clientName = String(req.query.name || "BeatRiot User");
  const clientAvatar = String(req.query.avatar || "");
  const isGuest = String(req.query.isGuest || "false").toLowerCase() === "true";
  const board = !isGuest && userId ? await readStatsBoard() : { users: [] };
  return res.type("html").send(
    renderProfileHtml({
      userId,
      email,
      clientName,
      clientAvatar,
      isGuest,
      users: board.users
    })
  );
});
app.get("/api/stats/leaderboard_html", async (req, res) => {
  const userId = String(req.query.userId || "");
  const email = String(req.query.email || "");
  const isGuest = String(req.query.isGuest || "false").toLowerCase() === "true";
  const board = !isGuest && userId ? await readStatsBoard() : { users: [] };
  return res.type("html").send(
    renderLeaderboardHtml({
      userId,
      email,
      isGuest,
      users: board.users
    })
  );
});
app.post(
  "/api/stats/restore_backup",
  express.raw({ type: "*/*", limit: "25mb" }),
  async (req, res) => {
    try {
      if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
        const pre = req.body;
        const preId = String(pre.userId || pre.user_id || pre.uuid || "").trim() || generateUuid();
        await writeUserStat(
          preId,
          String(pre.name || pre.username || "BeatRiot User").slice(0, 60),
          pre.profileUrl || pre.avatar || null,
          pre.email || null,
          Number.parseInt(String(pre.totalListenMs ?? pre.total_listen_ms ?? 0), 10) || 0,
          Number.parseInt(String(pre.weeklyListenMs ?? pre.weekly_listen_ms ?? 0), 10) || 0
        );
        const preHistory = Array.isArray(pre.history) ? pre.history : Array.isArray(pre.recentlyPlayed) ? pre.recentlyPlayed : [];
        return res.json({ success: true, userId: preId, history: preHistory });
      }
      const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf-8") : String(req.body || "");
      let payloadText = raw;
      const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(
        String(req.headers["content-type"] || "")
      );
      if (boundaryMatch) {
        const boundary = "--" + (boundaryMatch[1] || boundaryMatch[2] || "").trim();
        const parts = raw.split(boundary);
        for (const part of parts) {
          const splitIdx = part.indexOf("\r\n\r\n");
          if (splitIdx === -1) continue;
          const candidate = part.slice(splitIdx + 4).replace(/\r\n$/, "").trim();
          if (candidate.startsWith("{") || candidate.startsWith("[")) {
            payloadText = candidate;
            break;
          }
        }
      }
      let parsed;
      try {
        parsed = JSON.parse(payloadText);
      } catch {
        return res.status(400).json({ success: false, error: "Backup file is not valid JSON" });
      }
      const userId = String(parsed.userId || parsed.user_id || parsed.uuid || "").trim() || generateUuid();
      const name = String(parsed.name || parsed.username || "BeatRiot User").slice(0, 60);
      const profileUrl = parsed.profileUrl || parsed.avatar || null;
      const email = parsed.email || null;
      const totalListenMs = Number.parseInt(String(parsed.totalListenMs ?? parsed.total_listen_ms ?? 0), 10) || 0;
      const weeklyListenMs = Number.parseInt(String(parsed.weeklyListenMs ?? parsed.weekly_listen_ms ?? 0), 10) || 0;
      await writeUserStat(userId, name, profileUrl, email, totalListenMs, weeklyListenMs);
      const history = Array.isArray(parsed.history) ? parsed.history : Array.isArray(parsed.recentlyPlayed) ? parsed.recentlyPlayed : [];
      return res.json({
        success: true,
        userId,
        name,
        profileUrl,
        totalListenMs,
        history
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err?.message || "Restore failed" });
    }
  }
);
app.get("/api/auth/qr/status", async (req, res) => {
  const token = String(req.query.token || "").trim();
  if (!token) return res.status(400).json({ error: "Missing token" });
  try {
    const r = await fetch(
      `${SUPABASE_URL}/storage/v1/object/public/backups/qr_sessions/${encodeURIComponent(token)}.json?_t=${Date.now()}`,
      { headers: { "Cache-Control": "no-cache" }, signal: AbortSignal.timeout(8e3) }
    );
    if (r.ok) return res.json(await r.json());
    const r2 = await fetch(
      `${SUPABASE_URL}/rest/v1/auth_qr_sessions?id=eq.${encodeURIComponent(token)}&select=*`,
      {
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
        signal: AbortSignal.timeout(8e3)
      }
    );
    if (r2.ok) {
      const data = await r2.json();
      if (data && data.length > 0) return res.json(data[0]);
    }
    return res.json({ status: "pending" });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "QR status error" });
  }
});
app.post("/api/auth/backup", async (req, res) => {
  const email = String(req.query.email || "").trim();
  if (!email) return res.status(400).json({ error: "Missing email" });
  const folder = email.replace(/@/g, "_at_").replace(/\./g, "_dot_");
  try {
    const r = await fetch(
      `${SUPABASE_URL}/storage/v1/object/backups/desktop_${folder}.json`,
      {
        method: "POST",
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
          "Content-Type": "application/json",
          "x-upsert": "true"
        },
        body: JSON.stringify(req.body || {}),
        signal: AbortSignal.timeout(1e4)
      }
    );
    return res.status(r.status).json({ success: r.ok });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Backup failed" });
  }
});
app.get("/api/auth/restore", async (req, res) => {
  const email = String(req.query.email || "").trim();
  if (!email) return res.status(400).json({ error: "Missing email" });
  const folder = email.replace(/@/g, "_at_").replace(/\./g, "_dot_");
  try {
    const r = await fetch(
      `${SUPABASE_URL}/storage/v1/object/public/backups/desktop_${folder}.json?_t=${Date.now()}`,
      { headers: { "Cache-Control": "no-cache" }, signal: AbortSignal.timeout(1e4) }
    );
    if (r.ok) return res.json(await r.json());
    return res.status(404).json({ error: "Not found" });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Restore failed" });
  }
});
app.all("/api/auth/session", (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "*");
  if (req.method === "OPTIONS") return res.json({ status: "ok" });
  if (req.method === "POST") {
    externalAuthSession = { timestamp: Date.now(), data: req.body || {} };
    return res.json({ success: true });
  }
  if (externalAuthSession && Date.now() - externalAuthSession.timestamp < 3e5) {
    const data = externalAuthSession.data;
    externalAuthSession = null;
    return res.json({ success: true, logged_in: true, session: data });
  }
  return res.json({ success: true, logged_in: false });
});
app.use("/api", (req, res) => {
  res.status(404).json({
    success: false,
    error: `Unknown API endpoint: ${req.method} ${req.originalUrl}`
  });
});
app.get("*", (_req, res) => {
  res.type("html").send(renderHtmlTemplate("index.html"));
});
app.use((err, req, res, _next) => {
  console.error("[BeatRiot] Unhandled error:", err?.message || err);
  if (res.headersSent) return res.end();
  if (String(req.originalUrl || "").startsWith("/api/")) {
    return res.status(500).json({ success: false, error: err?.message || "Internal error" });
  }
  return res.status(500).type("text").send("Internal server error");
});
var isServerlessRuntime = Boolean(process.env.VERCEL);
if (!isServerlessRuntime) {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`BeatRiot server listening on http://0.0.0.0:${PORT}`);
  });
}
var server_default = app;
export {
  app,
  server_default as default
};
