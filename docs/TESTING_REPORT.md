# Testing report

This report describes how Voxara was tested, what passed, what broke and was fixed, what
was measured, and what remains limited. Every result below comes from automated runs or
from manual inspection of the screenshots in [`docs/media/`](media) unless stated
otherwise.

- **Verdict:** **38 / 38 Chromium tests pass** on the final production build (including real
  Kokoro-82M speech), and the real-model smoke test passes on **Firefox** and against the
  **live GitHub Pages deployment**. Headless WebKit on Windows has no audio backend and
  cannot play any HTML audio, so Safari playback is the one item not verified here —
  details and evidence in §6.
- **Live site:** <https://islams19.github.io/voxara/> — verified byte-for-byte against the
  local build and exercised by the smoke test on the deployed files.
- **Last run:** 28 December 2026 (local preview) and 29 December 2026 UTC (live
  deployment).

---

## 1. What was tested

| Requirement | How it is verified |
| --- | --- |
| Any text: short, long, articles, lessons | `ui.spec.ts` (counters, 20,000-char cap, sample chips), `neural.spec.ts` long-script test (14 sentences, 434 words), real-neural first-play test (default 49-word script), `device.spec.ts` |
| Empty / whitespace / unspeakable / over-long / non-Latin input | `ui.spec.ts` rejection and cap tests, `device.spec.ts` non-Latin warning, inline validation in `src/text.ts` |
| Natural neural TTS, multiple voices | Real **Kokoro-82M q8 ONNX** synthesis in a Web Worker on every run of `neural.spec.ts`, `failure.spec.ts` and `smoke.spec.ts`; 12 voices listed/filterable in `ui.spec.ts`; British voice selection (`bf_emma`) and a mid-playback switch to `af_bella` verified against the real model |
| 4 avatars with speaking expressions | `ui.spec.ts` avatar switching (stage, caption, rig re-mount, persistence); `neural.spec.ts` and `smoke.spec.ts` assert mouth-transform frames change while audio plays |
| Lip-sync | Audio-envelope-driven mouth; sampled on the audio clock in the real neural and smoke tests (`mouths.size ≥ 3`) and by frame sampling in device mode |
| Text highlighting while reading | Sentence-exact chunk + estimated word highlight sampled in neural/device/smoke tests; auto-scroll asserted in the 14-sentence long-script test; mirror text parity checked character-for-character |
| Play, Pause, Resume, Stop, Restart | `device.spec.ts` (stub engine) and `neural.spec.ts` (real audio element): button enabled/disabled matrix, audio clock frozen on pause and advancing on resume, restart replays from sentence 1 reusing the cache, stop returns to idle and clears highlights |
| Speed & volume | Sliders update outputs/ARIA/persistence (`ui.spec.ts`); live changes asserted on the real `<audio>` element (`playbackRate`, `preservesPitch`, `volume`) and in the speech stub; restart behaviour at a new speed |
| Progress & time display | Progress width and elapsed/total text checked in neural and smoke tests; resets to `0:00` on stop |
| Error handling | `failure.spec.ts`: aborted model download → error overlay → retry while offline fails cleanly → retry after network returns loads and speaks; "Use device voices" fallback carries the script over. `device.spec.ts`: engine error → friendly message → Try again succeeds; no-device-voices path |
| Privacy | No third-party requests on load, during real synthesis, or in smoke tests; production CSP enforced and violation-free; `localStorage` holds only the 8 preference keys and never the script; blob URLs revoked on stop/finish/restart |
| Light / dark themes | `ui.spec.ts` system-preference detection, toggle, persistence, `theme-color`; axe in both themes; screenshot review in both themes |
| Responsive layout | `ui.spec.ts` at 360×800, 390×844, 768×1024, 1024×768, 1440×900, 1920×1080: no horizontal overflow, tap targets ≥ 44 px, layout mode (stacked/side-by-side), editor/sliders visible; mobile interaction test |
| Accessibility | axe-core (WCAG 2.0/2.1 A + AA + best-practice) in light and dark; skip link, landmarks, live regions; keyboard operation of radios, filters, sliders, shortcuts; manual contrast tuning |
| Performance | Cold/warm load metrics, first-play timing, chunk prefetch/eviction counters, session-cache restart timing, long-script memory bound |
| Cross-browser | Chromium runs the full 38-test suite; Firefox runs the real-model smoke test (local preview and live deployment) and passes; WebKit loads the page but headless WebKit on Windows has no audio backend, so its playback is documented as unverified (§6) |

