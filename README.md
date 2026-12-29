# Voxara — free AI speaking avatar in your browser

**Live site: [https://islams19.github.io/voxara/](https://islams19.github.io/voxara/)**

Voxara turns any text you type or paste into natural, expressive speech, spoken by an
animated avatar whose mouth, face and posture move with the voice — with live word
highlighting in the script editor. The neural voice runs **entirely in your browser**
using open-source [Kokoro-82M](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX).
There is no backend, no account, no API key, no cost, and your text never leaves your
device.

![Voxara studio — dark theme](docs/media/studio-dark.png)

> Screenshots live in [`docs/media/`](docs/media). The page follows your system light/dark
> preference and remembers your choice.

---

## What you can do

- **Write or paste anything** — from a single sentence to a 20,000-character article or
  study notes. Voxara segments sentences with `Intl.Segmenter`, splits over-long ones,
  and synthesizes one sentence at a time so speech starts quickly and stays smooth.
- **Pick from 4 avatars and 12 neural voices** — Nova, Atlas, Mira and Kai each have their
  own illustrated SVG bust, mood and paired voice. Twelve Kokoro voices cover American
  (9) and British (3) English, filterable by accent.
- **Watch it speak** — lip-sync driven by the real audio loudness envelope plus
  sentence-accurate, word-approximate highlighting that auto-scrolls the editor with the
  voice.
- **Control playback** — Play, Pause, Resume, Stop, Restart (replays from the beginning,
  reusing already-generated sentences), speed from 0.5× to 1.75× (pitch-preserving, applied
  live), volume, elapsed/total time and a progress bar. Keyboard: `Ctrl/⌘+Enter`
  play/pause, `Esc` stop.
- **Switch voices mid-playback** — the new voice takes over from the next sentence without
  interrupting the current one.
- **Fall back to Device voices** — the browser/OS Web Speech API is available as a second
  engine (and offered automatically if the neural model cannot load). Device voices work
  with no download, though quality, availability and pause behaviour vary by browser/OS.
- **Light and dark themes**, a responsive layout from small phones to wide desktops,
  full keyboard operation, visible focus states, ARIA live regions, reduced-motion
  support and WCAG AA-checked contrast.

### Honest limits (also listed on the site)

| Limit | Detail |
| --- | --- |
| First play downloads the engine | ~110 MB once: the 88 MB quantized Kokoro model, the 21 MB ONNX Runtime Web speech runtime, and ~0.5 MB for the selected voice. Everything is fetched from the same site and cached by the browser; later plays start quickly. Device voices work instantly with no download. |
| English only (neural) | The 12 bundled Kokoro voices are English (US/UK). For other languages switch to Device voices and pick a matching system voice — support depends on your browser/OS. |
| Speed | Neural mode regenerates nothing when you change speed: playback rate is applied live. In Device mode the new speed applies from the next sentence. |
| Highlighting & lip-sync are estimates | Sentence boundaries in the audio are exact; word timing inside a sentence is estimated from word length and punctuation. Lip-sync shapes are driven by the real audio envelope (RMS) and vowel-like viseme shaping — expressive, not phoneme-exact. |
| Hardware | The neural engine needs WebAssembly (and a reasonably modern CPU to run comfortably). Single-threaded WASM is used deliberately so the site works on plain static hosting without COOP/COEP headers. |
| Device voices | Provided by the browser/OS. Some are network-backed (marked `network` in the picker); pause/resume behaviour differs across browsers. |
| Text length | 20,000 characters per script. Everything (segmentation, highlighting, audio chunks) is designed for that bound. |

---

## How it works

```mermaid
flowchart LR
    A[Script editor + mirror overlay] --> B[text.ts<br/>validate · segment · split]
    B --> C{Engine}
    C -->|Neural AI| D[Web Worker: tts.worker.ts]
    D --> E[Kokoro-82M q8 ONNX<br/>via kokoro-js + Transformers.js<br/>ONNX Runtime Web WASM]
    E --> F[16-bit PCM WAV + 50 fps<br/>loudness envelope]
    F --> G[Hidden HTMLAudioElement<br/>blob URL per sentence]
    G --> H[rig.ts + visualizer.ts<br/>lip-sync · face · spectrum]
    G --> I[highlight.ts<br/>sentence + estimated word]
    C -->|Device voices| J[Web Speech API<br/>speechSynthesis + boundary events]
    J --> H
    J --> I
```

1. **Text pipeline** (`src/text.ts`) — validates empty/unspeakable input, warns on
   non-Latin scripts (neural voices are English), segments into sentences with
   `Intl.Segmenter`, splits sentences longer than 250 characters on clause boundaries, and
   estimates duration for the progress bar. Nothing is uploaded or saved.
2. **Neural worker** (`src/tts.worker.ts`) — a dedicated module worker. It patches
   `fetch` inside the worker so every Hugging Face URL requested by `kokoro-js` is
   transparently rewritten to the site's own `/models/kokoro/…` copy and any other
   cross-origin request is refused. The model (`onnx/model_quantized.onnx`, q8) is loaded
   through Transformers.js with `env.allowRemoteModels = false` and ONNX Runtime Web's
   WASM paths pointed at the site's own `/ort/` files. Each sentence is synthesized at
   speed 1.0, encoded to 16-bit mono WAV, and paired with a 50 fps RMS loudness envelope;
   both are transferred back to the main thread.
3. **Playback engine** (`src/main.ts`) — one hidden `<audio>` element plays per-sentence
   WAV blob URLs. A silent data-URL WAV is played synchronously inside the Play click to
   satisfy browser autoplay policies while the first sentence renders. The next sentence
   is prefetched while the current one plays; chunks older than the current sentence minus
   two are evicted and every `blob:` URL is revoked on Stop, error or natural finish.
   Speed changes only touch `playbackRate` (`preservesPitch = true`), so they are instant.
4. **Avatar rig** (`src/rig.ts`, `src/avatars.ts`, `src/visualizer.ts`) — four original
   hand-built SVG busts. Every frame the rig maps the audio clock to the envelope, opens
   the mouth cavity, moves lips, teeth and tongue with viseme-like shaping from the active
   word's letters, blinks, breathes, sways the head and shoulders, and follows the pointer
   subtly. A canvas behind the avatar draws an ambient halo and a radial spectrum derived
   from the same envelope.
5. **Highlighting** (`src/highlight.ts`) — the editor is a transparent `<textarea>` layered
   over a pixel-matched mirror that holds the words as spans. Sentence spans are exact;
   word spans light up from a character-weighted timer within the audio sentence. In
   Device mode, `boundary` events from the engine drive the word highlight, with a timer
   fallback. The mirror scrolls with the textarea and gently keeps the active word in view.
6. **Device engine** (`src/device.ts`) — `speechSynthesis` wrapper with voice discovery
   (`voiceschanged` + polling), friendly labels (network voices marked), token-guarded
   events, `pause`/`resume`/`cancel`, and mapped error messages.

### Privacy by architecture

- **No backend.** The site is static files on GitHub Pages.
- **No third-party runtime requests.** Fonts, avatars, model, voices and ONNX Runtime Web
  are all served from the same origin; a strict production Content-Security-Policy
  (`default-src 'self'; connect-src 'self'; script-src 'self' 'wasm-unsafe-eval'; …`)
  enforces it, and the worker's `fetch` guard rejects cross-origin requests.
- **Your script is never stored or transmitted.** It exists only in the textarea and in
  memory. Only harmless preferences are saved in `localStorage` under `voxara.prefs.v1`:
  theme, avatar, voice, engine, speed, volume, accent filter and device voice.
- **Generated audio** lives briefly in memory as blob URLs and is released when playback
  stops or finishes. The model is cached by the browser's Cache API so it isn't downloaded
  again.

### Free now and later

Kokoro-82M is Apache-2.0, kokoro-js and Transformers.js are Apache-2.0/MIT, ONNX Runtime
Web is MIT, and the fonts are SIL OFL. GitHub Pages hosts the static build for free. There
is no paid tier, no metered API and no server to pay for. See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

## Tech stack

| Layer | Choice |
| --- | --- |
| Build | Vite 8, TypeScript 7 (strict, `tsc --noEmit` in `npm run build`) |
| UI | Hand-written semantic HTML, CSS design system (custom properties, no framework), vanilla TypeScript |
| TTS (neural) | `kokoro-js` 1.2.1 + `@huggingface/transformers` 3.8.1 + `onnxruntime-web` (WASM, single-threaded) running **Kokoro-82M v1.0 q8 ONNX** in a Web Worker |
| TTS (device) | Web Speech API (`speechSynthesis`) |
| Avatars | Original SVG busts + JS rig (`src/avatars.ts`, `src/rig.ts`) |
| Visualizer | Canvas 2D radial spectrum + ambient particles (`src/visualizer.ts`) |
| Fonts | Self-hosted `@fontsource-variable/manrope`, `@fontsource/instrument-serif` |
| Tests | Playwright 1.66 (Chromium E2E, cross-browser smoke) + `@axe-core/playwright` 4.14 |

Deeper rationale and alternatives evaluated: [docs/RESEARCH.md](docs/RESEARCH.md).

---

## Repository layout

```text
.
├─ index.html                 # Semantic page: hero, studio (stage + editor), cast, trust, footer
├─ public/
│  ├─ theme-init.js           # Pre-paint theme bootstrap (no flash of wrong theme)
│  ├─ favicon.svg
│  ├─ models/kokoro/          # Self-hosted Kokoro-82M q8 ONNX, tokenizer, config, 12 voices
│  └─ ort/                    # Self-hosted ONNX Runtime Web WASM runtime
├─ scripts/fetch-assets.mjs   # Re-downloads/verifies model + copies ORT runtime from node_modules
├─ src/
│  ├─ main.ts                 # State machine, playback loops, pickers, events, render loop
│  ├─ tts.worker.ts           # Kokoro worker: local fetch guard, progress, WAV + envelope
│  ├─ neural.ts               # Main-thread worker client (promises, cancellation, errors)
│  ├─ device.ts               # Web Speech API wrapper + voice helpers
│  ├─ text.ts                 # Validation, segmentation, duration estimates, formatting
│  ├─ highlight.ts            # Mirror highlight layer + auto-scroll
│  ├─ avatars.ts              # Four SVG characters (markup + palette)
│  ├─ rig.ts                  # Lip-sync, blink, head/shoulder motion
│  ├─ visualizer.ts           # Canvas halo, particles and radial spectrum
│  ├─ data.ts                 # Voices, samples, limits, preferences persistence
│  └─ styles.css              # Design system, themes, responsive rules, motion
├─ tests/                     # Playwright suites + helpers + deterministic speech stub
├─ docs/                      # Research, testing report, deployment notes, screenshots
├─ vite.config.ts             # base '/voxara/', production CSP, duplicate-WASM stripper
└─ playwright.config.ts       # Local preview by default; VOXARA_URL targets a deployment
```

---

## Getting started

Requirements: Node 20+ (developed on Node 24) and npm.

```bash
npm install          # installs dependencies (also brings onnxruntime-web for the ORT copy)
npm run fetch-assets # only if public/models or public/ort are missing — verifies sizes
npm run dev          # http://localhost:5173/voxara/
npm run build        # type-check + production build into dist/
npm run preview      # serves dist/ at http://localhost:4173/voxara/
npm test             # Playwright suite against the preview server (see below)
```

The ~115 MB of model and runtime assets (88 MB model, 6 MB of voice embeddings, 21 MB
ONNX Runtime Web) are committed under `public/`, so a fresh clone builds without
downloading anything. `npm run fetch-assets` re-downloads the Kokoro files
from Hugging Face (Apache-2.0) and copies the ONNX Runtime Web WASM files out of
`node_modules`.

### Tests

```bash
npx playwright install chromium firefox   # once (add webkit for Safari smoke runs)
npm run build
npx playwright test --project=chromium    # full suite: ui, device, failure, neural, smoke
npx playwright test --project=chromium --grep-invert "first play|long script"   # fast subset
npx playwright test tests/smoke.spec.ts --project=firefox   # cross-browser smoke
VOXARA_URL=https://islams19.github.io/voxara/ npx playwright test --project=chromium tests/smoke.spec.ts
```

`npm test` runs every project (the full Chromium suite plus the smoke test on Firefox and
WebKit). In the headless WebKit build used for development on Windows there is no audio
backend — even a tiny generated WAV is rejected with `NotSupportedError` — so the WebKit
smoke run fails there for environmental reasons; check real Safari or a WebKit build with
audio. Firefox passes the smoke test. See
[docs/TESTING_REPORT.md](docs/TESTING_REPORT.md#6-cross-browser--live-deployment-results).

The suite starts its own `vite preview` server if one is not already running. Headless
software WebAssembly renders sentences slower than real time (about 5–6 s per short
sentence on the test machine), so the real-neural specs have generous timeouts and run
serially; the whole suite takes several minutes. Results, bug history and metrics are in
[docs/TESTING_REPORT.md](docs/TESTING_REPORT.md).

---

## Credits & licence

Code and original artwork © 2026 Voxara contributors, released under the [MIT License](LICENSE).
Third-party components and their licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

- Kokoro-82M model — hexgrad / Kokoro contributors, Apache-2.0
- kokoro-js — Apache-2.0; Transformers.js — Apache-2.0; ONNX Runtime — MIT
- Manrope and Instrument Serif — SIL Open Font License 1.1
