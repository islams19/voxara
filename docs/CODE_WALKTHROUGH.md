# Voxara — code walkthrough for a hiring manager / technical reviewer

This document explains how Voxara is built, where the important code lives, and how the
parts fit together. It is written for someone who wants to understand the engineering
decisions quickly, without reading every file first.

> **One clarification about "connector for voice agents".** Voxara does not connect to an
> external voice-agent service, cloud API, or third-party agent platform — that would
> break the zero-cost, private, on-device requirement. The equivalent layer in this
> project is the **voice-engine connector**: the adapter layer that connects the UI
> (studio and paper reader) to the two local voice engines (Kokoro neural TTS in a Web
> Worker and the browser's Web Speech API). It is described in detail in §3. If an
> interviewer asks "where is your voice-agent connector?", I will point to `ReaderHost` +
> `NeuralClient` + `src/tts.worker.ts` + `DevicePlayer` and the host adapter in
> `src/main.ts`.

---

## 1. What the product does

Voxara is a static, browser-only text-to-speech speaking-avatar website with two modes:

1. **Studio** — type or paste a script, choose one of four animated SVG avatars and a
   voice, then play, pause, skip and watch sentence/word highlighting with lip-sync.
2. **Research Paper Reader** — open a local PDF (single- or two-column paper), read the
   actual paper aloud in human reading order with sentence-level highlighting on the
   rendered page, outline/transcript navigation, speed control, voice selection and a
   saved reading position.

There is no backend, no account, no analytics, no paid API and no PDF upload. The site is
plain static files (`dist/`) deployed on GitHub Pages. The only network requests are to
the same origin for the app's own JavaScript, fonts, PDF.js runtime and (on first neural
play) the self-hosted Kokoro model.

---

## 2. High-level architecture

```text
index.html
  └─ src/main.ts  ── studio state machine, playback, lip-sync frame loop,
                    preferences, keyboard routing, host bridge
       ├─ src/tts.worker.ts  ── Web Worker: Kokoro-82M q8 + ONNX Runtime Web (WASM)
       │       ▲  postMessage RPC (init / generate / cancel → progress / status / result / error)
       │       │
       ├─ src/neural.ts      ── NeuralClient: main-thread worker client (one shared model client)
       ├─ src/device.ts      ── DevicePlayer: Web Speech API adapter (device voices)
       ├─ src/text.ts        ── validation, sentence chunking, timing estimates
       ├─ src/highlight.ts   ── studio mirror highlighting + auto-scroll
       ├─ src/avatars.ts / rig.ts / visualizer.ts  ── avatars, lip-sync, stage effect
       └─ src/reader/
              ├─ ui.ts     ── reader controller, panels, page viewer, overlay, events, persistence UI
              ├─ player.ts ── ReaderPlayer + ReaderHost interface: sentence playback, cache/prefetch
              ├─ pdf.ts    ── lazy PDF.js load, text extraction, rendering, error/password handling
              ├─ paper.ts  ── PURE reading-order engine: layout detection, blocks, sections, sentences
              └─ store.ts  ── lightweight voxara.reader.v1 position metadata
```

Key architectural choice: **one neural model/client and one device-speech adapter are
shared by both modes**, while the reader owns its own playback/state/viewer code. A tiny
host interface keeps the reader decoupled from studio internals and still guarantees only
one mode speaks at a time.

### What this diagram means in plain English

Think of Voxara as one small app with two front doors (the **Studio** and the **Paper
Reader**) sharing one voice backstage.

- **`index.html`** is the page the browser opens. It contains the visible layout and loads
  the single JavaScript entry point.
- **`src/main.ts`** is the "brain" and coordinator. It starts the Studio, keeps track of
  whether audio is idle, loading, playing or paused, runs the animation loop for the
  avatar's mouth, saves user preferences, handles keyboard shortcuts, and connects the
  Paper Reader to the shared voice system. It is also the only place where the two modes
  are told not to speak at the same time.
- **`src/tts.worker.ts`** is a separate background thread (a Web Worker) that does the
  heavy AI work. It loads the Kokoro-82M speech model and ONNX Runtime (WebAssembly) once,
  turns text into WAV audio, and sends the audio back. Because it runs in the background,
  the page stays responsive while speech is generated.