---

## 2. Environment & tooling

| Item | Version / value |
| --- | --- |
| OS | Windows 11 (win32 x64) |
| Node / npm | v24.19.0 / 11.17.0 |
| Build | Vite 8.4.6, TypeScript 7.1.2 (`tsc --noEmit` clean) |
| Test runner | Playwright 1.66.1 (`@playwright/test`), Chromium 1260, Firefox 162.0.1 (build 1589), WebKit 27.2 (build 2413), all headless |
| Accessibility | `@axe-core/playwright` 4.14.1 (axe-core 4.14.1), tags `wcag2a wcag2aa wcag21a wcag21aa best-practice` |
| App under test | Production build (`npm run build` → `dist/`) served by `vite preview` at `http://localhost:4173/voxara/`, or the live GitHub Pages URL via `VOXARA_URL` |
| Test location | `tests/` — 5 spec files, 38 tests for Chromium (+ the one smoke test re-run on Firefox and WebKit) |

The app is built to be testable: `#stageCard[data-state]` exposes the state machine
(`idle · loading · generating · playing · paused · error`), status/caption/chunk text have
stable IDs, the audio element is `#voxaraAudio`, and a silent data-URL WAV is used to
unlock audio without needing a real sound device in headless browsers.

### Test doubles (and why)

- **`tests/fake-speech.ts`** — a deterministic `speechSynthesis` stand-in used only by
  `device.spec.ts`. Headless browsers expose the API but report zero voices and never fire
  events, so device-mode logic (voice sorting, boundary-driven highlighting, pause/resume,
  cancellation, error mapping, the 1.56× rate clamp) is exercised against a virtual clock
  that reproduces start/boundary/end/error events. It replaces `SpeechSynthesisUtterance`
  as well as `speechSynthesis` because Chromium's native utterance rejects plain-object
  voices.
- **Blob tracker** (`installBlobTracker` in `tests/helpers.ts`) — wraps
  `URL.createObjectURL` / `revokeObjectURL` to count created, revoked and live audio
  buffers, which is how memory release is asserted.
- **Neural synthesis is never stubbed.** Every neural test downloads the real
  `model_quantized.onnx`, the real voice embeddings and the real ONNX Runtime Web WASM
  from the preview server and synthesizes real speech. Only the network-failure test
  aborts the model request on purpose (and then lets it succeed).

---

## 3. Test suites

### 3.1 `tests/ui.spec.ts` — landing, preferences, editor, accessibility, layout (21 tests)

| Group | Tests |
| --- | --- |
| Landing state & content | Complete idle rendering (title, status, badge, caption, transport disabled matrix, 4 avatars, 12 voices, rig mounted, default script and counters, empty `localStorage`, zero third-party requests, no model/ORT fetch before Play); production CSP present, strict and violation-free, markup audit finds no inline scripts, `on*` handlers or `javascript:` URLs |
| Theme | Follows a dark system preference, toggles and persists, updates `theme-color`, survives reload, stores only the eight preference keys (never the script); honours a light system preference |
| Avatar & voice selection | Switching Nova → Atlas → Mira → Kai updates plate, caption, paired voice, persists and survives reload; voice picker selection, accent filters (British 3 / American 9) replacing an out-of-filter selection, persistence; arrow-key radio navigation; engine switch swaps voice library ↔ device panel, updates badge/note, persists |
| Script editor | Empty, whitespace-only and emoji/punctuation scripts rejected with visible `role="alert"` messages and `aria-invalid`, without loading the model; typing clears the error and updates counters/estimate; ~28,800-char paste is capped at 20,000 with accurate word/char counts; sample chips load all four samples, follow edits and clear; `Ctrl+Enter` validates, `Esc` is inert while idle |
| Slider controls | Speed 0.5–1.75× and volume 0–100 update outputs, `aria-valuetext`, icons, idle estimate and persistence |
| Accessibility | axe in light and dark themes (no serious/critical violations); skip link is first tab stop and jumps to `#studio`; landmarks, single `h1`, live regions and progressbar roles |
| Responsive layout | Six viewports (360×800, 390×844, 768×1024, 1024×768, 1440×900, 1920×1080): no horizontal overflow, stacked below 900 px / side-by-side above, transport buttons ≥ 44 px and on-screen, editor and sliders visible; mobile interactive flow (avatar, British filter, voice, engine switch, typing) |

