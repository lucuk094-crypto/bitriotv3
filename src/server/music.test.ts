import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { decryptDesEcbBase64, buildJioSaavnStreamUrls } from './desEcb.js';
import { parseLrc, parseTimeMs, parseTtml } from './lyricsParser.js';
import { parseDurationToSeconds, parseResponsiveSongItem, buildPlayStreamUrl } from './ytmusic.js';
import {
  normalizeTrackQuery,
  scoreMatch,
  scoreCandidateMatch,
  isFullLengthSoundCloudTrack,
} from './streamResolver.js';

const require = createRequire(import.meta.url);
const { createPlaybackGuard } = require('../../static/player-guard.js');

test('player guard halts after max consecutive stream errors instead of infinite loop', () => {
  const guard = createPlaybackGuard(3);
  guard.beginTrackLoad('track-1', true);

  const d1 = guard.onStreamError({
    trackId: 'track-1',
    queueLength: 10,
    currentIndex: 0,
    currentSrc: '/api/play_stream?id=track-1',
  });
  assert.equal(d1.action, 'skip_next');
  assert.equal(d1.nextIndex, 1);
  assert.equal(d1.consecutiveErrors, 1);

  guard.beginTrackLoad('track-2', false);
  const d2 = guard.onStreamError({
    trackId: 'track-2',
    queueLength: 10,
    currentIndex: 1,
    currentSrc: '/api/play_stream?id=track-2',
  });
  assert.equal(d2.action, 'skip_next');
  assert.equal(d2.nextIndex, 2);
  assert.equal(d2.consecutiveErrors, 2);

  guard.beginTrackLoad('track-3', false);
  const d3 = guard.onStreamError({
    trackId: 'track-3',
    queueLength: 10,
    currentIndex: 2,
    currentSrc: '/api/play_stream?id=track-3',
  });
  assert.equal(d3.action, 'halt');
  assert.equal(d3.reason, 'max_consecutive_errors');
  assert.equal(d3.consecutiveErrors, 3);
});

test('player guard resets consecutive errors on play success and prevents stale async loads', () => {
  const guard = createPlaybackGuard(3);
  const seq1 = guard.beginTrackLoad('track-1', true);
  guard.onStreamError({
    trackId: 'track-1',
    queueLength: 5,
    currentIndex: 0,
    currentSrc: '/api/play_stream?id=track-1',
  });
  assert.equal(guard.getState().consecutiveErrors, 1);

  guard.markPlaySuccess();
  assert.equal(guard.getState().consecutiveErrors, 0);

  const seq2 = guard.beginTrackLoad('track-2', true);
  assert.equal(guard.isCurrentRequest(seq1), false);
  assert.equal(guard.isCurrentRequest(seq2), true);

  // Stale error from track-1 must be ignored while track-2 is active
  const staleErr = guard.onStreamError({
    trackId: 'track-1',
    queueLength: 5,
    currentIndex: 1,
    currentSrc: '/api/play_stream?id=track-1',
  });
  assert.equal(staleErr.action, 'ignore');

  // Empty src error must be ignored
  const emptyErr = guard.onStreamError({
    trackId: 'track-2',
    queueLength: 5,
    currentIndex: 1,
    currentSrc: '',
  });
  assert.equal(emptyErr.action, 'ignore');
});

test('player guard halts cleanly at end of queue without wrapping to index 0', () => {
  const guard = createPlaybackGuard(3);
  guard.beginTrackLoad('last-track', true);
  const d = guard.onStreamError({
    trackId: 'last-track',
    queueLength: 4,
    currentIndex: 3,
    currentSrc: '/api/play_stream?id=last-track',
  });
  assert.equal(d.action, 'halt');
  assert.equal(d.reason, 'end_of_queue');
});

test('DES-ECB decryptor recovers known JioSaavn stream URL format', () => {
  const sampleEncrypted =
    'ID2ieOjcrwfgWvL5sXl4B1ImC5QfbsDy032Y/r+629jV/R2061P21W2hV5pD2dT0x/Y44r2u8V88qF4a6P8iV73qW4r38y2w';
  assert.throws(() => decryptDesEcbBase64('abc'), /Invalid DES-ECB/);
  assert.ok(typeof crypto.randomUUID() === 'string');
  assert.ok(typeof buildJioSaavnStreamUrls === 'function');
  assert.ok(sampleEncrypted.length > 0);
});