- **`src/neural.ts`** (`NeuralClient`) is the phone line between the main page and that
  worker. It sends requests like "generate this sentence", passes along progress updates,
  matches each reply to the request that asked for it, supports cancellation, and restarts
  cleanly if the worker fails. Both Studio and Reader use this same client, so the model is
  downloaded and loaded only once.
- **`src/device.ts`** (`DevicePlayer`) is the adapter for the browser's built-in voices
  (the Web Speech API). It talks to `speechSynthesis`, reports start/end/error events,
  handles pause/resume, and ignores late events from old utterances.
- **`src/text.ts`** prepares Studio text: it checks the script, splits it into sentences,
  and estimates how long playback will take.
- **`src/highlight.ts`** highlights the sentence/word currently being spoken in the Studio
  editor and scrolls it into view.
- **`src/avatars.ts`, `src/rig.ts`, `src/visualizer.ts`** draw the animated avatar, move its
  mouth in time with the audio envelope, and render the visualizer effect on the stage.
- **`src/reader/`** is the whole Paper Reader, kept in its own folder:
  - **`ui.ts`** owns the reader screen: the file chooser, loading/lock/error states, the
    rendered PDF page, highlight overlay, outline, transcript, controls and saved position.
  - **`player.ts`** (`ReaderPlayer` + `ReaderHost`) plays a paper sentence by sentence,
    prepares the next sentence while the current one plays, caches audio, and asks the app
    for the current voice/settings through the small `ReaderHost` interface.
  - **`pdf.ts`** loads PDF.js only when a PDF is actually opened, extracts positioned text
    from each page, renders pages to the viewer, and turns password/corrupt/scanned errors
    into clear messages.
  - **`paper.ts`** is the pure reading-order engine. It takes the positioned text pieces and
    works out titles, columns, headings, paragraphs, tables, equations, footnotes and
    sentences in the order a human would read them — including sentences that continue
    across columns or pages. It has no browser or PDF.js dependencies, which makes it fast
    and easy to test.
  - **`store.ts`** saves only a tiny reading-position record under the separate
    `voxara.reader.v1` key (file fingerprint, page, sentence, zoom, speed) — never the PDF
    itself or its text.

**The flow in one sentence:** the user clicks Play → `main.ts` (or the reader's
`ReaderPlayer`) asks the shared `NeuralClient` for audio (or `DevicePlayer` for a browser
voice) → the worker generates the audio on-device → the main page plays it through a
hidden `<audio>` element while updating highlighting and lip-sync → the next sentence is
prepared in advance and old audio is released to keep memory low.

---

## 3. The voice-engine connector (the most important integration layer)

### 3.1 Where it lives

| Layer | File / symbol | Job |
| --- | --- | --- |
| Connector contract for the reader | `src/reader/player.ts` → `ReaderHost` | Lets `ReaderPlayer` ask for engine settings/voices and synthesize/cancel speech without knowing about the studio or any DOM. |
| Connector adapter | `src/main.ts` → object passed to `initReader({ ... })` | Wires the reader's `ReaderHost` to the app's shared `neural`, `devicePlayer`, engine/voice/volume state and `stopStudio()`. |
| Neural RPC client | `src/neural.ts` → `NeuralClient` | Spawns the worker lazily, maps request IDs to Promises, forwards progress/status, cancels pending work, recovers from worker crashes. |
| Neural engine implementation | `src/tts.worker.ts` | Loads Kokoro-82M q8 ONNX locally via `kokoro-js` + Transformers.js + ONNX Runtime Web; enforces same-origin fetches; returns WAV audio + a lip-sync envelope. |
| Device voice adapter | `src/device.ts` → `DevicePlayer` | Wraps `speechSynthesis` with start/boundary/end/error callbacks, token-safe cancel, pause/resume and rate limits. |
| Studio playback state | `src/main.ts` → `Session`, `startPlayback()`, `stopPlayback()`, `ensureNeuralChunk()`, `prefetchChunk()`, `disposeSession()` | Sentence-by-sentence studio playback, cache eviction, highlight/lip-sync integration. |
| Reader playback state | `src/reader/player.ts` → `ReaderPlayer` | Sentence loop for papers, prefetch/cache/evict, playbackRate speed, device speech, per-run cancellation, error mapping, reader↔studio exclusivity hooks. |

### 3.2 The `ReaderHost` interface (dependency inversion)

`ReaderPlayer` deliberately depends on a narrow interface instead of importing `main.ts`:

```ts
// Defines the connection between ReaderPlayer and the main application.
// Allows ReaderPlayer to work without directly depending on main.ts.
export interface ReaderHost {

  // Returns the currently selected speech engine.
  getEngine(): EngineKind;

  // Returns the ID of the selected voice.
  getVoiceId(): string;

  // Returns the volume level between 0 and 1.
  getVolume(): number;

  // Returns the selected device voice, or null if unavailable.
  getDeviceVoice(): SpeechSynthesisVoice | null;

  // Checks whether the device supports speech synthesis.
  isDeviceSpeechSupported(): boolean;

  // Checks whether the neural speech model is ready.
  isModelReady(): boolean;

  // Asynchronously generates neural speech from text.
  generateNeural(text: string, voice: string): Promise<NeuralResult>;

  // Cancels pending neural speech generation.
  cancelNeural(): void;

  // Stops the Studio's audio playback.
  stopStudio(): void;

  // Provides access to the device-based audio player.
  // Readonly prevents reassignment of this property.
  readonly devicePlayer: DevicePlayer;
}
```

The concrete adapter is created in `src/main.ts` when the reader initializes:

```ts
// Initializes the reader and provides access to application services.
reader = initReader({

  // Gets the currently selected speech engine.
  getEngine: () => engine,

  // Gets the currently selected voice ID.
  getVoiceId: () => voiceId,

  // Converts the volume from 0–100 to 0–1.
  getVolume: () => volume / 100,

  // Retrieves the currently selected device voice.
  getDeviceVoice: () => currentDeviceVoice(),

  // Checks whether device speech synthesis is supported.
  isDeviceSpeechSupported: () => isSpeechSupported(),

  // Checks whether the neural speech model is ready.
  isModelReady: () => modelReady,

  // Generates neural speech using the provided text and voice.
  generateNeural: (text, voice) => neural.generate(text, voice),

  // Cancels pending neural speech generation.
  cancelNeural: () => neural.cancelPending(),

  // Stops Studio playback to prevent overlapping audio.
  stopStudio: () => {

    // Stops playback if the Studio is not idle or is active.
    if (state !== 'idle' || active) stopPlayback();
  },

  // Shares the existing device audio player with the reader.
  devicePlayer,

  // Additional services for voice selection, engine selection,
  // and displaying notification messages.
  // ...device voice list/selection, setEngine, setVoice, showToast
});
```

Why this design is good for a hiring review:

- **Dependency inversion in practice** — the reader's playback engine is unit-testable and
  does not reach into global studio state.
- **One expensive resource** — both modes call the same `NeuralClient` instance, so there
  is only one worker, one ~88 MB model download and one loaded model in memory.
- **Explicit ownership** — `stopStudio()` is synchronous and called inside the user
  gesture before reader audio starts, so browser autoplay rules are respected and two
  voices can never play over each other. The studio calls `reader.stopForStudio()` before
  it starts.
- **Shared settings, separate playback** — voice, engine, volume and device-voice
  preferences are shared; the reader still gets its own hidden `<audio>` element
  (`#voxaraReaderAudio`), its own 0.5–3× speed and its own sentence cache.

### 3.3 How neural speech is implemented end to end

1. **UI gesture → main thread.** A click/Enter calls studio `startPlayback()` or reader
   `ReaderPlayer.play()`/`seek(..., play=true)`. For neural audio the main thread unlocks
   the appropriate `<audio>` element with a tiny silent WAV synchronously inside the
   gesture.
2. **`NeuralClient.generate(text, voice)`** (`src/neural.ts`) lazily spawns
   `src/tts.worker.ts` the first time it is needed. It stores a Promise under a numeric
   request ID and sends `{ type: 'generate', id, text, voice }`. Progress and synthesizing
   events call optional callbacks used by both studio loader UI and reader loader UI.
   `cancelPending()` rejects pending Promises with `AbortError` and sends `cancel`
   messages; `dispose()` terminates the worker and cleans up.
3. **Worker initialisation** (`src/tts.worker.ts`): on `init`, `configure(baseUrl)` sets
   Transformers.js to local-only models (`allowRemoteModels = false`), points ONNX Runtime
   Web at the self-hosted `ort/` WASM, uses single-threaded WASM (works on plain static
   hosting with no COOP/COEP headers), and **installs a fetch guard**. The guard rewrites
   Hugging Face voice-embedding URLs (hard-coded inside `kokoro-js`) to the local
   `models/kokoro/voices/` files and rejects every other cross-origin request. This makes
   the privacy promise structural rather than a guideline.
