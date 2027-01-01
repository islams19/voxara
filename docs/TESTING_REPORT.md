# Testing report

This report describes how Voxara — the speaking-avatar studio **and** the Research Paper
Reader — was tested, what passed, what broke and was fixed, what was measured, and what
remains limited. Every result below comes from automated runs or from manual inspection of
the screenshots in [`docs/media/`](media) unless stated otherwise.

- **Verdict:** **73 / 73 Chromium tests pass** on the final production build (including
  real Kokoro-82M speech and real PDF.js extraction), the cross-browser smoke suite
  (studio speech + reader rendering) passes on **Firefox**, and the reader render smoke
  passes on **WebKit**. Headless WebKit on Windows has no audio backend and cannot play any
  HTML audio, so Safari *audio* playback remains the one item not verified here — details
  and evidence in §6.
- **Live site:** <https://islams19.github.io/voxara/> — key files (HTML, app assets,
  PDF.js runtime/samples, model and ORT WASM) verified byte-for-byte against the local
  build and exercised by the smoke tests on the deployed files.
- **Last run:** 1 January 2027 (local preview and live GitHub Pages deployment). A
  hiring-manager / technical walkthrough of the implementation lives in
  [`docs/CODE_WALKTHROUGH.md`](CODE_WALKTHROUGH.md) and is linked from the site footer.

---

## 1. What was tested

### Studio (existing features)

| Requirement | How it is verified |
| --- | --- |
| Any text: short, long, articles, lessons | `ui.spec.ts` (counters, 20,000-char cap, sample chips), `neural.spec.ts` long-script test (14 sentences, 434 words), real-neural first-play test (default 49-word script), `device.spec.ts` |
| Empty / whitespace / unspeakable / over-long / non-Latin input | `ui.spec.ts` rejection and cap tests, `device.spec.ts` non-Latin warning, inline validation in `src/text.ts` |
| Natural neural TTS, multiple voices | Real **Kokoro-82M q8 ONNX** synthesis in a Web Worker on every run of `neural.spec.ts`, `failure.spec.ts`, `smoke.spec.ts` and the reader's neural test; 12 voices listed/filterable in `ui.spec.ts`; British voice selection (`bf_emma`) and a mid-playback switch to `af_bella` verified against the real model |
| 4 avatars with speaking expressions | `ui.spec.ts` avatar switching (stage, caption, rig re-mount, persistence); `neural.spec.ts` and `smoke.spec.ts` assert mouth-transform frames change while audio plays |
| Lip-sync | Audio-envelope-driven mouth; sampled on the audio clock in the real neural and smoke tests (`mouths.size ≥ 3`) and by frame sampling in device mode |
| Text highlighting while reading | Sentence-exact chunk + estimated word highlight sampled in neural/device/smoke tests; auto-scroll asserted in the 14-sentence long-script test; mirror text parity checked character-for-character |
| Play, Pause, Resume, Stop, Restart | `device.spec.ts` (stub engine) and `neural.spec.ts` (real audio element): button enabled/disabled matrix, audio clock frozen on pause and advancing on resume, restart replays from sentence 1 reusing the cache, stop returns to idle and clears highlights |
| Speed & volume | Sliders update outputs/ARIA/persistence (`ui.spec.ts`); live changes asserted on the real `<audio>` element (`playbackRate`, `preservesPitch`, `volume`) and in the speech stub; restart behaviour at a new speed |
| Progress & time display | Progress width and elapsed/total text checked in neural and smoke tests; resets to `0:00` on stop |
| Error handling | `failure.spec.ts`: aborted model download → error overlay → retry while offline fails cleanly → retry after network returns loads and speaks; "Use device voices" fallback carries the script over. `device.spec.ts`: engine error → friendly message → Try again succeeds; no-device-voices path |
| Privacy | No third-party requests on load, during real synthesis, during PDF loading/reading or in smoke tests; production CSP enforced and violation-free; `localStorage` holds only the 8 studio preference keys until a paper is opened, and only lightweight metadata afterwards; blob URLs revoked on stop/finish/restart |
| Light / dark themes | `ui.spec.ts` system-preference detection, toggle, persistence, `theme-color`; axe in both themes; screenshot review in both themes |
| Responsive layout | `ui.spec.ts` at 360×800, 390×844, 768×1024, 1024×768, 1440×900, 1920×1080: no horizontal overflow, tap targets ≥ 44 px, layout mode (stacked/side-by-side), editor/sliders visible; mobile interaction test |
| Accessibility | axe-core (WCAG 2.0/2.1 A + AA + best-practice) in light and dark; skip link, landmarks, live regions; keyboard operation of radios, filters, sliders, shortcuts; manual contrast tuning |

### Research Paper Reader (new feature)

