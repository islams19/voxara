# Research & technology choices

This document records the research behind Voxara's stack: what was evaluated, what was
chosen, why, and which limitations were accepted and disclosed in the product.

## 1. Requirements that drove every decision

1. **Free today and in the future** — no paid APIs, subscriptions, API keys or credit-card
   requirements; no per-character metering.
2. **Natural, human-like speech** with several distinct voices.
3. **Runs without a backend** so text is never uploaded or stored (privacy by architecture).
4. **Animated avatar** with lip-sync and speaking expressions, ideally several characters.
5. **Text highlighting while reading**, at least sentence-accurate and ideally word-level.
6. **Full transport controls** — play, pause, resume, stop, restart, speed, volume,
   progress/time — for scripts up to article length, on mobile and desktop.
7. **Static hosting** on a free tier, with a small operational surface.

## 2. Text-to-speech evaluation

### Options considered

| Option | Type / where it runs | Quality | Cost & licence | Why not chosen (or how used) |
| --- | --- | --- | --- | --- |
| **Kokoro-82M (v1.0, ONNX)** | 82M-parameter open TTS model; runs in-browser via ONNX Runtime Web (WASM) | Very high for its size; natural prosody; 50+ preset voices in the wider family | Apache-2.0; free | **Chosen as primary engine.** Small enough to download once (~88 MB at q8) and run locally. |
| Piper (VITS-based) | Small ONNX voices; runs in browser / on Pi | Good, slightly more synthetic | MIT / various voice licences | Strong alternative, but Kokoro's prosody and voice variety were clearly better in comparisons, and `kokoro-js` packages the whole pipeline for the browser. |
| Coqui XTTS v2 | Voice-cloning TTS; server/GPU typically | Very good, expressive | Coqui Public Model Licence (non-commercial restrictions on the model) | Too heavy for browsers and licence is not straightforwardly permissive/commercial-friendly. |
| SpeechT5 / MMS-TTS via Transformers.js | Browser-capable ONNX models | Noticeably robotic/monotone in tests | MIT / permissive | Weaker naturalness than Kokoro at similar or larger download sizes. |
| Parler-TTS, Bark, Tortoise | Large autoregressive TTS | Expressive | Permissive in parts, very heavy | Not practical client-side (size and speed), and cloud inference would violate the free/no-backend constraints. |
| Cloud APIs (ElevenLabs, Azure, Google, Amazon Polly, OpenAI TTS) | Remote API | Excellent | Paid / API key / quotas; text leaves the device | Rejected: cost, keys, privacy and the "free forever" requirement. |
| `edge-tts` / unofficial endpoints | Remote service wrappers | Good | Free but unofficial, rate-limited, ToS grey area | Rejected: relies on an undocumented third-party endpoint, breaks the no-third-party-request promise. |
| Web Speech API (`speechSynthesis`) | Built into browsers/OS | Varies from robotic to very good | Free | **Chosen as fallback engine** ("Device voices"): no download, instant start, some voices are network-backed and vary by OS. |

### Why Kokoro-82M

- **Quality per byte.** At 82M parameters it produces prosody that is remarkably close to
  much larger models, and it is the model behind a large number of popular open TTS demos.
- **Preset voice embeddings.** Voices are ~0.5 MB `.bin` files loaded per request, so
  bundling twelve English voices costs about 6 MB total and any voice can be swapped per
  sentence without reloading the model.
- **ONNX distribution and tooling.** `onnx-community/Kokoro-82M-v1.0-ONNX` publishes a
  ready quantized ONNX graph (`onnx/model_quantized.onnx`) plus tokenizer and config, and
  `kokoro-js` wraps the text→phoneme→token→ONNX→24 kHz waveform pipeline for browsers.
- **Licence.** Apache-2.0, compatible with an MIT-licensed open-source front end.

### Quantization and runtime settings