4. **Model loading:** `KokoroTTS.from_pretrained('kokoro', { dtype: 'q8', device: 'wasm', ... })`.
   The worker keeps an exact byte-size manifest of the model/tokenizer/config/voices so the
   progress ring cannot claim 100% while the big model is still downloading. The Promise is
   cached (one model load) and cleared on failure so a retry can work.
5. **Synthesis:** requests are serialized through a Promise queue. Each request checks a
   `cancelled` set before/after expensive steps, sends a `synthesizing` status, calls
   `tts.generate(text, { voice, speed: 1 })`, then encodes a 16-bit mono WAV
   (`encodeWav16`) and a 50 fps normalized loudness envelope (`buildEnvelope`). WAV and
   envelope buffers are transferred back to the main thread (zero-copy `postMessage`
   transferables).
6. **Main-thread playback:** the sender wraps the WAV in a Blob URL, caches it and plays
   it through `<audio>` (`#voxaraAudio` in studio, `#voxaraReaderAudio` in the reader).
   Speed is never baked into synthesis; it is applied live via `playbackRate` with
   `preservesPitch`, so changes are instant and the voice does not chipmunk. While a
   sentence plays, the next sentence is prefetched; older blob URLs are revoked
   (`evictBefore(index - 2)` in the reader, `evictBefore` in the studio) so memory stays
   bounded on long scripts.
7. **Lip-sync:** the studio animation loop samples the envelope at `audio.currentTime` to
   drive the avatar mouth (`src/rig.ts`); device mode uses a synthetic syllable/rhythm
   function because the Web Speech API exposes no samples. Highlighting in the studio uses
   estimated word timings inside exact sentence chunks; the reader highlights the whole
   current sentence using PDF provenance rectangles.

### 3.4 How device voices are implemented

`DevicePlayer` (`src/device.ts`) is the adapter around `window.speechSynthesis`:

- `speak(text, options, callbacks)` creates a `SpeechSynthesisUtterance`, applies selected
  voice/lang, rate, volume, maps `start`, `boundary`, `end`, `error` and maps error codes
  to user-facing messages.
- Every utterance gets a **token**; callbacks from a stale utterance (after cancel or a
  new utterance) are ignored. That prevents old end/error events from corrupting new
  state.
- `pause()`, `resume()`, `cancel()` and `setVolume()` wrap the browser API defensively.
  `resume()` is also called if the synthesizer is still `paused` before speaking, a real
  bug found while testing reader stop/restart/studio device flows.
- `DeviceSpeakOptions.maxRate` lets the studio keep its 2× cap while the reader requests
  up to 3× (actual engine limits vary; documented honestly).
- Voices are sorted (English first, local before network, alphabetical), labelled and
  loaded asynchronously with a `voiceschanged` listener/poll and bounded timeout.

### 3.5 Reader playback loop (`ReaderPlayer`)

`ReaderPlayer` (`src/reader/player.ts`) mirrors the studio's sentence-player design but is
independent:

- **State machine:** `idle | loading | generating | playing | paused | error`, surfaced on
  `#readerShell[data-playback]`.
- **Run tokens:** every play/seek/stop increments `this.run`; async continuations check
  `this.run !== run` and abort, which prevents stale generations from advancing playback.
- **Sentence loop:** `runLoop(from, run, engine)` iterates `ReadingUnit`s. For neural it
  ensures audio (caching Promise by unit index), prefetches `i + 1`, plays audio, evicts
  units before `i - 2`; for device it calls `speakDevice` through the shared
  `DevicePlayer`.
- **Transport semantics:** `play`, `pause`, `resume`, `stop` (keeps current sentence and
  highlight), `restart`, `seek`, `skipUnit`, `skipParagraph`. `play()` from idle/error
  uses `beginPlaybackGesture()` which calls `host.stopStudio()` and unlocks audio inside
  the click handler.
- **Speed:** clamps 0.5–3×, applies `playbackRate`, `preservesPitch` and volume; device
  utterances receive `maxRate: 3`.
- **Errors:** `describeReaderError()` turns browser audio errors, `NeuralError`
  (init vs generate, offline hint) and `DeviceSpeechError` codes into plain-language
  titles/details.