### 3.2 `tests/device.spec.ts` — Web Speech API engine with the deterministic stub (6 tests)

- Lists device voices with English first and network voices labelled, remembers the
  selection across reloads.
- Full playback: word-boundary-driven highlighting stays within the active sentence,
  Pause freezes highlighted words and progress, Resume continues, Restart returns to
  sentence 1, Stop returns to idle and clears highlights.
- Speed (1.5× then 0.75×), volume (0.4 then 0.6) and voice changes reach the following
  utterances with the expected `rate`, `volume` and voice values, then the script finishes
  naturally.
- Engine error (`synthesis-failed`) shows a friendly message; **Try again** recovers.
- A Hindi script with no matching voice shows the non-Latin warning toast but still plays.
- With zero installed voices the panel explains the situation.

### 3.3 `tests/failure.spec.ts` — real model failures (2 tests)

- **Download failure & recovery:** the first request for `model_quantized.onnx` is
  aborted → the loader closes, the error overlay explains what happened, retry while the
  request is still blocked fails cleanly again (no stuck spinner), then the network is
  restored and **Try again** downloads the real model and plays real audio.
- **Fallback to device voices:** after a model failure, **Use device voices** switches the
  engine, clears the error, keeps the script, and speaks with a (stubbed) system voice.

### 3.4 `tests/neural.spec.ts` — real Kokoro-82M, serial on one page (8 tests)

Tests share a single page so the ~110 MB first-play download and WASM warm-up happen once
and later tests exercise the warm path.

1. **First play downloads from this site, then speaks** — loader ring/bar stay in sync
   (80%/80%), the model, `af_heart.bin` and `ort-wasm-simd-threaded.jsep.wasm` come from
   the site origin and **no request leaves the origin**; real audio plays with zero
   console errors; caption shows the sentence; sampled mouth transforms, words and
   progress all advance on the audio clock.
2. **Pause / resume / Ctrl+Enter** — pause freezes `audio.currentTime`, progress and the
   status label; Resume and `Ctrl+Enter` continue from the same position; `Ctrl+Enter`
   pauses again; `Esc` stops back to idle.
3. **Speed and volume live** — changing speed mid-playback updates `playbackRate` and
   `preservesPitch = true` without re-synthesizing, volume follows the slider, both
   persist.
4. **Restart reuses the cache** — Restart returns to sentence 1 and starts playing again
   from cached audio in under 5 s with no new model download.
5. **Voice change mid-playback** — selecting Bella (British) lets the current sentence
   finish, then requests `af_bella.bin`, shows `Sentence 2 of 5` with the new voice badge
   and continues without restarting the session.
6. **Stop releases everything** — Stop cancels playback, clears all highlight spans, and
   every blob URL created in the session is revoked.
7. **Second play skips the loader** — a fresh Play of the 5-sentence default script starts
   without the loader, plays to the natural end (`Finished — press Play to hear it
   again`), releases all blobs and clears highlights; a further Play → `Escape` returns to
   idle with zero live blobs.
8. **Long script (14 sentences, 434 words)** — sentence-by-sentence playback advances;
   once the highlight passes the visible area the textarea scrolls itself, the mirror
   stays pixel-synced (`scrollTop` equal) and the active word stays inside the editor
   viewport; older chunks are evicted (created ≥ 8, revoked ≥ 4, live ≤ 5) so memory stays
   bounded; Stop clears highlights, resets the clock and releases every blob; zero console
   or page errors.

### 3.5 `tests/smoke.spec.ts` — cross-browser & deployment (1 test × 3 engines)

Loads the site, sets a one-sentence script, clicks Play, waits for the real local model
to load and speak, samples lip-sync transforms, active words, progress and the audio clock
together, checks the blob source and duration, lets the sentence finish naturally, and
asserts final cleanup, zero console/page errors and **only same-origin requests**. It is
run on Chromium, Firefox and WebKit against the local preview, and on Chromium and Firefox
against `https://islams19.github.io/voxara/` via `VOXARA_URL` (see §6 for the WebKit
result).

---

## 4. Final results

All 38 tests of the Chromium project were run in one pass against the final production
build (`npm run build` → `vite preview` at `http://localhost:4173/voxara/`), 5 workers,
retries 0:

