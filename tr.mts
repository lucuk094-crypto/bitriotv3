import { resolveAudioStream, clearStreamCacheForId, mp4DurationSec } from './src/server/streamResolver.js';
const id='9qnqYL0eNNI';
const t0=Date.now();
const r = await resolveAudioStream(id, 'Yellow', 'Coldplay', 267);
console.log('ms', Date.now()-t0, 'source', r?.source, 'dur', r?.buffer ? Math.round(mp4DurationSec(r.buffer)) : '?');