| Requirement | How it is verified |
| --- | --- |
| Read the actual paper aloud sentence by sentence / page by page | `reader.spec.ts`: fixture papers are generated with known sentence text; the transcript and speech calls are asserted to match the paper exactly, in order, without repeats or skipped sentences (`two-column.pdf`: 29 sentences, 398 words; `single-column.pdf`: 34 sentences, 277 words) |
| Single- vs double-column detection and human reading order | `reader-plan.spec.ts` unit tests (12 two-column/single-column engine tests) + `reader.spec.ts`: spanning front matter → left column top-to-bottom → right column top-to-bottom → spanning footnotes → next page; shuffled PDF fragment order yields the identical plan |
| Titles, abstracts, headings, paragraphs, equations, tables, conclusions | `reader-plan.spec.ts` classification tests; `reader.spec.ts` checks outline sections (`Abstract`, `Index Terms`, `I. INTRODUCTION`, `II. RELATED WORK`), equation `R = T + b (1)`, table caption/header/rows, footnote text and typed transcript badges for the single-column paper; sample papers have structured titles/abstracts/sections |
| Paragraphs/sentences continuing across columns or pages | Stitching tests in `reader-plan.spec.ts` (including provenance rectangles on both columns and pages) and `reader.spec.ts` (cross-column sentence is one unit with 3 highlight rects spanning left and right columns; cross-page sentence is one unit and the continuation does not start a new paragraph) |
| No wrong order, repeats or skipped content | Every fixture unit text is unique and compared against the expected list/ordering; cross-column and cross-page assertions; scrambled-fragment determinism test |
| Play / pause / resume / stop / restart | `reader.spec.ts` "plays sentence by sentence…", "finishes naturally…", "pause, resume, stop, restart and keyboard shortcuts…" using the deterministic fake Web Speech engine, plus the real-neural reader test (`playbackRate`, blob cleanup, 100 % finish) |
| Speed 0.5×–3× | `reader.spec.ts`: slider min/max/label/`aria-valuetext`, live rate 2.5×/3×/0.5× delivered to device utterances, out-of-range input clamped to 3×, studio speed remains 1.0× and capped at 1.75×; real neural audio `playbackRate` changes live to 2× |
| Skip forward/backward by sentence or paragraph | `reader.spec.ts`: idle skips move the cursor without speaking; while playing skips keep speaking from the new position; paragraph starts verified against the expected block-start list; boundary disabling at start/end |
| Start from selected page or section; click sentence/paragraph on the PDF | `reader.spec.ts`: outline section starts at `II. RELATED WORK` (unit 22, page 2); Read-from-page starts at page 1 unit 0 / page 2 unit 19; transcript click starts playback; click hit-testing on the PDF canvas starts at the clicked sentence (unit 11); clicking any transcript unit while idle starts reading there |
| Select reading voice | `reader.spec.ts`: device voices sorted/labelled, voice chosen in reader updates studio and spoken utterance, studio choice updates reader; neural voices (12) shared both ways; changing neural voice while idle does not play or error |
| Original PDF viewer | Canvas pixel checks prove pages were really rendered (dark text + white paper); page 1 vs page 2 differ; 612/792 aspect ratio |
| Highlight current sentence | Overlay `.reader-hl` visibility on active sentence, including 3 rectangles for a cross-column sentence; active transcript entry has `aria-current="true"`; highlight remains visible when idle/stopped |
| Auto-scroll / follow | `reader.spec.ts`: Follow along scrolls unit 21 at the bottom of page 1 into the viewport; next sentence auto-flips to page 2 and shows the highlight; turning Follow off leaves the viewer on page 1 while moving to a page-2 sentence (overlay hidden), then Follow on catches up |
| Manual page navigation | Previous/Next buttons, disabled bounds, page label `Page N of M`, keyboard PageDown/PageUp inside the viewer; page 2 image differs from page 1 |
| Zoom ± / fit width | 100 % → 110 % → 90 % → fit width 100 %; bounds 50 %–300 %; canvas backing width and page box change proportionally; no horizontal page overflow at 300 % |
| Page number and reading progress | `Page N of M`, `Sentence N of M`, percent, `aria-valuenow`, natural finish shows `Finished · N of N sentences` and 100 % |
| Save last reading position and resume later | `reader.spec.ts`: unit 24/page 2/zoom 110 %/speed 1.5× saved as lightweight metadata; after reload and reopening the same paper, notice, page, sentence 25 of 29, zoom, speed, active highlight and playback at unit 24 are restored; a different paper does not inherit it; corrupt/old saved records are ignored |
| Single/double-column, multi-page papers | `two-column.pdf` (2 pages, 29 sentences) and `single-column.pdf` (2 pages, 34 sentences) fixtures; bundled sample papers use the same two documents |
| Invalid / corrupted / scanned PDFs | `reader.spec.ts`: empty, non-PDF text, corrupt PDF with `%PDF-` header, truncated PDF, all with specific messages plus recovery via Choose another; encrypted PDF wrong/empty/correct password (never persisted); scanned PDF refusal and partial-scan page note |
| Compatibility with existing features | `reader.spec.ts`: shared engine/voice/volume preferences, reader ↔ studio mutual exclusivity (starting either stops the other), changing engine stops reader cleanly, studio speed and prefs untouched, reader-only neural key does not alter `voxara.prefs.v1`, existing 38-test studio suite still passes |
| Automated + manual testing, final report | 73 Chromium tests + Firefox/WebKit smoke + axe + responsive checks + screenshot review; passed/failed/limitations below |

---

## 2. Environment & tooling

| Item | Version / value |
| --- | --- |
| OS | Windows 11 (win32 x64), 12 logical CPUs / 16 GB RAM |
| Node / npm | v24.19.0 / 11.17.0 |
| Build | Vite 8.4.6, TypeScript 7.1.2 (`tsc --noEmit` clean) |
| Test runner | Playwright 1.66.1 (`@playwright/test`), Chromium 1260, Firefox 162.0.1 (build 1589), WebKit 27.2 (build 2413), all headless |
| Accessibility | `@axe-core/playwright` 4.14.1 (axe-core 4.14.1), tags `wcag2a wcag2aa wcag21a wcag21aa best-practice` |
| PDF engine | `pdfjs-dist` 6.5.438 (Apache-2.0), worker/fonts/CMaps/ICC/WASM self-hosted under `public/pdfjs/` |
| App under test | Production build (`npm run build` → `dist/`) served by `vite preview` at `http://localhost:4173/voxara/`, or the live GitHub Pages URL via `VOXARA_URL` |
| Test location | `tests/` — 7 spec files, 73 tests for Chromium (the 2 smoke tests run on Firefox; the reader render smoke runs on WebKit too) |

The app is built to be testable: `#stageCard[data-state]` exposes the studio state machine
(`idle × loading × generating × playing × paused × error`), `#readerShell` exposes
`data-state` (`empty|loading|lock|error|workspace`), `data-playback`
(`idle|loading|generating|playing|paused`), `data-unit-index`, `data-page` and
`data-page-rendering`; status/caption/chunk text have stable IDs; audio elements are
`#voxaraAudio` (studio) and hidden `#voxaraReaderAudio` (reader).

### Test doubles, fixtures and why they exist

- **`tests/fake-speech.ts`** — a deterministic `speechSynthesis` stand-in used by
  `device.spec.ts` and the reader playback tests. Headless browsers expose the API but
  report zero voices and never fire events, so device-mode logic (voice sorting,
  boundary-driven highlighting, pause/resume, cancellation, error mapping, rate clamps,
  reader 3× speed) is exercised against a virtual clock that reproduces
  start/boundary/end/error events. It replaces `SpeechSynthesisUtterance` as well as
  `speechSynthesis` because Chromium's native utterance rejects plain-object voices.
- **Blob tracker** (`installBlobTracker` in `tests/helpers.ts`) — wraps
  `URL.createObjectURL` / `revokeObjectURL` to count created, revoked and live audio
  buffers, which is how memory release is asserted in both studio and reader.
- **Generated PDF fixtures** (`scripts/make-reader-fixtures.mjs`) — `npm run fixtures`
  writes seven PDFs from original Voxara text (no third-party paper content) plus two
  sample papers under `public/samples/`. Because the generator knows every sentence and
  where it is placed, tests can assert exact reading order, counts and rectangle
  provenance:
  - `two-column.pdf` — 2 pages, two-column, 29 sentences / 398 words, spanning
    title/authors, cross-column sentence, cross-page sentence, left-column and spanning
    footnotes, Abstract/Index Terms/Introduction/Related Work sections.
  - `single-column.pdf` — 2 pages, single-column, 34 sentences / 277 words, hyphenated
    line break, equation `R = T + b (1)`, table caption/header/rows, cross-page sentence,
    footnotes, six sections.
  - `scanned.pdf` — image-only PDF with no text layer.
  - `partial-scanned.pdf` — page 1 has text, page 2 is image-only (7 sentences / 54 words).
  - `encrypted.pdf` — 1 page, 2 sentences, password `secret`.
  - `corrupt.pdf` — valid `%PDF-` header with garbage body (69 bytes).
  - `truncated.pdf` — a real PDF cut short.