| Suite | Tests | Passed | Failed | Skipped | Sum of test durations |
| --- | ---: | ---: | ---: | ---: | ---: |
| `ui.spec.ts` — landing, theme, avatars/voices, editor, sliders, accessibility, 6 viewports + mobile flow | 21 | 21 | 0 | 0 | 71.8 s |
| `device.spec.ts` — Web Speech API engine against the deterministic stub | 6 | 6 | 0 | 0 | 47.7 s |
| `failure.spec.ts` — real model download failure, retry, device fallback | 2 | 2 | 0 | 0 | 55.1 s |
| `neural.spec.ts` — real Kokoro-82M + ONNX Runtime, serial on one page | 8 | 8 | 0 | 0 | 548.9 s |
| `smoke.spec.ts` — real model load → speech → cleanup (Chromium) | 1 | 1 | 0 | 0 | 72.9 s |
| **Total** | **38** | **38** | **0** | **0** | **796 s** (wall clock **9 min 13 s**) |

- **0 failed, 0 skipped, 0 flaky, 0 retries.** Machine-readable output is written to
  `test-results/results.json`, the HTML report to `playwright-report/`.
- The 8 neural tests share one page and one loaded model, so they account for 9.1 of the
  9.2 minutes: first play 58.6 s (includes the local ~110 MB download and WASM warm-up),
  pause/resume 44.0 s, speed/volume 7.3 s, restart 0.34 s (cache hit), voice change 32.9 s,
  stop 0.40 s, second play to natural finish 48.5 s, 14-sentence long script 5.9 min
  (software WASM synthesis of all 14 sentences, auto-scroll, eviction, cleanup).
- The run-to-run differences come from CPU contention, not app latency: when the
  long-script test was run on its own it finished in 4.1 min, and first play took ~54 s.
- One earlier full run had a single failure: the first-play sampler expected ≥ 12 animation
  frames and received 11 while four other workers competed for the CPU. That was a
  test-harness threshold that was too tight (see §5.8); it was corrected and the complete
  suite above is the re-run on the final build.

---

## 5. Detailed findings

### 5.1 Real neural speech, playback and caching

- Headless Chromium runs single-threaded WebAssembly on CPU only, so synthesis is slower
  than real time there (roughly 5–15 s to synthesize a sentence that then plays for 3–12
  s). The UI stays responsive: synthesis runs in a worker, the avatar keeps animating, and
  the state alternates `playing ↔ generating` while the next sentence renders. On real
  hardware with a GPU-class CPU, synthesis is much faster than playback, so the prefetch
  keeps playback continuous.
- Because of that gap, tests wait on the visible state machine and on the **audio clock**,
  never on wall-clock frame counts.
- `preservesPitch` stays `true` at every speed, so 0.5×–1.75× does not chipmunk the voice.
- Second play and Restart on a finished session use in-memory blob URLs; the session
  cache keeps the current, previous and prefetched sentences (≤ 5 live buffers were
  observed in the 14-sentence test) and revokes everything else.
- The model and ONNX Runtime are cached by the browser (Cache API), so a warm visit skips
  the loader. The loader ring only reads 100 % when every transfer has actually completed.

### 5.2 Lip-sync and highlighting

- **Lip-sync** is driven by a 50 fps RMS envelope computed from the exact PCM samples the
  `<audio>` element plays, so it stays aligned even when the audio clock stalls. The tests
  assert that the mouth's computed transform changes across at least three distinct states
  during real speech; the screenshots show the open mouth and spectrum halo while
  speaking. This is stylised lip-sync, not phoneme recognition — stated on the site.
- **Highlighting**: sentence spans are exact by construction (one chunk = one synthesis
  call). Word timing inside a sentence is estimated from character weight and punctuation;
  the site and README say so. The long-script test proves the mirror text equals the
  textarea value and that auto-scrolling keeps the active word visible. In device mode,
  real `boundary` events drive the words (or a timer fallback when a browser does not
  emit them).

### 5.3 Input edge cases