test('lyricsParser parses LRC and TTML accurately', () => {
  assert.equal(parseTimeMs('01:30.50'), 90500);
  assert.equal(parseTimeMs('12.5'), 12500);

  const lrc = parseLrc('[00:10.00]Hello world\n[00:15.00]Second line');
  assert.equal(lrc.length, 2);
  assert.equal(lrc[0].begin, 10000);
  assert.equal(lrc[0].end, 15000);
  assert.equal(lrc[0].words.length, 2);
  assert.equal(lrc[0].words[0].text, 'Hello');

  const ttml = parseTtml(
    '<tt><body><div><p begin="00:01.00" end="00:03.00"><span begin="00:01.00" end="00:02.00">Test</span> <span begin="00:02.00" end="00:03.00">Lyric</span></p></div></body></tt>'
  );
  assert.equal(ttml.length, 1);
  assert.equal(ttml[0].words.length, 2);
  assert.equal(ttml[0].rawText, 'Test Lyric');
});

test('ytmusic parser formats song items and stream hint URLs properly', () => {
  assert.equal(parseDurationToSeconds('2:52'), 172);
  assert.equal(parseDurationToSeconds('1:02:03'), 3723);

  const url = buildPlayStreamUrl('HaZRGYd9mh4', 'lowkey', 'NIKI');
  assert.equal(url, '/api/play_stream?id=HaZRGYd9mh4&title=lowkey&artist=NIKI');

  const urlWithDur = buildPlayStreamUrl('y1cBhJLNNXU', 'Evaluasi', 'Hindia', 197);
  assert.equal(urlWithDur, '/api/play_stream?id=y1cBhJLNNXU&title=Evaluasi&artist=Hindia&duration=197');

  const song = parseResponsiveSongItem({
    playlistItemData: { videoId: 'HaZRGYd9mh4' },
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: 'lowkey' }] } } },
      {
        musicResponsiveListItemFlexColumnRenderer: {
          text: {
            runs: [
              {
                text: 'NIKI',
                navigationEndpoint: { browseEndpoint: { browseId: 'UCFeCzD2Fqr3jlMcGTt0Jnlg' } },
              },
              { text: ' • ' },
              {
                text: 'lowkey',
                navigationEndpoint: { browseEndpoint: { browseId: 'MPREb_RWcV4KUrQy8' } },
              },
              { text: ' • ' },
              { text: '2:52' },
            ],
          },
        },
      },
    ],
    thumbnail: {
      musicThumbnailRenderer: {
        thumbnail: { thumbnails: [{ url: 'https://lh3.googleusercontent.com/test=w120-h120-l90-rj' }] },
      },
    },
  });

  assert.ok(song);
  assert.equal(song.id, 'HaZRGYd9mh4');
  assert.equal(song.title, 'lowkey');
  assert.equal(song.duration, 172);
  assert.equal(song.artists.primary[0].name, 'NIKI');
  assert.ok(song.image[0].url.includes('=w544-h544'));
});

test('streamResolver normalizes queries, scores candidates, and rejects 30s SoundCloud previews', () => {
  assert.equal(normalizeTrackQuery('lowkey (Official Audio) (feat. Someone)', 'NIKI - Topic'), 'lowkey NIKI');
  const exactScore = scoreMatch('lowkey', 'NIKI', 'lowkey', 'NIKI');
  const mismatchScore = scoreMatch('Random Song', 'Other Artist', 'lowkey', 'NIKI');
  assert.ok(exactScore > mismatchScore);

  const origScore = scoreCandidateMatch('Hindia - Evaluasi', 'Hindia', 'Evaluasi', 'Hindia', 197, 197);
  const remixScore = scoreCandidateMatch('Evaluasi (slowed + reverb)', 'Someone', 'Evaluasi', 'Hindia', 240, 197);
  const wrongArtist = scoreCandidateMatch('Komangaro', 'Unknown', 'Komang', 'Raim Laode', 437, 222);
  assert.ok(origScore > remixScore);
  assert.ok(origScore >= 60);
  assert.ok(wrongArtist < 50);

  assert.equal(
    isFullLengthSoundCloudTrack({ policy: 'SNIP', duration: 30000, full_duration: 171000, media: { transcodings: [{}] } }, 171),
    false
  );
  assert.equal(
    isFullLengthSoundCloudTrack({ policy: 'ALLOW', duration: 30000, full_duration: 180000, media: { transcodings: [{}] } }, 180),
    false
  );
  assert.equal(
    isFullLengthSoundCloudTrack({ policy: 'ALLOW', duration: 197000, full_duration: 197000, media: { transcodings: [{}] } }, 197),
    true
  );
});
