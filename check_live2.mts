import { mp4DurationSec } from './src/server/streamResolver.js';
const B='https://bitriot-v3.vercel.app';
const id='9qnqYL0eNNI';
for (const q of ['', '&duration=267', '&duration=267&title=Yellow&artist=Coldplay']) {
  const r = await fetch(`${B}/api/play_stream?id=${id}${q}`, { signal: AbortSignal.timeout(60000) });
  const buf = r.ok ? Buffer.from(await r.arrayBuffer()) : Buffer.alloc(0);
  console.log(`hints[${q||'none'}]: HTTP ${r.status} dur=${buf.length?Math.round(mp4DurationSec(buf)):'-'} bytes=${buf.length}`);
}
