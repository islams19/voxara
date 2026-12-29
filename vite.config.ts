import { defineConfig, type Plugin } from 'vite';

/**
 * Adds a strict Content-Security-Policy only to production builds.
 * The dev server needs inline styles for HMR, so it runs without the meta tag.
 */
function contentSecurityPolicy(): Plugin {
  return {
    name: 'voxara-csp',
    apply: 'build',
    transformIndexHtml(html) {
      const csp = [
        "default-src 'self'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "style-src 'self'",
        "img-src 'self' data: blob:",
        // `data:` is needed for tiny font subsets that Vite inlines into the CSS bundle.
        "font-src 'self' data:",
        "media-src 'self' blob: data:",
        "worker-src 'self' blob:",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'none'",
      ].join('; ');
      return html.replace(
        '<!--CSP-->',
        `<meta http-equiv="Content-Security-Policy" content="${csp}" />`,
      );
    },
  };
}

/**
 * onnxruntime-web contains a `new URL('ort-wasm-*.wasm', import.meta.url)`
 * fallback that makes Vite emit a second, hashed copy of the 21 MB WASM binary.
 * Voxara configures `wasmPaths` to the self-hosted copy in /public/ort, so the
 * emitted duplicate is never requested. Strip it to keep the deployment lean.
 */
function stripRedundantOrtWasm(): Plugin {
  return {
    name: 'voxara-strip-ort-wasm',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const key of Object.keys(bundle)) {
        if (/^assets\/ort-wasm-.*\.wasm$/.test(key)) {
          const item = bundle[key];
          if (item.type === 'asset') {
            delete bundle[key];
            console.log(`  removed redundant ORT wasm asset ${key} (using /ort/ copy instead)`);
          }
        }
      }
    },
  };
}

export default defineConfig({
  base: '/voxara/',
  plugins: [contentSecurityPolicy(), stripRedundantOrtWasm()],
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 2500,
  },
  server: {
    port: 5173,
  },
  preview: {
    port: 4173,
  },
});
