# Third-party notices

Voxara's own source code and original SVG artwork are licensed under the [MIT License](LICENSE).
The site bundles or redistributes the following third-party components. Their licences
apply to those components.

## Runtime assets shipped in this repository / the deployed site

| Component | Version / files | Licence | Source |
| --- | --- | --- | --- |
| **Kokoro-82M v1.0 ONNX** (model `onnx/model_quantized.onnx`, `config.json`, `tokenizer.json`, `tokenizer_config.json`, `voices/*.bin`) | v1.0, q8 quantized; 12 voice embeddings | **Apache-2.0** | <https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX> (original model: <https://huggingface.co/hexgrad/Kokoro-82M>) |
| **ONNX Runtime Web** (`ort-wasm-simd-threaded.jsep.mjs`, `ort-wasm-simd-threaded.jsep.wasm`) | 1.22.0-dev.20250409-89f8206ba4 (via `@huggingface/transformers`) | **MIT** | <https://github.com/microsoft/onnxruntime> |
| **Manrope** variable font (`@fontsource-variable/manrope`) | 6.0.0, self-hosted woff2 subsets | **SIL Open Font License 1.1** | <https://fontsource.org/fonts/manrope> · <https://github.com/sharanda/manrope> |
| **Instrument Serif** (`@fontsource/instrument-serif`) | 6.0.0, self-hosted woff2 | **SIL Open Font License 1.1** | <https://fontsource.org/fonts/instrument-serif> |

## JavaScript libraries bundled into the production build

| Component | Version | Licence | Source |
| --- | --- | --- | --- |
| `kokoro-js` | 1.2.1 | Apache-2.0 | <https://www.npmjs.com/package/kokoro-js> |
| `@huggingface/transformers` | 3.8.1 | Apache-2.0 | <https://github.com/huggingface/transformers.js> |
| `onnxruntime-web` (transitive) | 1.22.0-dev.20250409-89f8206ba4 | MIT | <https://github.com/microsoft/onnxruntime> |

## Icons

| Component | Usage | Licence | Source |
| --- | --- | --- | --- |
| **Lucide** icon paths | A subset of the inline SVG icon sprite in `index.html` (play, pause, stop, volume, shield, etc.); the remaining icons are original | **ISC** | <https://lucide.dev> · <https://github.com/lucide-icons/lucide> |

## Build and test tooling (not redistributed in the site)

| Component | Version | Licence |
| --- | --- | --- |
| Vite | 8.4.6 | MIT |
| TypeScript | 7.1.2 | Apache-2.0 |
| Playwright / `@playwright/test` | 1.66.1 | Apache-2.0 |
| `@axe-core/playwright` (axe-core) | 4.14.1 | MPL-2.0 / MIT (axe-core) |
| `@types/node` | 26.6.12 | MIT |

## Notes

- **Kokoro-82M** is distributed under the Apache License 2.0. The model files under
  `public/models/kokoro/` are an unmodified copy fetched from the Hugging Face repository
  above (see `scripts/fetch-assets.mjs`, which verifies byte sizes).
- **ONNX Runtime Web** is redistributed unmodified from the `onnxruntime-web` package's
  `dist/` folder. Its MIT licence text is available in the upstream repository.
- **Fonts** are self-hosted so the site makes no third-party network requests. The SIL OFL
  permits bundling and redistribution; the fonts are unmodified.
- **Device voices** are provided by the user's browser and operating system through the
  standard Web Speech API; no voice data is bundled or redistributed by Voxara for that
  engine.
- Full licence texts for the above are available from the linked upstream projects and
  inside `node_modules/<package>/LICENSE*` after `npm install`.
