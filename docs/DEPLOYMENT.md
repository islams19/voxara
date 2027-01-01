# Deployment

Voxara is a static single-page app. The production build in `dist/` is fully
self-contained: HTML, JS, CSS, fonts, the Kokoro-82M model, voice embeddings and the ONNX
Runtime Web WASM runtime. Any static host works; the public instance runs on **GitHub
Pages**:

**<https://islams19.github.io/voxara/>** — repository: <https://github.com/islams19/voxara>

## Why `base: '/voxara/'`

GitHub Pages project sites are served from `https://<user>.github.io/<repo>/`.
`vite.config.ts` sets `base: '/voxara/'`, so all built asset URLs and the worker's runtime
paths (`new URL('models/kokoro/', document.baseURI)` and `new URL('ort/', …)`) resolve
under that prefix. To host at a domain root instead, change `base` to `'/'` and rebuild.

## Build

```bash
npm ci
npm run fetch-assets   # optional: assets are committed; verifies sizes if missing
npm run sync-pdfjs     # optional: copies PDF.js runtime files if public/pdfjs/ is missing
npm run build          # tsc --noEmit && vite build  →  dist/
```

`dist/` after a build (~121.5 MB, 235 files):

```text
dist/
├─ index.html              # includes the production CSP <meta>
├─ theme-init.js           # pre-paint theme bootstrap
├─ favicon.svg
├─ og-image.png            # social preview
├─ assets/                 # index-*.js (~132 KB), index-*.css (~61 KB), fonts,
│                          # tts.worker-*.js (~2.2 MB), lazy pdf-*.js (~444 KB)
├─ models/kokoro/          # config.json, tokenizer*.json, onnx/model_quantized.onnx (88 MB), voices/*.bin ×12
├─ ort/                    # ort-wasm-simd-threaded.jsep.mjs + .wasm
├─ pdfjs/                  # self-hosted PDF.js 6.5.438: pdf.worker.min.mjs, cmaps/ (169),
│                          # standard_fonts/ (16), iccs/ (2), wasm/ (9), licence files, VERSION.txt
└─ samples/                # sample-two-column.pdf, sample-single-column.pdf
```

The PDF.js code itself is split into a lazy `assets/pdf-*.js` chunk that is only imported
when a PDF is opened; the initial studio page load never requests `pdfjs/` or `samples/`
(asserted by tests). `scripts/sync-pdfjs-assets.mjs` recreates `public/pdfjs/` from
`node_modules/pdfjs-dist` whenever the dependency is upgraded (`npm run sync-pdfjs`).

The build deliberately:

- injects a strict **Content-Security-Policy** `<meta>` (production only — the dev server
  does not have it because Vite's HMR needs inline styles):

  ```text
  default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self';
  img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob: data:;
  worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self';
  form-action 'none'
  ```

- removes the duplicate hashed `assets/ort-wasm-*.wasm` file that Vite would otherwise
  emit from `onnxruntime-web`'s `import.meta.url` fallback (the worker is configured to
  load `/voxara/ort/ort-wasm-simd-threaded.jsep.wasm` instead).

## Publishing to GitHub Pages

Two branches are used:

| Branch | Contents |
| --- | --- |
| `main` | Source code, tests, docs and the self-hosted assets under `public/` |
| `gh-pages` | The built site (`dist/`), plus an empty `.nojekyll` file so Jekyll does not process the folder |

`dist/` is generated and ignored by git on `main`, so publishing copies it into a small
standalone repository whose `main` branch *is* the deployed site and is pushed to
`gh-pages`. This keeps the source history clean and avoids force-pushing inside the main
working tree.

```bash
# 1. Fresh build on the source branch
npm run build

# 2. Copy the built site into a clean staging repo and push it as gh-pages
rm -rf /tmp/voxara-pages && mkdir -p /tmp/voxara-pages
cp -r dist/. /tmp/voxara-pages/
touch /tmp/voxara-pages/.nojekyll
cd /tmp/voxara-pages
git init -b gh-pages
git add -A
git commit -m "Deploy Voxara"
git remote add origin https://github.com/islams19/voxara.git
git push --force origin gh-pages
```