| Input | Behaviour | Verified by |
| --- | --- | --- |
| Empty / whitespace only | Inline alert "Your script is empty…", `aria-invalid`, no model request, focus returns to the editor | `ui.spec.ts` |
| Only emoji / punctuation | Inline alert "No speakable words found…" | `ui.spec.ts` |
| Very long paste (~28.8k chars) | Truncated at 20,000; counters reflect the stored value | `ui.spec.ts` |
| 14-sentence article-style script | Segmented with `Intl.Segmenter`; ≥ 14 chunks; bounded memory; auto-scroll | `neural.spec.ts` |
| Sentences > 250 characters | Split on clause boundaries (unit logic in `src/text.ts`, exercised by the article sample) | sample chips + manual |
| Non-Latin script | Spoken, with an informational toast suggesting Device voices for other languages | `device.spec.ts` |
| Model download blocked | Error overlay with Try again / Use device voices; recovers when network returns | `failure.spec.ts` |
| Engine error mid-run | Friendly message + Try again | `device.spec.ts` (stub), `failure.spec.ts` (real) |
| No device voices installed | Panel + overlay explain and point to Neural AI | `device.spec.ts` |

### 5.4 Accessibility

- **axe-core 4.14.1** (WCAG 2.0/2.1 A + AA + best-practice) reports **0 violations** on
  the idle studio in dark and light themes at desktop (1440×900) and mobile (390×844)
  viewports (44 rule groups pass). Two rule groups are reported as *incomplete* (manual
  review): `aria-prohibited-attr` — fixed (now only groups carry labels); and
  `color-contrast` on elements whose background comes from gradients, pseudo-elements or
  SVG/canvas layers, which axe cannot compute. Those colours were checked by hand against
  the nearest solid surface and the palette was tuned until every text token clears 4.5:1
  in both themes.
- **Contrast fixes made during testing** (all found by axe): light-theme `--faint` was
  3.16:1 → `#68637e`; `.local-chip` was 2.68:1; light `--mint`/`--gold`/`--danger` and
  text on their tints were deepened to `#086456`, `#7a5200`, `#c22c45`; dark `--faint`
  raised from `#757b9d` to `#848aac`; toast icon colours were hard-coded for the dark toast
  surface in both themes.
- **Semantics:** one `h1`, header/nav/main/footer landmarks, skip link as first tab stop,
  `role="status"` for the live status pill and toast, `role="alert"` for field errors,
  `role="progressbar"` with values for the loader and reading progress, radio groups for
  avatars/voices/engine with arrow-key support, labelled sliders with `aria-valuetext`,
  visible focus rings, `prefers-reduced-motion` disabling non-essential animation.
- **Keyboard:** Tab through every control; arrow keys in radio groups; `Ctrl/⌘+Enter`
  play/pause; `Esc` stops playback or dismisses transient UI.

### 5.5 Responsive & visual review

Screenshots in `docs/media/` cover desktop dark/light (idle, playing, paused, cast) and
mobile dark/light. Six viewports are asserted in `ui.spec.ts`. Visual review found and
fixed:

- The sticky header was too translucent (72–78 %), letting scrolled page text ghost
  behind the brand and nav in both themes → the sticky header now uses a fully opaque
  theme background (`--header-bg`).
- Phone-width voice cards truncated their description mid-word ("American · Female …") →
  the meta line now wraps to a second line on ≤ 620 px screens, showing accent, gender and
  mood in full.
- The phone layout stacks the stage above the editor, keeps all five transport buttons
  ≥ 44 px, and shows the full transport, progress and sliders without horizontal
  scrolling.

### 5.6 Performance measurements

Measured on the production build served locally (Chromium headless, software WASM, no
GPU); values are from `docs/media/metrics.json`. Real phones/desktops will differ.

| Metric | Value |
| --- | --- |
| Initial transfer | HTML ~9 KB gzip + **~90 KB** in 6 sub-resource requests (JS 24 KB, CSS 13 KB gzip; fonts 52 KB) |
| `DOMContentLoaded` / `load` | ~110 ms / ~160 ms |
| Model/ORT requested on page load? | **No** — fetched only when Play is pressed in Neural mode |
| Cold first Play (download ~110 MB from localhost + WASM init + first sentence) | **~12 s** |
| Warm Play (model cached, tests 2–7 start instantly) | Loader skipped; first audio in a few seconds under software WASM, faster on real CPUs |
| Restart from session cache | < 5 s asserted (blob already in memory) |
| Live speed change | Instant (playbackRate only, no synthesis) |
| 14-sentence script | 14 blob URLs created; ≥ 4 older ones revoked; ≤ 5 live at any time |
| Build output | `dist/` 117.4 MB, 33 files (model 88 MB, ORT WASM 21 MB, 12 voices 6 MB, app JS 72 KB, CSS 47 KB, worker bundle 2.2 MB) |