- **Neural synthesis is never stubbed.** Every neural test uses the real
  `model_quantized.onnx`, real voice embeddings and real ONNX Runtime Web WASM; the only
  network-failure test aborts the model request on purpose and then lets it succeed.
- **PDF.js is never stubbed.** Reader tests parse the generated PDFs with the real
  self-hosted PDF.js worker and render real pages to a canvas.

---

## 3. Test suites

### 3.1 `tests/ui.spec.ts` — landing, preferences, editor, accessibility, layout (21 tests)

| Group | Tests |
| --- | --- |
| Landing state & content | Complete idle rendering (title, status, badge, caption, transport disabled matrix, 4 avatars, 12 voices, rig mounted, default script and counters, empty `localStorage`, zero third-party requests, no model/ORT/PDF fetch before Play/opening a paper); production CSP present, strict and violation-free; markup audit finds no inline scripts, `on*` handlers or `javascript:` URLs |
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
   (80 %/80 %), the model, `af_heart.bin` and `ort-wasm-simd-threaded.jsep.wasm` come from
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

### 3.5 `tests/reader-plan.spec.ts` — reading-order engine unit tests (13 tests)

Pure tests against `src/reader/paper.ts` (no browser PDF needed; run as part of the
Chromium project for convenience):

- **Single column (7):** orders lines top-to-bottom, drops page numbers and keeps
  paragraphs whole; classifies title, authors, headings, equations, tables and footnotes;
  joins hyphenated line breaks and honours abbreviations; splits inline `Abstract` and
  `Index Terms` headings from their text; recognises table captions, rows and resumes
  prose afterwards; drops duplicate fake-bold text layers; maps sentence provenance
  rectangles back to page/line positions.
- **Two columns (6):** detects the two-column layout and central gutter; reads spanning
  header → left column → right column → spanning footer; stitches sentences across column
  and page boundaries without duplicates; keeps provenance rectangles on both columns and
  both pages for a cross-boundary sentence; produces the same plan from scrambled
  fragments; lists section headings in reading order with correct unit ranges.

### 3.6 `tests/reader.spec.ts` — Research Paper Reader end-to-end (21 tests)

Grouped as: **Opening papers and reading order (6)**, **Reader playback (8)**, **Viewer
and saved position (2)**, **Accessibility and responsive layout (3)**, **Reader with the
neural voice (2)**.

- **Opening & reading order:** two-column human reading order without duplicates/skipped
  text, outline/section metadata, real canvas render, overlay highlight, metadata-only
  storage and self-hosted worker/fonts; single-column hyphenation/equation/table/footnote
  handling; samples fetched only on request plus drag & drop; empty/non-PDF/corrupt/
  truncated rejection and recovery; encrypted PDF prompt/wrong password/Enter unlock/no
  password persistence/cancel; scanned refusal and partial-scan image-only page warning.
- **Playback (device stub):** sentence-by-sentence speech in transcript order with
  highlight/status/progress and no repeats (paused mid-run for deterministic assertions);
  natural finish at 100 % and Play replay from sentence 1; pause freezes the engine,
  resume continues, stop preserves position/highlight, restart returns to sentence 1,
  Escape stops, Ctrl+Enter toggles the reader not the studio; idle and playing skips,
  paragraph updates, Follow along/auto page flip/follow-off, outline section start,
  Read-from-page, boundary disabling; click hit-testing on PDF page starts at clicked
  sentence; speed 0.5–3× live with studio capped at 1.75× and untouched; engine/voice/
  volume shared both ways incl. all 12 neural voice options; mutual exclusivity between
  studio and reader playback and engine switch stops the reader.
- **Viewer & saved position:** manual page navigation, page image changes, zoom +/-,
  bounds 50–300 %, fit width, proportional canvas/page size, viewer keyboard page keys and
  no page overflow at 300 %; save unit/page/zoom/speed and restore after reload with
  resume notice and playback at the saved sentence, different-paper isolation and corrupt
  record tolerance.
- **Accessibility & responsive (3):** axe in light and dark over chooser, scanned error
  and workspace states; six viewports 360–1920 with no horizontal overflow, ≥ 44 px
  transport/skip targets on-screen and page fitting the viewer; mobile open/play/pause/
  resume/skip/stop and transcript start.
- **Neural reader (2):** opens password-protected `encrypted.pdf`, uses the shared 12
  neural voices, downloads the real model once, plays a real blobbased WAV via hidden
  `#voxaraReaderAudio`, applies 2× speed live to `playbackRate`, finishes both sentences
  at 100 %, releases every blob URL, requests only same-origin assets, has zero CSP/
  console errors, stores no paper text, and confirms the studio shares the already-loaded
  model (one model request); changing neural voice while idle updates prefs and Ctrl+Enter
  on the reader starts the reader (not studio) and cancels cleanly.

### 3.7 `tests/smoke.spec.ts` — cross-browser & deployment (2 tests; Chromium full, Firefox both, WebKit reader render)

1. **Studio real-model smoke:** loads the site, sets a one-sentence script, clicks Play,
   waits for the real local model to load and speak, samples lip-sync transforms, active
   words, progress and the audio clock together, checks the blob source and duration, lets
   the sentence finish naturally, asserts final cleanup, zero console/page errors and only
   same-origin requests. Run on Chromium and Firefox against both the local preview and
   `https://islams19.github.io/voxara/`; WebKit cannot play audio in this headless
   environment (see §6.1).
2. **Reader render smoke (no audio):** confirms no PDF runtime/sample is fetched before
   use, opens the bundled two-column sample (name, 2 pages, two-column, 29 sentences, 398
   words), checks title/units/cross-column unit/sections, samples canvas pixels for real
   text rendering, checks the active highlight, navigates to page 2 and verifies
   `Read from page 2`, confirms the self-hosted PDF.js worker was requested and asserts
   same-origin requests, zero CSP violations, zero console/page errors. This runs on
   Chromium, Firefox and WebKit (including WebKit on Windows, because it needs no audio).

---

## 4. Final results

All 73 tests of the Chromium project were run in one pass against the final production
build (`npm run build` → `vite preview` at `http://localhost:4173/voxara/`), 2 workers,
retries 0:

| Suite | Tests | Passed | Failed | Skipped | Sum of test durations |
| --- | ---: | ---: | ---: | ---: | ---: |
| `ui.spec.ts` — landing, theme, avatars/voices, editor, sliders, accessibility, 6 viewports + mobile flow | 21 | 21 | 0 | 0 | 37.3 s |
| `device.spec.ts` — Web Speech API engine against the deterministic stub | 6 | 6 | 0 | 0 | 24.2 s |
| `failure.spec.ts` — real model download failure, retry, device fallback | 2 | 2 | 0 | 0 | 19.1 s |
| `neural.spec.ts` — real Kokoro-82M + ONNX Runtime, serial on one page | 8 | 8 | 0 | 0 | 385.4 s |
| `reader-plan.spec.ts` — pure reading-order engine | 13 | 13 | 0 | 0 | 0.1 s |
| `reader.spec.ts` — real PDF.js reader end-to-end (device stub + 2 real-neural tests) | 21 | 21 | 0 | 0 | 120.2 s |
| `smoke.spec.ts` — real model speech + reader sample render (Chromium) | 2 | 2 | 0 | 0 | 34.4 s |
| **Total** | **73** | **73** | **0** | **0** | **620.6 s** |