The equivalent PowerShell commands were used for the live deployment (copy `dist\*` with
`Copy-Item -Recurse`, create an empty `.nojekyll`, `git push --force origin gh-pages`).

Then enable Pages once: **Settings → Pages → Build and deployment → Source: Deploy from a
branch → Branch: `gh-pages` / `/ (root)` → Save** (or via the API:
`POST /repos/islams19/voxara/pages` with `{"source":{"branch":"gh-pages","path":"/"}}`).
The site is available at `https://islams19.github.io/voxara/` within a minute or two.

`.nojekyll` matters: without it, GitHub runs Jekyll, which ignores files/directories
starting with underscores and adds processing time for no benefit.

### Updating

After changing source on `main`: `npm run build`, repeat step 2 above to refresh
`gh-pages`, then re-run the smoke test against the live URL (below).

### Alternative hosts

- **Cloudflare Pages / Netlify / Vercel**: build command `npm run build`, output directory
  `dist`. No environment variables, functions or redirects are needed. Keep `base` as
  `/voxara/` only if the site is served from a `/voxara/` sub-path; for a root domain use
  `'/'`.
- **Self-hosted (nginx/Apache/S3)**: upload `dist/`; ensure `.wasm` is served as
  `application/wasm` and `.mjs`/`.js` as JavaScript. No COOP/COEP headers are required
  (single-threaded WASM).

## Verifying a deployment

```bash
# Quick availability checks
curl -I https://islams19.github.io/voxara/
curl -I https://islams19.github.io/voxara/models/kokoro/onnx/model_quantized.onnx
curl -I https://islams19.github.io/voxara/ort/ort-wasm-simd-threaded.jsep.wasm
curl -I https://islams19.github.io/voxara/pdfjs/pdf.worker.min.mjs
curl -I https://islams19.github.io/voxara/pdfjs/VERSION.txt
curl -I https://islams19.github.io/voxara/samples/sample-two-column.pdf

# Full cross-browser smoke test against production (real model download + speech)
npx playwright install chromium firefox webkit
VOXARA_URL=https://islams19.github.io/voxara/ npx playwright test tests/smoke.spec.ts
```

The smoke test drives the live site in Chromium, Firefox and WebKit. Its first test waits
for the real Kokoro model to load from the deployed host, verifies audio playback,
lip-sync movement, word highlighting and progress, lets the sentence finish naturally,
confirms audio buffers are released, and asserts that only same-origin requests were made.
The second test (no audio required) opens the bundled two-column sample in the reader,
checks reading order, canvas rendering, sentence highlighting, page navigation, and that
the PDF.js worker is loaded from the same origin with no CSP violations or console errors.

## Operational notes

- **Bandwidth.** Each new visitor downloads ~110 MB once on first neural play (88 MB
  model + 21 MB ONNX Runtime Web + ~0.5 MB voice), cached afterwards by the browser.
  The reader adds ~3.53 MB of self-hosted PDF.js assets, fetched only when a PDF is opened
  (plus ~444 KB for the lazy PDF code chunk). GitHub Pages' soft limit is 100 GB/month;
  that is roughly 900 first-time neural visitors per month (plus cached repeat visits)
  before the soft limit could matter. Device voices and the reader do not download the
  model until neural playback is started. Nothing in the architecture depends on a paid
  plan.
- **PDF.js assets.** `public/pdfjs/` is generated from the exact `pdfjs-dist` version in
  `package.json`; do not hand-edit it. After upgrading `pdfjs-dist`, run
  `npm run sync-pdfjs`, rebuild, and re-run the reader tests (the smoke test checks the
  worker path and same-origin rules). The bundled licence files must stay in place; see
  `THIRD_PARTY_NOTICES.md`.
- **Large files.** `public/models/kokoro/onnx/model_quantized.onnx` is ~92.4 MB, under
  GitHub's 100 MB per-file hard limit (GitHub shows a "large file" warning on push, which
  is expected).
- **Caching.** GitHub Pages sets its own cache headers; fingerprinted assets under
  `assets/` are safe to cache aggressively. The model filenames are unversioned, so if the
  assets are ever replaced, bump the folder or file names to bust CDN/browser caches.
- **No secrets.** The repository contains no tokens, keys or analytics IDs, and the site
  makes no third-party requests.