Memory: each synthesized sentence lives only as a blob URL plus its 50 fps envelope
(~4 KB per second of audio). Eviction keeps at most the current, previous and prefetched
sentence, and everything is revoked on stop/finish. The model itself is held once by ONNX
Runtime / Cache API.

### 5.7 Security & privacy review

| Check | Result |
| --- | --- |
| Production CSP | `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob: data:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'` — no `unsafe-inline`, no `unsafe-eval` |
| CSP violations while loading and synthesizing | none logged |
| Inline scripts / `on*` handlers / `javascript:` URLs | none (markup audit in `ui.spec.ts`) |
| Third-party requests (load, first play, voice change, failure recovery, smoke) | none — every request is same-origin |
| Worker fetch guard | rewrites the Hugging Face Kokoro paths to the local copy and rejects any other cross-origin request |
| Script text in storage | never written; `localStorage` contains only `theme, avatar, voice, engine, speed, volume, filter, deviceVoice` under `voxara.prefs.v1` |
| Script text in the DOM | rendered through `textContent` only (mirror spans), so markup in the script is shown literally, never executed |
| Audio buffers | blob URLs revoked on stop, finish, error, restart-from-new-voice and edit |
| Secrets / analytics / cookies | none in the repository or the runtime |
| External links | `rel="noopener noreferrer"` and `target="_blank"` |

### 5.8 Bugs found and fixed during testing

| # | Bug | How it showed up | Fix |
| --- | --- | --- | --- |
| 1 | CSP blocked Vite's inlined font subsets (`data:` URLs) | Fonts fell back, CSP console errors in production build | `font-src 'self' data:` |
| 2 | Vite emitted a second, unused 21 MB ORT WASM file | Deployment 21 MB larger; confusing asset list | build plugin removes the redundant `assets/ort-wasm-*.wasm` |
| 3 | Loader progress ran to 100 % before the download finished | Static hosts serve gzip/chunked responses without `Content-Length`, so Transformers.js reported `total = loaded`; finishing small files first also inflated the percentage | worker keeps an exact byte manifest of every model/voice file as the fixed denominator and reserves 100 % for the moment the engine has really finished loading |
| 4 | Loader reappeared on later plays | `modelReady` not remembered after first load | `modelReady` flag set on first synthesis, loader skipped afterwards |
| 5 | Device mode with an empty voice list did nothing on Play | No feedback when voices arrive late or never | "Looking for device voices…" state with a bounded wait, then a clear overlay pointing to Neural AI |
| 6 | Light-theme contrast failures (`.local-chip` 2.68:1, footer `--faint` 3.16:1, `--mint`/`--gold`/`--danger` text and text on their tints below 4.5:1) | axe `color-contrast` (serious) | light tokens darkened (`--faint #68637e`, `--mint #086456`, `--gold #7a5200`, `--danger #c22c45`, chip colours adjusted); axe re-run clean |
| 7 | Dark-theme `--faint` (`#757b9d`) fell to ~4.3–4.5:1 on raised card surfaces | axe `color-contrast` | lightened to `#848aac` (≈5.3:1 on cards, 5.7:1 on the page background) |
| 8 | Toast icon colour hard-coded for one theme | axe `color-contrast` on tinted toast | fixed icon colours for the dark toast surface |
| 9 | Header brand link's `aria-label` did not contain its visible text | axe `label-content-name-mismatch` | removed the redundant label on the header brand; footer link label updated to include "Voxara" |
| 10 | `aria-label` on a plain `<div>` (`.sample-row`) | axe `aria-prohibited-attr` | turned into a labelled `role="group"` |
| 11 | Sticky header too transparent | Visual review: scrolled text ghosted behind brand/nav | raised header background opacity in both themes |
| 12 | Phone voice cards cut off their description | Visual review at 390 px | meta line wraps on small screens |
| 13 | First-play size copy understated the download (said 88 MB; the ONNX Runtime WASM adds 21 MB) | Review against actual asset sizes | copy now says ~110 MB (88 MB model + 21 MB speech runtime + ~0.5 MB voice) in the loader, trust section, README and docs |

Test-side issues found and corrected along the way (not app bugs):

