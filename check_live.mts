import { mp4DurationSec, isDurationAcceptable } from './src/server/streamResolver.js';
const targets: [string,string,number][] = [
  ['9qnqYL0eNNI','Yellow',267],['4NRXx6U8ABQ','Blinding Lights',202],
  ['DyDfgMOUjCI','bad guy',195],['2v8cP7Hsj4w','God\'s Plan',199],['2Vv-BfVoq4g','Perfect',264],
];
for (const [id,name,target] of targets) {
  const r = await fetch(`https://bitriot-v3.vercel.app/api/play_stream?id=${id}`, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) { console.log(`${name}: HTTP ${r.status}`); continue; }
  const buf = Buffer.from(await r.arrayBuffer());
  const d = mp4DurationSec(buf);
  console.log(`${isDurationAcceptable(d,target)?'✓':'✗'} ${name.padEnd(16)} served=${Math.round(d)}s original=${target}s (${(d-target).toFixed(0)}s) ${(buf.length/1e6).toFixed(1)}MB`);
}