| Decision | Value | Rationale |
| --- | --- | --- |
| dtype | `q8` | `onnx/model_quantized.onnx` is ~92.4 MB versus ~326 MB for fp32; q8 keeps quality very close to full precision while being practical to fetch once over a static host. |
| Runtime | ONNX Runtime Web, **WASM**, `numThreads = 1`, no proxy | Works on plain static hosting without `Cross-Origin-Opener-Policy`/`Cross-Origin-Embedder-Policy` headers (GitHub Pages cannot set them), and avoids SharedArrayBuffer requirements. WebGPU was not made a hard dependency because support and reliability in workers still vary; WASM is the common denominator. |
| Worker | Dedicated module Web Worker | Synthesis never blocks the UI, the avatar animation, or audio playback. |
| Speed | Always synthesize at `speed: 1`, change speed with `audio.playbackRate` + `preservesPitch` | Instant speed changes, no re-synthesis, and pitch is preserved. |
| Chunking | One sentence per synthesis call (over-long sentences split at ≤250 chars, tiny fragments merged) | Streaming starts after the first sentence instead of the whole article; each chunk maps exactly to one sentence for highlighting; memory can be reclaimed per chunk. |
| Caching | Browser Cache API via Transformers.js (`useBrowserCache = true`) + in-memory chunk cache per session | The model downloads once. During playback the next sentence is prefetched, and sentences older than `current − 2` are evicted (blob URLs revoked). |

### Self-hosting the runtime assets

`kokoro-js` requests voice embeddings from hard-coded Hugging Face URLs and the ORT
runtime normally comes from a CDN or a bundler-emitted copy. Voxara instead:

1. downloads the model/tokenizer/config/voices into `public/models/kokoro/` and copies
   `ort-wasm-simd-threaded.jsep.{mjs,wasm}` into `public/ort/` (`scripts/fetch-assets.mjs`);
2. sets `env.allowRemoteModels = false`, `env.localModelPath`, and
   `onnx.wasm.wasmPaths = <site>/ort/` in the worker;
3. patches `worker.fetch` so requests to the Hugging Face Kokoro path are rewritten to the
   local copy and **any other cross-origin request is rejected**;
4. adds a strict production Content-Security-Policy (`connect-src 'self'`, `worker-src
   'self' blob:`, `script-src 'self' 'wasm-unsafe-eval'`, …);
5. strips the redundant hashed ORT WASM file Vite would otherwise emit (the configured
   `/ort/` copy is the one actually fetched), keeping the deployment ~21 MB smaller.

The result is verified by tests: every runtime request is same-origin, the model, voice
and ORT WASM URLs are asserted, and no request ever reaches `huggingface.co`.

## 3. Fallback engine: Web Speech API

Pros: zero download, instant start, broad language coverage through OS voices, and
`SpeechSynthesisUtterance.onboundary` can give real word boundaries for highlighting.
Cons, disclosed in the UI: voice lists load asynchronously and differ per OS/browser;
voice quality is inconsistent; some voices are network-backed (Voxara labels these
`network`); pause/resume behaviour is quirky across browsers (Chrome needs a short delay
between `cancel()` and `speak()`, which `deviceNeedsDelay` handles); Chrome sometimes
drops `onend` on long utterances, so a timer fallback drives highlights and completion.

The engine picker lets users choose either engine at any time. If the neural model fails
to load (offline, blocked storage, unsupported WASM), the error overlay offers **Try
again**, **Use device voices** (carrying the script over), or **Edit script**.

## 4. Avatar and lip-sync evaluation

| Approach | Realism | Cost / risk | Decision |
| --- | --- | --- | --- |
| Photoreal video avatars (e.g. SadTalker, Wav2Lip, LivePortrait) | High | GPU models far too large for browsers; server inference breaks privacy and free hosting; deepfake-adjacent concerns | Rejected |
| 3D talking head (Three.js / TalkingHead.js style with Ready Player Me) | High | Multi-MB 3D assets and morph targets; external character licensing; heavier on low-end phones | Rejected for v1 |
| Pre-rendered sprite/video loops per phoneme | Medium | Large downloads, visible looping, hard to license | Rejected |
| **Original hand-built SVG busts + JS rig** | Stylized, charming | Tiny (inline SVG), fully original and MIT-licensed, crisp at every size, animatable from JS | **Chosen** |

**Rig design (`src/avatars.ts`, `src/rig.ts`)**

- Four characters — Nova (warm storyteller), Atlas (calm narrator), Mira (bright
  presenter), Kai (energetic host) — each with distinct palette, hair, accessories and
  outfit, drawn as layered SVG: head, ears, neck, shoulders, hair, brows, eyes, nose,
  mouth assembly (cavity, teeth, tongue, upper/lower lips), blush and highlights.
- **Lip-sync** reads the 50 fps RMS loudness envelope computed in the worker from the
  exact PCM samples played by the `<audio>` element. The frame's amplitude opens the
  mouth cavity and moves lips, teeth and tongue; the letters of the currently highlighted
  word bias the mouth width and roundness to mimic visemes (wide for E/I, rounded for
  O/U, closed for M/B/P), with light attack/release smoothing so motion looks organic.
