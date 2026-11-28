# BeatRiot (bitriotv3)

Web music player: Express server (API + server-rendered templates) + Vite/React shell.

## Kenapa dulu build/deploy error di Vercel?

1. **`server.ts` dipakai langsung sebagai serverless function** (`builds: [{ src: "server.ts", use: "@vercel/node" }]`).
   Vercel men-transpile tiap file `.ts` satu per satu. Karena `tsconfig.json` memakai `"noEmit": true`,
   file `src/server/*.ts` yang diimpor ikut di-emit sebagai stub kosong (`export {};`)
   → saat runtime: `The requested module './src/server/statsStore.js' does not provide an export named 'DICEBEAR_STYLES'`
   / `ERR_MODULE_NOT_FOUND` → semua route balas **500 FUNCTION_INVOCATION_FAILED** (build kelihatan "sukses").
2. **Conflict dependency**: `vite@8` butuh `esbuild@0.27–0.28`, sedangkan project memaksa `esbuild@0.25`
   di `dependencies` → `npm install` gagal (`ERESOLVE`) di mesin Vercel.
3. `bun.lock` + `typescript@7.0.2` (versi TS yang belum stabil untuk tooling Vercel) membuat install tidak deterministik.
4. `includeFiles` menyertakan `public/**` (1.3 MB) padahal yang dipakai hanya `public/assets/**`,
   dan `uploads/` yang tidak ada.

## Struktur deploy sekarang

```
scripts/build-api.mjs   -> bundle server.ts + src/server/* jadi api/index.js (esbuild, ESM, self-contained)
api/index.js            -> satu-satunya serverless function (di-build saat deploy, di-gitignore)
dist/                   -> hasil `vite build` (shell React, tidak dipakai untuk route utama)
templates/, static/, public/assets/  -> disertakan lewat `includeFiles`
```

`vercel.json`: `api/index.js` → `@vercel/node`, route fallback `/(.*)` → `api/index.js`,
`includeFiles` hanya `templates/**`, `static/**`, `public/assets/**`.

## Perintah

```bash
npm install          # tanpa konflik peer dependency
npm run dev          # build api/index.js lalu jalankan server lokal (tsx watch)
npm start            # build api/index.js lalu node api/index.js
npm run build        # build client (vite) + build api (esbuild)  <- dipakai Vercel
npm run typecheck    # tsc --noEmit
npm test             # 7 unit test (stream resolver, lyrics parser, DES, player guard)
```

## Perbaikan kode yang ikut dilakukan

- `server.ts`: `export default app` (wajib untuk `@vercel/node`), `app.listen()` hanya saat tidak di Vercel
  (`process.env.VERCEL`), path `static/templates/public` dicari dari beberapa kandidat root + cache template
  in-memory, error handler terpusat, dan `GET /api/*` yang tidak dikenal selalu membalas JSON (bukan HTML).
- Route baru `POST /api/stats/restore_backup` (dipanggil `static/stats.js`, sebelumnya 404).
- Import relatif antar modul server memakai `.js` (aman untuk ESM hasil transpile).
- `src/main.tsx`: `./App.tsx` → `./App` (melanggar `allowImportingTsExtensions` saat di-emit).

## Environment variables (opsional)

`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `MAX_GLOBAL_USERS` — sudah ada nilai default di `src/server/statsStore.ts`.