- The speech stub had to replace `SpeechSynthesisUtterance` entirely (Chromium's native
  utterance rejects plain-object voices); device tests sample highlights atomically to
  avoid sentence-boundary races and use a slower virtual clock under CPU contention.
- The theme test waits for the 350 ms colour cross-fade before running axe.
- Lip-sync and auto-scroll sampling were moved onto the audio clock (and the long-script
  scroll check now waits for the first sentence whose active word actually leaves the
  visible editor area, sentence 8 of 14) so slow headless frame rates do not cause
  flakiness.
- The first-play sampler's minimum frame count (12) was too tight under 5-worker
  contention — one full run sampled 11 frames at ~6 fps and failed. The floor is now 6
  while the audio-clock coverage (> 1.2 s of a < 2 s sentence), ≥ 3 distinct words, ≥ 3
  mouth shapes/cavity heights and ≥ 2 head poses still prove animation; the re-run passed
  38/38.
- The smoke test navigated to `/`, which resolves to the domain root
  (`https://islams19.github.io/`) when `VOXARA_URL` points at a project sub-path, instead
  of `/voxara/`. It now navigates to `./` relative to `baseURL`; the first live attempt
  correctly failed with GitHub's "Site not found" page, and the fixed test passed on both
  Chromium and Firefox (see §6).

### 5.9 Known limitations (not defects)

- **Neural voices are English only** (9 US + 3 UK). Other languages rely on Device voices
  and the operating system's voices; the UI warns about this.
- **Lip-sync is envelope + viseme-shaped, not phoneme-accurate.** It tracks loudness and
  the current word's letters; it does not run a phoneme recogniser.
- **Word highlighting inside a sentence is approximate** (sentence boundaries are exact).
- **First play needs ~110 MB and WebAssembly.** Phones with little RAM or very old
  browsers may prefer Device voices.
- **Device voices depend on the OS/browser.** Headless test browsers have no real voices,
  so that engine is verified against the deterministic stub; real-device voices were
  checked manually. Some system voices are network-backed (marked `network` in the picker).
- **Device-mode speed** applies from the next sentence in the stub design and real
  browsers vary on pause/resume behaviour.
- **Cross-browser coverage** is intentionally split: the full feature suite runs on
  Chromium; Firefox passes the real-model smoke test against both the local build and the
  live site; WebKit could not be verified because Playwright's headless WebKit on Windows
  has no audio backend (it rejects even a generated 0.3 s WAV with `NotSupportedError` and
  has no `AudioContext`). Real Safari on macOS/iOS is therefore untested. Manual visual
  checks were done in Chromium. See §6 for the exact results and evidence.
- **Performance** was measured on a headless software-WASM test machine; real-hardware
  timings are faster and were not benchmarked across devices.

---

## 6. Cross-browser & live deployment results

### 6.1 Local production build (headless, Windows)

| Engine | Scope | Result |
| --- | --- | --- |
| Chromium 1260 (Playwright 1.66.1) | Full suite, 38 tests | **38 / 38 passed** — 9 min 13 s, 5 workers, 0 retries |
| Chromium 1260 | `smoke.spec.ts` (inside the full run) | passed in 72.9 s — real model download + speech, lip-sync (≥ 3 mouth shapes), ≥ 3 highlighted words, progress, natural finish, blob cleanup, zero console/page errors, same-origin only |
| Firefox 162.0.1 | `smoke.spec.ts` against the local preview | **passed** — all of the above assertions, real Kokoro-82M speech; passed both alongside WebKit (3.1 min) and on the final test file together with Chromium (`2 passed (1.2m)`) |
| WebKit 27.2 | `smoke.spec.ts` against the local preview | **cannot play audio in this environment** — see below |

After the navigation fix described in §5.8 (the only test change made after the full
38-test run), `npx playwright test tests/smoke.spec.ts --project=chromium
--project=firefox` against the local preview reported **2 passed (1.2 m)**.