- **Idle life**: procedural blinking, breathing, gentle head sway, shoulder motion and a
  subtle pointer-following tilt. Speaking adds stronger head nods and brow raises.
- **Visualizer**: a canvas behind the avatar draws ambient particles and a radial
  spectrum that reacts to the same envelope.
- Limits: this is stylized lip-sync, not phoneme-accurate facial animation. It is
  deliberately documented that way.

## 5. Word highlighting evaluation

| Approach | Accuracy | Cost | Decision |
| --- | --- | --- | --- |
| Forced alignment / phoneme timestamps from the model | Highest | Kokoro's ONNX pipeline used here does not expose per-token timings; adding an aligner means another model download and complexity | Not in v1 |
| Display word timings from `onboundary` | Real word timing | Only available for Device voices; browser-dependent | Used in Device mode (with timer fallback) |
| **Sentence-exact + estimated word pacing** | Sentence boundaries are exact; words advance from a character-weighted timer (punctuation adds pauses) | Free | **Chosen for Neural mode**, disclosed in the UI |

Implementation: the editor is a native `<textarea>` (keeps full accessibility, IME,
selection, undo/redo) layered pixel-perfectly over a mirror `<div>` containing sentence
spans (`.hl-chunk`) and word spans (`.hl-word`). The mirror scrolls in sync with the
textarea; the active sentence is highlighted exactly while its audio plays, its estimated
current word gets a gradient highlight, and the mirror nudges `scrollTop` to keep the
active word visible for long scripts.

## 6. UI/UX and accessibility decisions

- **Single-page editorial design**: hero, studio (stage + editor), cast & voices, trust
  & limits, footer. Self-hosted Manrope (UI) and Instrument Serif italic (display
  accents) keep typography consistent and third-party-free.
- **Themes**: dark is the default "spotlight" look; light ("paper") follows
  `prefers-color-scheme: light` on first visit, then remembers the user's explicit choice
  via a pre-paint script (`public/theme-init.js`) so there is no flash.
- **State machine**: `idle → loading → generating ⇄ playing ⇄ paused → idle | error`,
  reflected on `#stageCard[data-state]`, in the status pill, button disabled states,
  caption and chunk status. This makes UI behaviour deterministic and testable.
- **Accessibility**: semantic landmarks, skip link, visible focus rings, labelled
  controls and sliders with `aria-valuetext`, live status regions (`role="status"`,
  `aria-live`), `role="alert"` field errors, radiogroup semantics with arrow-key
  navigation, 44 px minimum target sizes, `prefers-reduced-motion` handling, and colours
  tuned to meet WCAG AA 4.5:1 contrast in both themes (verified with axe; see the testing
  report).
- **Error handling**: empty / whitespace / non-speakable scripts are rejected inline with
  an alert; long input is capped at 20,000 characters with a counter; non-Latin scripts
  get an informative toast; model load and synthesis failures show a recovery overlay;
  device errors are mapped to human-readable causes; offline/failed fetches never leave
  the UI stuck because every session is guarded by run tokens and `AbortError` handling.

## 7. Hosting

| Option | Verdict |
| --- | --- |
| **GitHub Pages (project site)** | **Chosen.** Free, HTTPS, custom 404 handling not needed, works with `base: '/voxara/'`, no server bills; 1 GB site limit is ample for the ~117 MB build. |
| Vercel / Netlify free tiers | Technically fine, but add an account/vendor dependency and bandwidth caps for no benefit over a static repo. |
| Any static web server | Works as-is: the `dist/` folder is fully self-contained. |

Deployment (gh-pages branch, `.nojekyll`, verification steps) is documented in
[DEPLOYMENT.md](DEPLOYMENT.md).

## 8. Sources

- Kokoro-82M ONNX model card — <https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX>
- Kokoro-82M (hexgrad) — <https://huggingface.co/hexgrad/Kokoro-82M>
- `kokoro-js` — <https://www.npmjs.com/package/kokoro-js> · <https://github.com/hexgrad/kokoro>
- Transformers.js — <https://huggingface.co/docs/transformers.js>
- ONNX Runtime Web — <https://onnxruntime.ai/docs/tutorials/web/>
- Web Speech API — <https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API>
- `Intl.Segmenter` — <https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/Segmenter>
- HTMLMediaElement `preservesPitch` / `playbackRate` — <https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/preservesPitch>
- UC Berkeley IT Accessibility (contrast guidance), WCAG 2.1 AA — <https://www.w3.org/TR/WCAG21/>