- **Wall-clock time:** 408.4 s (6 min 48 s) with 2 workers; `expected: 73, unexpected: 0,
  flaky: 0, skipped: 0`. The suite was run with the standard reporters (`list`, `html`,
  `json`) into a clean `test-results/` directory.
- The slowest test is the 14-sentence real-neural long-script test (233.2 s). The reader's
  two real-neural tests took 26.8 s (password unlock + real model + 2 sentences + blob
  cleanup) and 3.1 s (idle voice switch); all 21 reader end-to-end tests total 120.2 s,
  nearly all against real PDF.js rendering.

---

## 5. Detailed findings

### 5.1 Real neural speech, playback and caching

- Headless Chromium runs single-threaded WebAssembly on CPU only, so synthesis is slower
  than real time there (roughly 5–15 s to synthesize a short sentence that then plays for
  3–12 s; up to ~25 s per sentence under load). The UI stays responsive: synthesis runs in
  a worker, the avatar keeps animating, and the state alternates
  `playing ↔ generating` while the next sentence renders.
- Because of that gap, tests wait on the visible state machine and on the **audio clock**,
  never on wall-clock frame counts.
- `preservesPitch` stays `true` at every speed, so 0.5×–1.75× in the studio (and reader
  neural 0.5×–3×) does not chipmunk the voice.
- Second play and Restart on a finished session use in-memory blob URLs; the session
  cache keeps the current, previous and prefetched sentences (≤ 5 live buffers were
  observed in the 14-sentence test) and revokes everything else.
- The model and ONNX Runtime are cached by the browser (Cache API), so a warm visit skips
  the loader. The loader ring only reads 100 % when every transfer has actually completed.
- The reader shares that same model client: its real-neural test downloads the model once,
  synthesizes both sentences of the password-protected fixture, then confirms a follow-up
  studio/reader path makes no second model request.

### 5.2 Lip-sync and highlighting

- **Lip-sync** is driven by a 50 fps RMS envelope computed from the exact PCM samples the
  `<audio>` element plays, so it stays aligned even when the audio clock stalls. The tests
  assert that the mouth's computed transform changes across at least three distinct states
  during real speech; the screenshots show the open mouth and spectrum halo while
  speaking. This is stylised lip-sync, not phoneme recognition — stated on the site.
- **Highlighting** in the studio: sentence spans are exact by construction (one chunk =
  one synthesis call). Word timing inside a sentence is estimated from character weight
  and punctuation; the site and README say so. The long-script test proves the mirror text
  equals the textarea value and that auto-scrolling keeps the active word visible. In
  device mode, real `boundary` events drive the words (or a timer fallback when a browser
  does not emit them).
- **Reader highlighting** is sentence-exact and derived from PDF provenance rectangles:
  the active unit's rectangles are projected from page coordinates onto the rendered page
  overlay. A cross-column sentence highlights all of its fragments at once (tested as 3
  rectangles splitting across the left and right halves of the page). The active
  transcript entry is marked `aria-current="true"`; the highlight is visible even when
  idle or stopped.

### 5.3 Reader reading-order and PDF edge cases

- **Two-column fixture (`two-column.pdf`, 29 units):** title → authors → Abstract (heading
  + 2-sentence paragraph) → Index Terms → I. INTRODUCTION with left column read fully
  before the right column, including a single cross-column sentence placed at the gutter
  span, then a long sentence that ends at the bottom of page 1 and resumes as unit 19
  (`keeping the sentence unbroken.`) at the top of page 2, then the [0-based] footnote
  units 20–21 read after both columns, then II. RELATED WORK on page 2. Sections are
  asserted exactly: Abstract (Page 1 · 3 sentences), Index Terms (Page 1 · 2 sentences),
  I. INTRODUCTION (Page 1 · 14 sentences), II. RELATED WORK (Page 2 · 7 sentences).
- **Single-column fixture (`single-column.pdf`, 34 units):** hyphenated line break
  (`Hyphen-\nated`) is rejoined; equation `R = T + b (1)` is typed `equation` and read
  before its explanatory sentence; a sentence beginning on page 1 and ending on page 2 is
  one continuous unit; footnotes follow page-1 body; table caption, header and data rows
  are typed `table` and read in visual order between the introducing sentence and the
  following prose; six outline sections are asserted.
- **Scrambled fragment order:** `reader-plan.spec.ts` feeds the two-column fragments in a
  shuffled order and asserts an identical reading plan, proving reading order is derived
  from geometry, not PDF content-stream order.
- **Scanned PDFs:** `scanned.pdf` opens to the error state with title "No readable text in
  this PDF" and detail explaining there is no text layer, that Voxara does not run OCR,
  and that the file never left the device; nothing is written to `localStorage`.
  `partial-scanned.pdf` opens page 1 as a 7-sentence workspace, and page 2 shows the note
  "Page 2 has no text layer (image-only), so there is nothing to read on it." with
  `Read from page 2` disabled and labelled `No text on page 2`; going back to page 1
  re-enables reading.
- **Encrypted PDFs:** wrong or empty passwords show accessible inline errors and keep the
  lock panel; the right password entered via Enter unlocks a 1-page, 2-sentence paper;
  the password and paper text are not in storage; opening another encrypted PDF starts
  with an empty field; Cancel returns to the chooser and focuses Choose a PDF.
- **Broken files:** empty, non-PDF text, corrupt PDF, and truncated PDF each show their
  own error title/detail and focus the recovery action; no metadata is saved on any
  failure; choosing a valid file from the error panel recovers.

### 5.4 Reader playback, viewer, saved position and sharing

- **Sentence playback:** with the deterministic stub the test lets the reader advance on
  its own, pauses, then asserts status `Paused at sentence N of 29`, `Sentence N of 29`,
  percent and `aria-valuenow` = `round(N/29*100)`, the active transcript entry and
  highlight, and every spoken utterance equals the fixture unit in order with no repeats,
  default volume 0.8 and rate 1. Stop keeps the cursor and highlight and re-enables Play;
  Pause disables Pause/Play and enables Resume/Stop.
- **Natural finish & replay:** starting from section `II. RELATED WORK` plays the last 7
  sentences to natural completion: status `Finished`, `Finished · 29 of 29 sentences`,
  100 %, toast "Finished reading …", Stop/Pause/Resume disabled, Restart enabled; Play
  then restarts at sentence 1 on page 1.
- **Controls & keyboard:** Pause/Resume/Stop/Restart matrix, Escape stops the reader
  without touching studio state, Ctrl+Enter toggles the reader when focus is inside it and
  never starts the studio. Skip buttons move the cursor while idle without speaking; while
  playing they switch speech to the new unit; paragraph skips land on the expected block
  starts; next controls disable at unit 28.