**WebKit / Safari.** In Playwright's headless WebKit 27.2 on Windows the page itself loads,
renders and reports itself ready, but the browser cannot start playback of *any* audio. A
probe against the same build showed that `audio.play()` rejects with `NotSupportedError`
(`readyState 0`, `networkState 3`) even for a freshly synthesised 0.3 s 16-bit PCM WAV
served from a `blob:` URL or a `data:` URL, `window.AudioContext` is `undefined`, and
`canPlayType('audio/wav')` nevertheless claims `probably`. The smoke test therefore stops
at `waitForPlaying` (the app shows its normal error overlay instead of hanging). This is a
known limitation of Playwright's WebKit build on Windows/Linux, which is shipped without
an audio backend; it is not something the page can work around, and the neural pipeline
itself is identical to the one Firefox and Chromium exercise end to end. **Real Safari on
macOS/iOS was not verified** and is the first manual check recommended for anyone who
needs Safari support.

### 6.2 Live deployment (GitHub Pages)

Site: <https://islams19.github.io/voxara/> · repository:
<https://github.com/islams19/voxara> (`main` = source, `gh-pages` = the contents of
`dist/` plus `.nojekyll`).

| Check | Result |
| --- | --- |
| Pages build | `built` (updated 2026-12-29T03:19:34Z); live `index.html` SHA-256 is identical to the local `dist/index.html` |
| `GET /voxara/` | 200, 33,077 bytes HTML, CSP meta present (`script-src 'self' 'wasm-unsafe-eval'`, no `unsafe-inline`/`unsafe-eval`), `og:image` meta present, "~110 MB" first-play copy present |
| `models/kokoro/onnx/model_quantized.onnx` | 200, `Content-Length: 92361116` (88.1 MB) |
| `ort/ort-wasm-simd-threaded.jsep.wasm` | 200, `application/wasm`, `Content-Length: 21596019` |
| `ort/ort-wasm-simd-threaded.jsep.mjs` | 200, `text/javascript`, 44,484 bytes |
| `models/kokoro/voices/af_heart.bin` | 200, 522,240 bytes |
| `models/kokoro/config.json` / `theme-init.js` / `og-image.png` | 200 / 200 / 200 (`image/png`, 381,834 bytes — identical to local `dist/og-image.png`) |
| `smoke.spec.ts` on the live URL, **Chromium** | **passed** |
| `smoke.spec.ts` on the live URL, **Firefox** | **passed** |

`VOXARA_URL=https://islams19.github.io/voxara/ npx playwright test tests/smoke.spec.ts
--project=chromium --project=firefox` → **2 passed (53.5 s)** with fresh browser profiles,
so each engine really downloaded the model, voice and ONNX Runtime WASM from GitHub Pages
over the public internet, synthesized a sentence, played it, sampled lip-sync transforms,
highlighted at least three words, advanced progress, reached the natural "Finished" state,
released every blob URL, and logged zero console errors, zero page errors and zero
third-party requests. (WebKit was not run against the live URL because of the environment
limitation in §6.1.)

Note: GitHub accepts the 88 MB model file on `gh-pages` but prints its standard warning
that files over 50 MB are above the *recommended* size (the hard limit is 100 MB). If the
model ever needs replacing, `git push --force` of a fresh `gh-pages` commit from `dist/`
handles it; see [docs/DEPLOYMENT.md](DEPLOYMENT.md).

---

## 7. How to reproduce

```bash
npm install
npx playwright install chromium firefox webkit
npm run build

# Full Chromium suite against the local production preview
npx playwright test --project=chromium

# Fast subset (skips the real-model tests)
npx playwright test --project=chromium --grep-invert "first play|long script"

# Cross-browser smoke against the live site (Chromium + Firefox; see §6 for WebKit)
VOXARA_URL=https://islams19.github.io/voxara/ npx playwright test tests/smoke.spec.ts --project=chromium --project=firefox
```

Reports are written to `test-results/results.json` (machine-readable),
`playwright-report/` (HTML, `npx playwright show-report`) and `test-results/artifacts/`
(traces and screenshots on failure). Traces can be opened with
`npx playwright show-trace <trace.zip>`.

Notes:

- The real-neural tests are slow by nature under headless software WebAssembly (the
  14-sentence long-script test alone allows up to 7 minutes). They run serially in one
  worker on a shared page to reuse the loaded model.
- Firefox and WebKit only run `tests/smoke.spec.ts` (see `playwright.config.ts`
  `projects[].testMatch`).
- The screenshots in `docs/media/`, `public/og-image.png` and `docs/media/metrics.json`
  were captured with one-off Playwright helper scripts (real preview build, real neural
  synthesis for the playing shot). Those helpers were development tools and are not part
  of the repository or the test suite.