- **Voice/engine changes:** `onVoiceChanged()` applies new neural voice from the next
  sentence (or restarts the current sentence if nothing is audible yet); `onEngineChanged()`
  stops cleanly and reports whether it was busy. `onNeuralProgress` / `onNeuralSynthesizing`
  are forwarded from `main.ts` so the reader uses the same loader UI hooks.

### 3.6 Only one speaker at a time

- Reader start (`ReaderPlayer.beginPlaybackGesture`) → host `stopStudio()` → studio
  `stopPlayback()` synchronously inside the same click/keypress.
- Studio start (`startPlayback` in `src/main.ts`) → `reader?.stopForStudio()` before
  creating its session.
- Studio voice/engine/volume changes call reader hooks (`onStudioVoiceChanged`,
  `onStudioEngineChanged`, `onStudioVolumeChanged`, `syncFromStudio`) and the reader calls
  back into studio setters (`setEngine`, `setVoice`, `setDeviceVoice`) so the two UIs never
  drift out of sync.
- Keyboard routing in `onKeyDown`: `Esc` stops an active reader first, then studio; `Ctrl/⌘+Enter`
  controls the reader when focus is inside `#reader` or the reader is active, otherwise the
  studio.

This behavior is covered by dedicated tests, not just assumed.

---

## 4. PDF and reading-order pipeline (the other core subsystem)

### 4.1 Lazy PDF loading and safe extraction — `src/reader/pdf.ts`

- `loadReaderPdf(bytes, fileName, options)` dynamically `import('pdfjs-dist')` **only when
  a PDF is opened**, so the studio's initial page load never downloads the PDF runtime.
- All PDF.js runtime assets are self-hosted under `public/pdfjs/` (worker, CMaps, standard
  fonts, ICC, WASM decoders + licences) and configured explicitly
  (`cMapUrl`, `standardFontDataUrl`, `wasmUrl`, `iccUrl`). This keeps the strict production
  CSP (`default-src 'self'`) and avoids any CDN.
- It rejects empty, oversized (> 200 MB), non-PDF, damaged/truncated and scanned files with
  typed `ReaderPdfError` codes and friendly messages.
- Password-protected PDFs: `loadReaderPdf` passes `bytes.slice()` to PDF.js because PDF.js
  transfers the buffer it receives; the original bytes stay intact for retries. Password
  errors map to `password-required` / `password-incorrect` and the UI shows an inline lock
  panel. Passwords are never persisted.
- Each page is read at scale 1 into positioned `RawFragment` items (`text`, `x`, `xEnd`,
  `baselineY`, `fontSize`). These are pure data passed to the reading-order engine.
- `LoadedPdf` owns the PDF.js document handle and exposes `renderPage(pageIndex, ...)` for
  the viewer; `destroy()` releases it. If the plan has zero units and no page has a text
  layer, the code reports `scanned` rather than pretending; partial scans keep readable
  pages and mark image-only pages.

### 4.2 Pure reading-order engine — `src/reader/paper.ts`

`buildReadingPlan(inputPages)` is a pure function (no DOM, no PDF.js) so it can be tested
in milliseconds and reasoned about independently.

Pipeline:

1. `buildRows` groups text fragments into visual rows by baseline.
2. `estimateBodyFontSize` derives the dominant body font size.
3. `buildPageLines` detects single- vs two-column pages and the gutter, classifies each
   line as `single`, `left`, `right` or `span`, and orders lines geometrically: spanning
   title/authors/header first, then the left column top-to-bottom, then the right column
   top-to-bottom, then spanning footnotes; then the next page. Because order comes from
   x/y geometry, shuffling the PDF content stream does not change the reading plan (tested).
4. `buildBlocks` groups lines into blocks and classifies them (`title`, `authors`,
   `heading`, `paragraph`, `equation`, `table`, `footnote`); `mergeContinuationParagraphs`
   joins sentences continuing across columns/pages; `detectTitleAndAuthors` handles front
   matter.
5. Headings create `PaperSection`s with page and unit ranges for the outline.
6. `buildUnits` splits blocks into sentence-level `ReadingUnit`s while preserving
   provenance: each unit has `rects: PaperRect[]` with page coordinates for every fragment
   (including rectangles on both columns and both pages for a cross-boundary sentence), plus
   `blockIndex`, `sectionIndex`, `kind`, `words`, and sanitised `speech`/`deviceText` copies.
   The UI uses `rects` to draw the highlight overlay and for click hit-testing; the player
   uses `text`/`speech`/`deviceText` for speech and display.