- **Start anywhere:** outline section click starts at `II. RELATED WORK` on page 2;
  Read from page starts at page 1 unit 0 or page 2 unit 19; transcript click starts
  playback; clicking the PDF page at the measured highlight position of unit 11 starts
  reading unit 11 and speaks its text. Read-from-page label follows manual page navigation
  while the cursor stays put. Clicking a transcript unit starts immediately; "Open
  another" returns to the chooser and a cancelled file dialog keeps the chooser visible.
- **Follow & auto page flip:** unit 21 near the bottom of page 1 scrolls into the viewer;
  moving to unit 22 flips to page 2 and shows its highlight; with Follow unchecked,
  moving from unit 21 to 22 leaves page 1 shown and hides the overlay, then re-checking
  Follow catches up.
- **Speed:** reader slider is 0.5–3.0 with `aria-valuetext` like `3.0 times speed`;
  setting 2.5 updates stored speed and the next device utterance rate; 3 and 0.5 reach
  device utterances exactly (studio clamp remains 2 for its own UI); an out-of-range
  programmatic value 5 is clamped to 3; studio speed label and preferences remain
  unchanged.
- **Shared voice/engine/volume:** device voices list matches the studio's sorted labels;
  choosing in either picker updates the other and `deviceVoice` pref; 12 neural voice
  options are shared; selecting a neural voice in either side updates prefs; volume set
  in the studio applies to the next reader utterance; switching the reader to neural
  switches the studio engine control.
- **Mutual exclusivity:** starting the studio stops the reader (state `idle`, status
  `Ready`); starting the reader stops the studio; switching the reader's engine while
  playing stops the reader cleanly and leaves both Play buttons usable.
- **Viewer:** page 1 → page 2 changes canvas pixels and disables Next; 110 %/90 % zoom
  scales page box and canvas backing width; fit width resets to 100 %; zoom bounds are
  50 % and 300 %; at 300 % the page itself never scrolls horizontally; PageDown/PageUp on
  the focused viewer flip pages.
- **Saved position:** unit 24/page 2/zoom 1.1/speed 1.5 saved under `voxara.reader.v1`
  with version/fingerprint/timestamps and no text; after reload and reopening
  `two-column.pdf`, notice "Resumed where you left off — page 2, sentence 25 of 29, at
  1.5×.", page 2, unit 24 active and highlighted, 110 % zoom, 1.5× speed, idle Ready, 83 %
  progress; Play speaks unit 24 at 1.5×. Opening another paper and reopening the first
  paper no longer show stale resume state; corrupt JSON or unsupported version is ignored
  without breaking the reader.
- **Reader neural test:** the real model runs through the shared worker, hidden
  `#voxaraReaderAudio` plays a `blob:` WAV at volume 0.8; changing speed to 2 updates its
  `playbackRate` live; both sentences finish at 100 % with zero live blobs; worker/model/
  ORT requests are same-origin, one model request total, no CSP/console/page errors, and no
  "Confidential"/"protected" paper text in storage.

### 5.5 Input edge cases

| Input | Behaviour | Verified by |
| --- | --- | --- |
| Empty / whitespace-only script | Inline alert "Your script is empty…", `aria-invalid`, no model request, focus returns to editor | `ui.spec.ts` |
| Only emoji / punctuation | Inline alert "No speakable words found…" | `ui.spec.ts` |
| Very long paste (~28.8k chars) | Truncated at 20,000; counters reflect stored value | `ui.spec.ts` |
| 14-sentence article | Segmented with `Intl.Segmenter`; ≥ 14 chunks; bounded memory; auto-scroll | `neural.spec.ts` |
| Sentences > 250 chars | Split on clause boundaries (`src/text.ts`, exercised by the article sample) | sample chips + manual |
| Non-Latin script | Spoken, with informational toast suggesting Device voices | `device.spec.ts` |
| Model download blocked | Error overlay with Try again / Use device voices; recovers when network returns | `failure.spec.ts` |
| Engine error mid-run | Friendly message + Try again | `device.spec.ts` (stub), `failure.spec.ts` (real) |
| No device voices installed | Panel + overlay explain and point to Neural AI | `device.spec.ts` |
| Empty PDF file | "That file is empty" error, no storage written, recovery focused | `reader.spec.ts` |
| Non-PDF, corrupt, truncated PDF | Specific "isn't a PDF" / "couldn't be opened" messages; no storage; Choose another recovers | `reader.spec.ts` |
| Password-protected PDF | Local lock panel; empty/wrong password errors; correct password unlocks; password never stored | `reader.spec.ts` |
| Scanned / image-only PDF | Honest "No readable text" error with no OCR claim, no storage | `reader.spec.ts` |
| Mixed PDF with image-only page | Text pages readable; image-only page shows note and Read-from-page disabled | `reader.spec.ts` |
| Two-column / single-column / multi-page | Geometry-based reading order, dehyphenation, equations, tables, footnotes, cross-column/page stitching | `reader-plan.spec.ts`, `reader.spec.ts` |

### 5.6 Accessibility

- **axe-core 4.14.1** (WCAG 2.0/2.1 A + AA + best-practice) reports **0 serious/critical
  violations** in the studio (light and dark, desktop and mobile) and in the reader: in
  light theme over chooser, scanned-error and open-workspace states, and in dark theme
  over the open workspace.
- **Contrast fixes made during studio testing** (found by axe): light-theme `--faint` was
  3.16:1 → `#68637e`; `.local-chip` was 2.68:1; light `--mint`/`--gold`/`--danger` and
  text on their tints were deepened to `#086456`, `#7a5200`, `#c22c45`; dark `--faint`
  raised from `#757b9d` to `#848aac`; toast icon colours fixed for the dark toast surface.
- **Reader semantics:** `#reader` is a labelled region, drop zone has labelled buttons and
  hidden file input, error/loading/lock/workspace panels use headings and
  `role="alert"` for the error state, viewer toolbar controls have group labels, slider
  and progressbar have values/`aria-valuetext`, transcript entries are buttons with
  `aria-current` on the active sentence, outline sections are buttons with section
  counts, the canvas is labelled, and `[hidden]` is globally enforced so display rules
  cannot unhide inactive panels.
- **Keyboard:** Tab through studio and reader controls; arrow keys in radio groups;
  `Ctrl/⌘+Enter` plays/pauses the reader when focus is inside it (otherwise the studio);
  `Esc` stops the active reader first, then studio/dismisses transient UI; PageUp/PageDown
  flip pages when the PDF viewer is focused; visible focus rings and skip links.

### 5.7 Responsive & visual review

Screenshots in `docs/media/` cover desktop dark/light studio (idle, playing, paused,
cast), mobile dark/light studio, and the reader with a two-column paper open
(`reader-two-column.png`). Six viewports are asserted for the studio in `ui.spec.ts` and
for the reader in `reader.spec.ts` (360×800 through 1920×1080), including ≥ 44 px
transport/skip targets, page fitting the viewer column, and no horizontal overflow at
any size or at 300 % zoom. Visual review found and fixed:

