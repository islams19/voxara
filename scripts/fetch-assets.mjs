#!/usr/bin/env node
/**
 * Downloads the self-hosted AI voice assets used by Voxara.
 *
 * - Kokoro-82M v1.0 ONNX (Apache-2.0), quantized q8 (~92 MB)
 * - 12 selected English voice embeddings (~0.5 MB each)
 * - ONNX Runtime Web WASM files copied from node_modules
 *
 * Everything is served from the same origin as the website, so the app needs
 * no API keys, no accounts, and no third-party network requests at runtime.
 *
 * Usage: node scripts/fetch-assets.mjs [--force]
 */
import { createWriteStream, existsSync, mkdirSync, copyFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MODEL_BASE = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main';
const MODEL_DIR = join(ROOT, 'public', 'models', 'kokoro');
const ORT_DIR = join(ROOT, 'public', 'ort');
const FORCE = process.argv.includes('--force');

export const VOICES = [
  'af_heart', 'af_bella', 'af_nicole', 'af_sarah', 'af_sky',
  'am_michael', 'am_fenrir', 'am_onyx', 'am_puck',
  'bf_emma', 'bf_isabella', 'bm_george',
];

const MODEL_FILES = [
  { remote: 'config.json', local: 'config.json', size: 44 },
  { remote: 'tokenizer.json', local: 'tokenizer.json', size: 3497 },
  { remote: 'tokenizer_config.json', local: 'tokenizer_config.json', size: 113 },
  { remote: 'onnx/model_quantized.onnx', local: 'onnx/model_quantized.onnx', size: 92361116 },
  ...VOICES.map((v) => ({ remote: `voices/${v}.bin`, local: `voices/${v}.bin`, size: 522240 })),
];

const ORT_FILES = [
  'ort-wasm-simd-threaded.jsep.mjs',
  'ort-wasm-simd-threaded.jsep.wasm',
];

async function download(file) {
  const dest = join(MODEL_DIR, file.local);
  mkdirSync(dirname(dest), { recursive: true });
  if (!FORCE && existsSync(dest)) {
    const existing = statSync(dest).size;
    if (existing === file.size) {
      console.log(`  = ${file.local} (cached, ${(existing / 1048576).toFixed(2)} MB)`);
      return;
    }
  }
  const url = `${MODEL_BASE}/${file.remote}`;
  process.stdout.write(`  ↓ ${file.local} ... `);
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
  const got = statSync(dest).size;
  if (got !== file.size) throw new Error(`Size mismatch for ${file.local}: expected ${file.size}, got ${got}`);
  console.log(`done (${(got / 1048576).toFixed(2)} MB)`);
}

console.log('Fetching Kokoro neural voice assets (Apache-2.0)...');
for (const file of MODEL_FILES) await download(file);

console.log('Copying ONNX Runtime Web WASM runtime...');
mkdirSync(ORT_DIR, { recursive: true });
for (const name of ORT_FILES) {
  const src = join(ROOT, 'node_modules', 'onnxruntime-web', 'dist', name);
  if (!existsSync(src)) throw new Error(`Missing ${src}. Run npm install first.`);
  copyFileSync(src, join(ORT_DIR, name));
  console.log(`  = ort/${name}`);
}

console.log('\nAll assets ready in public/models/kokoro and public/ort.');