### 4.3 Reader controller and viewer — `src/reader/ui.ts`

`initReader(host)` returns a `ReaderController` and owns the `#reader` section:

- Panels/states: `empty | loading | lock | error | workspace` via
  `#readerShell[data-state]`; hidden panels are enforced with `[hidden] { display: none !important; }`.
- Drag & drop / file picker reads the file into bytes locally; bundled samples are fetched
  only when requested.
- Loading progress, password lock form, typed errors with recovery action and focus
  management.
- Workspace: rendered PDF canvas (`LoadedPdf.renderPage`) with a positioned highlight
  overlay, page navigation, zoom 50–300% and fit-width, page label, sentence progress,
  outline (sections) and transcript (unit buttons with `aria-current`), follow-along
  auto-scroll/auto page-flip, start-from-page/read-from-page, click hit-testing on the page,
  skip sentence/paragraph and all transport/status controls.
- Persistence: whenever the reading position/page/zoom/speed changes, `store.ts` saves a
  small metadata record under a separate key `voxara.reader.v1`. On reopening the same PDF
  (matched by fingerprint) it restores page, unit, zoom, speed and shows a resume notice.
  No PDF bytes or extracted text are stored.

### 4.4 Lightweight persistence — `src/reader/store.ts`

Two separate storage contracts:

- Studio preferences: `voxara.prefs.v1` — only the eight UI preferences.
- Reader position: `voxara.reader.v1` — version, file name, fingerprint, unit index, page,
  zoom, speed, total pages/units, update time. Written only after a paper successfully
  opens; wrong/old/corrupt records are ignored; errors and scanned PDFs write nothing.

---

## 5. Most important code objects at a glance

| Object / function | File | Why it matters |
| --- | --- | --- |
| `NeuralClient` | `src/neural.ts` | Promise-based RPC to the TTS worker; one worker/model shared by both modes; cancellation and crash recovery. |
| `tts.worker.ts` (worker scope) | `src/tts.worker.ts` | Runs Kokoro-82M q8 ONNX fully on-device; local fetch guard; fixed progress manifest; WAV + lip-sync envelope. |
| `DevicePlayer` | `src/device.ts` | Web Speech API adapter with token-safe callbacks, pause/resume, rate limits. |
| `ReaderHost` / `ReaderPlayer` | `src/reader/player.ts` | Connector interface and independent reader playback engine with cache/prefetch, speed, device/neural switching and exclusivity. |
| `ReaderUiHost` / `initReader` / `ReaderController` | `src/reader/ui.ts` | Adapter contract from reader to app; full viewer/controls/transcript/outline/persistence controller. |
| `buildReadingPlan` + data types | `src/reader/paper.ts` | Pure geometry-based reading-order engine; single/two-column detection, block classification, section/unit building, cross-column/page stitching, highlight provenance. |
| `LoadedPdf` / `loadReaderPdf` / `ReaderPdfError` | `src/reader/pdf.ts` | Lazy self-hosted PDF.js integration; local extraction/rendering; password/corrupt/scanned handling. |
| `voxara.reader.v1` store functions | `src/reader/store.ts` | Minimal, separate, validated reading-position persistence. |
| Studio `Session`, `startPlayback`, `stopPlayback`, `ensureNeuralChunk`, `prefetchChunk`, `evictBefore` | `src/main.ts` | Studio state machine, sentence cache/eviction, voice/engine settings, reader bridge, keyboard routing. |
| `initReader({...})` host adapter | `src/main.ts` | The actual "connector" wiring reader to shared voice engines/settings/exclusivity. |
| `prepareScript` / validation | `src/text.ts` | Script validation, sentence segmentation, duration estimates used by studio UI. |
| `HighlightController` | `src/highlight.ts` | Studio mirror highlighting + synchronized auto-scroll. |
| `AvatarRig` / `StageVisualizer` | `src/rig.ts`, `src/visualizer.ts` | Lip-sync motion, blinking/head/poses and canvas visualizer. |

---

## 6. How correctness, privacy and zero-cost were engineered

- **Privacy by construction:** no backend; no third-party scripts/fonts/CDNs; strict CSP
  (`default-src 'self'`, no `unsafe-inline`/`unsafe-eval`); worker fetch guard blocks
  cross-origin requests and redirects Hugging Face paths to self-hosted voices; PDF.js
  assets self-hosted; PDFs parsed/rendered entirely in the tab; `localStorage` holds only
  preferences and lightweight reader metadata; text is rendered via `textContent`/attributes.