- The sticky header was too translucent, letting scrolled text ghost behind the brand
  and nav → sticky header now uses a fully opaque theme background.
- Phone-width voice cards truncated their description mid-word → meta line wraps on
  ≤ 620 px screens.
- Studio phone layout stacks stage above editor, keeps transport ≥ 44 px and shows
  progress/sliders without horizontal scrolling.
- The reader's `[hidden]` panels were overridden by flex/grid display rules during
  development → added a global `[hidden] { display: none !important; }` rule, verified by
  the chooser/workspace/error/lock state tests.
- The reader's chooser/workspace at narrow widths uses stacked single-column layout,
  compact viewer toolbar controls and a full-width drop card; the two-column sample
  screenshot shows page rendering, highlight overlay, outline and transcript together.

### 5.8 Performance measurements

Measured on the production build served locally (Chromium headless, software WASM, no
GPU); studio values are from `docs/media/metrics.json`. Real phones/desktops will differ.

| Metric | Value |
| --- | --- |
| Initial transfer (studio) | HTML ~11.8 KB gzip + ~110.6 KB in 6 sub-resource requests (JS 42.5 KB, CSS 15.3 KB gzip, theme-init 0.9 KB, fonts 51.4 KB); `docs/media/metrics.json` |
| `DOMContentLoaded` / `load` / first paint | ~119 ms / ~167 ms / ~236 ms (headless local preview) |
| Model/ORT/PDF.js requested on page load? | **No** — model/ORT fetched only on neural Play; PDF.js chunk + worker/fonts fetched only when a PDF is opened; samples only when a sample button is clicked |
| Cold first Play (download ~110 MB from localhost + WASM init + first sentence) | **~12 s** |
| Warm Play (model cached) | Loader skipped; first audio in a few seconds under software WASM, faster on real CPUs |
| Restart from session cache | < 5 s asserted (blob already in memory) |
| Live speed change | Instant (`playbackRate` only, no synthesis) |
| 14-sentence script | 14 blob URLs created; ≥ 4 older ones revoked; ≤ 5 live at any time |
| Reader first open (fixture) | On demand only: lazy PDF.js chunk 443.9 KB (133.3 KB gzip) + self-hosted worker 1.27 MB, plus CMaps/fonts/ICC/WASM as each PDF needs them; two-column fixture opens/renders in ~1–3 s in tests (including worker/font fetch) |
| Reader neural test | Password unlock + real model load + 2 real sentences + finish + blob cleanup in 26.8 s under local preview |
| Build output | `dist/` **121.5 MB, 235 files** (models 94.1 MB: 88 MB ONNX model + 12 voices ~6 MB; ORT WASM 20.6 MB; PDF.js assets 3.53 MB / 199 files; samples 12 KB; app JS 132 KB, CSS 61 KB; lazy PDF chunk 444 KB; neural worker bundle 2.2 MB) |

Memory: each synthesized sentence lives only as a blob URL plus its 50 fps envelope
(~4 KB per second of audio). Eviction keeps at most the current, previous and prefetched
sentence, and everything is revoked on stop/finish. The model itself is held once by ONNX
Runtime / Cache API. Reader PDF bytes and extracted text are held only in memory while a
paper is open (up to 200 MB accepted); no PDF blob is stored.

### 5.9 Security & privacy review

| Check | Result |
| --- | --- |
| Production CSP | `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob: data:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'` — no `unsafe-inline`, no `unsafe-eval`; PDF.js worker, fonts, CMaps, ICC and WASM are same-origin under `pdfjs/` |
| CSP violations while loading, synthesizing and opening/rendering PDFs | none logged (reader tests watch `securitypolicyviolation`) |
| Inline scripts / `on*` handlers / `javascript:` URLs | none (markup audit in `ui.spec.ts`) |
| Third-party requests (studio load/play/voice/failure/smoke; reader load/sample/fixture/neural) | none — every request is same-origin; PDF.js never contacts a CDN and `huggingface.co` is never requested |
| Worker fetch guard | rewrites Hugging Face Kokoro paths to the local copy and rejects any other cross-origin request |
| Script text in storage | never written; `localStorage` contains only `theme, avatar, voice, engine, speed, volume, filter, deviceVoice` under `voxara.prefs.v1` |
| PDF bytes / extracted text in storage | never written; before a paper opens the reader key does not exist; after opening, `voxara.reader.v1` contains only `version, fileName, fingerprint, unitIndex, page, zoom, speed, totalPages, totalUnits, updatedAt` (< 600 chars in test), never paper sentences; errors/scanned PDFs write nothing; passwords never stored |
| Script/PDF text in the DOM | rendered through `textContent`/attributes only — markup in a script or PDF text is shown literally, never executed |
| Audio buffers | blob URLs revoked on stop, finish, error, restart-from-new-voice, edit and reader natural finish |
| Secrets / analytics / cookies | none in the repository or runtime; passwords stay in memory/tab only |
| External links | `rel="noopener noreferrer"` and `target="_blank"` |

### 5.10 Bugs found and fixed during testing