- **Zero-cost and licensing checked:** Kokoro-82M (Apache-2.0), `kokoro-js`/Transformers.js,
  ONNX Runtime Web (MIT), PDF.js (Apache-2.0) and fonts are all open-source and bundled
  locally; no paid API, cloud service, trial, credit card or usage-based billing exists.
  Licences/notices are recorded in `THIRD_PARTY_NOTICES.md` and `public/pdfjs/` keeps the
  PDF.js/CMap/font/WASM licence files.
- **Memory discipline:** sentence audio exists as Blob URLs and is revoked on stop/finish/
  restart/voice change; old sentences are evicted; the model is downloaded once and cached
  by the browser; the PDF is parsed only when opened and held in memory only while open.
- **Failure honesty:** invalid/corrupted/truncated/encrypted/scanned PDFs get specific
  messages and recovery actions; no fake OCR; model download failures show retry and
  device-voice fallback; browser audio errors are mapped to readable guidance.
- **Accessibility:** semantic landmarks/headings, labelled controls, ARIA live status,
  progressbar/slider values, keyboard shortcuts, focus management, `aria-current` on the
  active transcript unit, axe-core checks in light/dark, responsive layouts from 360 px to
  1920 px with ≥ 44 px touch targets.

---

## 7. How the work was tested and verified

- **Layered testing:** pure reading-order unit tests (`tests/reader-plan.spec.ts`, 13),
  browser end-to-end tests with real PDF.js and generated PDF fixtures
  (`tests/reader.spec.ts`, 21), existing studio UI/device/failure/neural suites
  (`ui`, `device`, `failure`, `neural`, 37), cross-browser/deployment smoke
  (`tests/smoke.spec.ts`, 2).
- **No stubbing of the hard parts:** neural tests run real Kokoro-82M + ONNX Runtime WASM;
  reader tests parse/render real PDFs with the real self-hosted PDF.js worker. A
  deterministic speech-stub and Blob tracker are used only where headless browsers cannot
  provide real device voices or where memory release must be counted.
- **Fixtures generated from known content** (`scripts/make-reader-fixtures.mjs`) so tests
  can assert exact sentence order/counts/rectangles and cover two-column, single-column,
  cross-column/cross-page sentences, hyphenation, equations, tables, footnotes, scans,
  partial scans, encryption, corruption and truncation.
- **Final results (1 Jan 2027):** Chromium 73/73 passed in 6 min 48 s (2 workers); Firefox
  smoke 2/2 local and live; WebKit reader render smoke 1/1 local and live; live smoke
  Chromium+Firefox 4/4; live key files 27/27 byte-identical by SHA-256. Headless WebKit on
  Windows has no audio backend, so real Safari audio remains an honest unverified item.
  Details, per-suite timings, bugs found/fixed and limitations are in
  `docs/TESTING_REPORT.md`.

---

## 8. What I would highlight in an interview

1. **I separated policy from mechanism.** The reading-order engine is a pure function over
   geometry, the reader player depends on a small `ReaderHost` interface, and the UI host
   adapter owns shared app state. That made the complex behavior testable and kept the two
   modes from leaking into each other.
2. **I treated the privacy/zero-cost constraint as an architecture requirement.** The
   worker fetch guard, self-hosted PDF.js assets, strict CSP and storage allowlist are code,
   not just documentation — and tests assert no third-party requests, no CSP violations and
   no paper text in storage.
3. **I used real engines in tests and built deterministic fixtures around them.** Reading
   order, highlighting rectangles, playback order, speeds, cache eviction and persistence
   are verified against known PDF content, not hand-waved.
4. **I chased failures to root cause.** Examples: PDF.js transferring the input buffer broke
   password retry (fixed with `bytes.slice()`); a paused `speechSynthesis` blocked the next
   utterance (fixed in `DevicePlayer`); `[hidden]` panels were overridden by CSS; the
   loader prematurely hit 100%; parallel real-WASM tests starved each other (fixed by
   capping workers at 2 and deterministic test synchronization without weakening app
   assertions).
5. **I documented limits plainly.** No OCR; layout analysis is heuristic; neural voices are
   English-only; word-level highlighting in the studio is approximate; Safari audio was not
   verifiable in this environment. Knowing and stating those boundaries is part of the
   engineering.