| # | Bug | How it showed up | Fix |
| --- | --- | --- | --- |
| 1 | CSP blocked Vite's inlined font subsets (`data:` URLs) | Fonts fell back, CSP console errors in production build | `font-src 'self' data:` |
| 2 | Vite emitted a second, unused 21 MB ORT WASM file | Deployment 21 MB larger; confusing asset list | build plugin removes the redundant `assets/ort-wasm-*.wasm` |
| 3 | Loader progress ran to 100 % before download finished | Static hosts serve gzip/chunked responses without `Content-Length`, so Transformers.js reported `total = loaded`; finishing small files first also inflated the percentage | worker keeps an exact byte manifest of every model/voice file as the fixed denominator and reserves 100 % for when the engine has really finished loading |
| 4 | Loader reappeared on later plays | `modelReady` not remembered after first load | `modelReady` flag set on first synthesis, loader skipped afterwards |
| 5 | Device mode with an empty voice list did nothing on Play | No feedback when voices arrive late or never | "Looking for device voices…" state with bounded wait, then clear overlay pointing to Neural AI |
| 6 | Light-theme contrast failures (`.local-chip` 2.68:1, footer `--faint` 3.16:1, `--mint`/`--gold`/`--danger` text and text on tints below 4.5:1) | axe `color-contrast` (serious) | light tokens darkened (`--faint #68637e`, `--mint #086456`, `--gold #7a5200`, `--danger #c22c45`, chip colours adjusted); axe re-run clean |
| 7 | Dark-theme `--faint` (`#757b9d`) fell to ~4.3–4.5:1 on raised card surfaces | axe `color-contrast` | lightened to `#848aac` (≈5.3:1 on cards, 5.7:1 on page background) |
| 8 | Toast icon colour hard-coded for one theme | axe `color-contrast` on tinted toast | fixed icon colours for dark toast surface |
| 9 | Header brand link `aria-label` did not contain visible text | axe `label-content-name-mismatch` | removed redundant label; footer link label includes "Voxara" |
| 10 | `aria-label` on plain `<div>` (`.sample-row`) | axe `aria-prohibited-attr` | turned into labelled `role="group"` |
| 11 | Sticky header too transparent | Visual review: scrolled text ghosted behind brand/nav | raised header background opacity in both themes |
| 12 | Phone voice cards cut off description | Visual review at 390 px | meta line wraps on small screens |
| 13 | First-play copy understated download (said 88 MB; ORT WASM adds 21 MB) | Review against asset sizes | copy now says ~110 MB (88 MB model + 21 MB runtime + ~0.5 MB voice) in loader, trust section, README and docs |
| 14 | PDF.js v6 `getDocument({ data })` transfers the `ArrayBuffer`, so a wrong password destroyed the bytes needed to retry | Encrypted-PDF retry could fail after first attempt | reader keeps the original bytes and passes `bytes.slice()` to each parse attempt; wrong-then-right password test passes |
| 15 | `[hidden]` did not hide flex/grid reader panels | Panels could render on top of each other in early reader UI review | global `[hidden] { display: none !important; }` rule; state tests assert hidden/visible panels |
| 16 | Studio device clamp (2×) also blocked the reader's 3× device speed | Reader speed test expected rate 3 but stub received 2 | added `DeviceSpeakOptions.maxRate` (default 2 so studio behaviour is unchanged; reader passes 3) |
| 17 | Pausing/cancelling speech synthesis could leave the engine paused for the next reader/studio utterance | `device.spec.ts` restart timed out waiting for the next utterance under the stub, and Reader stop→restart exposed the same path | `DevicePlayer.cancel()` and `speak()` now resume the synthesiser if it is still paused, keeping start state clean |
| 18 | Reader/studio could both try to speak with the shared audio output | Integration review / mutual-exclusivity test | starting reader playback stops the studio and vice versa; changing the shared engine stops reader playback cleanly; one worker/model shared |
| 19 | Reader keyboard `Ctrl+Enter` could start the studio while focus was in the reader | Reader keyboard test | global key handler routes to the reader when focus is inside `#reader` or the reader is active; Escape stops reader first |
| 20 | Reader tests were timing-sensitive under parallel WASM load | Full-suite run had reader playback assertions race ahead by one sentence, and a neural wait timed out under 6 workers | deterministic pause/captured-unit assertions in reader tests; Playwright workers capped at 2 for headless software-WASM stability; neural pause-test first-play wait raised to 120 s and its timeout to 240 s; final full run 73 / 73 (§4) |

Test-side issues found and corrected along the way (not app bugs):

- The speech stub replaces `SpeechSynthesisUtterance` entirely (Chromium's native
  utterance rejects plain-object voices); device tests sample highlights atomically to
  avoid sentence-boundary races and use a slower virtual clock under CPU contention.
- The theme test waits for the 350 ms colour cross-fade before axe.
- Lip-sync and auto-scroll sampling were moved onto the audio clock (the long-script
  scroll check waits for sentence 8 of 14, whose active word leaves the visible editor)
  so slow headless frame rates do not cause flakiness. The first-play sampler's minimum
  frame floor was relaxed to 6 while keeping audio-clock coverage, ≥ 3 distinct words,
  ≥ 3 mouth shapes and ≥ 2 head poses.
- The smoke test navigates to `./` relative to `baseURL` instead of `/`, so it works on
  the `/voxara/` project sub-path and against `VOXARA_URL`.
- Reader tests initially ran while multiple real-model tests competed for CPU: one
  `device.spec.ts` restart check waited only 1.5 s for a transient `generating` state,
  two reader playback tests asserted absolute units while audio advanced, and one neural
  pause/resume sentence exceeded 60 s under 6 workers. Fixes: check for the following
  `playing` state after restart, pause immediately and assert against the captured unit,
  cap workers at 2 and allow 120 s for the slow long-sentence neural start. The final clean
  full run passed 73 / 73 in 6 min 48 s (§4). App timing and assertions were not weakened.
- One Firefox `smoke.spec.ts` run failed inside `browserContext.close` with a Playwright
  trace-screencast `ENOENT` while saving artifacts (no assertion or app error was reported);
  after clearing `test-results/` a clean rerun passed 2 / 2 in 1.1 min. This was a test
  harness artifact-writing race, not an application failure.
- `test-results/results.json` is only rewritten when the configured reporters run (CLI
  `--reporter=line` overrides them); the final full run below used the default
  list/html/json reporters.

### 5.11 Known limitations (not defects)

- **Neural voices are English only** (9 US + 3 UK). Other languages rely on Device voices
  and the operating system's voices; the UI warns about this.
- **Lip-sync is envelope + viseme-shaped, not phoneme-accurate.** It tracks loudness and
  the current word's letters; it does not run a phoneme recogniser.
- **Word highlighting inside a studio sentence is approximate** (sentence boundaries are
  exact). Reader highlighting is sentence-exact from PDF provenance rectangles.
- **First play needs ~110 MB and WebAssembly.** Phones with little RAM or very old
  browsers may prefer Device voices.
- **Device voices depend on the OS/browser.** Headless test browsers have no real voices,
  so that engine is verified against the deterministic stub; real-device voices were
  checked manually. Some system voices are network-backed (marked `network` in the picker).
- **Device-mode speed** applies from the next sentence in the stub design and real
  browsers vary on pause/resume behaviour. Reader speed reaches 3× for device voices on a
  best-effort basis (the Web Speech rate parameter is supported by major engines, but
  actual audio rate/quality at 3× varies).
- **No OCR.** Scanned/image-only PDFs are refused honestly; image-only pages in a mixed
  PDF are shown with a note and cannot be read aloud. No OCR engine is bundled because a
  free, accurate, lightweight in-browser OCR was out of scope for this iteration.
- **Layout analysis is heuristic.** Two-column papers with spanning headers, footnotes,
  inline headings, equations, tables and cross-column/page sentences are covered, but
  three-or-more-column layouts, heavy floats, rotated text, unusual math typesetting or
  missing `ToUnicode` maps may be ordered imperfectly. The transcript and click-to-read
  overlay let the listener choose the right starting sentence.
- **PDF limits:** files up to 200 MB are accepted; memory use for very large papers still
  depends on the device. Password-protected PDFs are decrypted in memory only and the
  password is never stored. PDFs using unsupported encryption/features are rejected with a
  message.
- **Reader cross-browser coverage:** reader logic, PDF extraction, viewer, controls,
  highlighting, saved position, accessibility and responsive layout are covered end-to-end
  in Chromium; the reader render/reading-order smoke also passes on Firefox and WebKit.
  Device/neural audio playback remains unverified in headless WebKit on Windows (no audio
  backend), so real Safari audio is still a manual check.
- **Cross-browser coverage** is intentionally split: the full feature suite runs on
  Chromium; Firefox passes both smoke tests against local and live builds; WebKit passes
  the reader render smoke locally (and live) but cannot play audio in this environment.
- **Performance** was measured on a headless software-WASM test machine; real-hardware
  timings are faster and were not benchmarked across devices.

---

## 6. Cross-browser & live deployment results

### 6.1 Local production build (headless, Windows)

| Engine | Scope | Result |
| --- | --- | --- |
| Chromium 1260 (Playwright 1.66.1) | Full suite, 73 tests | **73 / 73 passed** (6 min 48 s, 2 workers, 0 failed/skipped/flaky) |
| Chromium 1260 | `smoke.spec.ts` (inside the full run) | **2 / 2 passed** (34.4 s) |
| Firefox 162.0.1 | `smoke.spec.ts` against the local preview (studio speech + reader render) | **2 / 2 passed** (1.1 min) |
| WebKit 27.2 | reader render test against the local preview | **1 / 1 passed** (11.2 s) |
| WebKit 27.2 | studio `smoke.spec.ts` against the local preview | **cannot play audio in this environment** — see below |

**WebKit / Safari.** In Playwright's headless WebKit 27.2 on Windows the page itself loads,
renders and reports itself ready, but the browser cannot start playback of *any* audio. A
probe against the same build showed that `audio.play()` rejects with `NotSupportedError`
(`readyState 0`, `networkState 3`) even for a freshly synthesised 0.3 s 16-bit PCM WAV
served from a `blob:` URL or a `data:` URL, `window.AudioContext` is `undefined`, and
`canPlayType('audio/wav')` nevertheless claims `probably`. The studio smoke test therefore
stops at `waitForPlaying` (the app shows its normal error overlay instead of hanging).
This is a known limitation of Playwright's WebKit build on Windows/Linux, which is shipped
without an audio backend; it is not something the page can work around, and the neural
pipeline itself is identical to the one Firefox and Chromium exercise end to end. The
reader render smoke needs no audio and passes on WebKit. **Real Safari on macOS/iOS was
not verified** and is the first manual check recommended for anyone who needs Safari
support.

### 6.2 Live deployment (GitHub Pages)

Site: <https://islams19.github.io/voxara/> · repository:
<https://github.com/islams19/voxara> (`main` = source, `gh-pages` = the contents of
`dist/` plus `.nojekyll`).

Deployed on 1 January 2027 from a fresh `dist/` (235 files, 121.5 MB) plus `.nojekyll`
as `gh-pages` commit `7a7bd52`; GitHub Pages reported `status: built` for that commit and
serves `https://islams19.github.io/voxara/` over HTTPS.

| Check | Result |
| --- | --- |
| Pages source / build | `gh-pages` branch, HTTPS enforced; Pages build for `7a7bd52` status `built` |
| Local build vs live bytes (SHA-256) | **27 / 27 checked files identical**: `index.html` (51,776 bytes), app JS/CSS/fonts, lazy `pdf-*.js` chunk (443,918 bytes), `tts.worker-*.js` (2,219,495 bytes), `pdfjs/pdf.worker.min.mjs` (1,271,915 bytes), `pdfjs/VERSION.txt`, a CMap, all 10 standard fonts, all 3 PDF.js WASM decoders, both sample PDFs, `models/kokoro/onnx/model_quantized.onnx` (92,361,116 bytes) and `ort/ort-wasm-simd-threaded.jsep.wasm` (21,596,019 bytes) |
| Production CSP in live HTML | Exact policy present (`default-src 'self'` … `object-src 'none'`, no `unsafe-inline`/`unsafe-eval`) |
| Live PDF.js assets | Worker and VERSION returned 200 same-origin; VERSION reports `pdfjs-dist 6.5.438`; reader markup (`#readerShell`) present |
| Documentation links in live footer | `Testing report` and `Code walkthrough` links present, pointing to `docs/TESTING_REPORT.md` and `docs/CODE_WALKTHROUGH.md` on `main` |
| Live smoke — Chromium | **2 / 2 passed** (studio real-model speech + reader two-column sample) |
| Live smoke — Firefox | **2 / 2 passed** (studio real-model speech + reader two-column sample) |
| Live reader render smoke — WebKit | **1 / 1 passed** (8.5 s) |
| Live Chromium + Firefox smoke combined | **4 / 4 passed** (54.5 s, 2 workers) |

The live smoke tests confirm the deployed page makes no third-party requests, has zero
CSP violations and zero console/page errors while downloading/speaking with the real
Kokoro model and while loading/rendering the two-column paper with the self-hosted PDF.js
worker.

---

## 7. How to reproduce

```bash
npm install
npx playwright install chromium firefox webkit
npm run build

# Full Chromium suite against the local production preview (~9-11 min, 2 workers)
npx playwright test --project=chromium

# Fast subset (skips the slow real-model tests)
npx playwright test --project=chromium --grep-invert "first play|long script"

# Reader-only: pure reading-order engine + device-stub E2E (fast)
npx playwright test --project=chromium tests/reader-plan.spec.ts tests/reader.spec.ts --grep-invert neural

# Reader real-neural tests
npx playwright test --project=chromium tests/reader.spec.ts --grep neural

# Cross-browser smoke locally
npx playwright test tests/smoke.spec.ts --project=firefox
npx playwright test tests/smoke.spec.ts --project=webkit --grep "reader opens"

# Cross-browser smoke against the live site
VOXARA_URL=https://islams19.github.io/voxara/ npx playwright test tests/smoke.spec.ts --project=chromium --project=firefox
```

Reports are written to `test-results/results.json` (machine-readable),
`playwright-report/` (HTML, `npx playwright show-report`) and `test-results/artifacts/`
(traces and screenshots on failure). Traces can be opened with
`npx playwright show-trace <trace.zip>`.

Notes:

- The real-neural tests are slow by nature under headless software WebAssembly (the
  14-sentence long-script test allows up to 8 minutes and typically takes 5–6 minutes).
  `neural.spec.ts` runs serially in one worker on a shared page to reuse the loaded model;
  `playwright.config.ts` caps workers at 2 so real-WASM and timing-sensitive device/reader
  suites do not starve each other on CPU. CI also runs 2.
- Firefox and WebKit only run `tests/smoke.spec.ts` (see `playwright.config.ts`
  `projects[].testMatch`).
- `tests/fixtures/*.pdf` and `public/samples/*.pdf` are generated by
  `scripts/make-reader-fixtures.mjs` (`npm run fixtures`) and committed so tests are
  deterministic. `public/pdfjs/` is generated from the pinned `pdfjs-dist` by
  `npm run sync-pdfjs` and committed; the smoke/reader tests fail if the worker or fonts
  are missing.
- The screenshots in `docs/media/`, `public/og-image.png` and `docs/media/metrics.json`
  were captured with one-off Playwright helper scripts (real preview build, real neural
  synthesis for the playing studio shot, real PDF.js rendering for
  `reader-two-column.png`). Those helpers were development tools and are not part of the
  repository or the test suite.
