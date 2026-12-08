/// <reference types="vitest/config" />
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

const PDF_DATA = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];

// pdf.js fetches its cmaps, fonts and image decoders while it reads a file.
// they are copied out of the package into static/pdfjs, which git ignores
function pdfData(): Plugin {
  return {
    name: 'pdf-data',
    // before sveltekit lists the static files, or a first build on a fresh
    // clone leaves them out of the service worker
    config: {
      order: 'pre',
      handler() {
        const from = 'node_modules/pdfjs-dist';
        const version = JSON.parse(readFileSync(`${from}/package.json`, 'utf8')).version;
        const stamp = 'static/pdfjs/version.txt';
        if (existsSync(stamp) && readFileSync(stamp, 'utf8') === version) return;
        for (const dir of PDF_DATA) cpSync(`${from}/${dir}`, `static/pdfjs/${dir}`, { recursive: true });
        writeFileSync(stamp, version);
      }
    }
  };
}

// the sync server from compose.dev.yaml, under the app's own address: the app then
// takes http://localhost:5173 as its server and the browser never checks cors.
// /_/ and not /_, which would catch sveltekit's /_app files too
const SYNC_DEV_SERVER = process.env.SYNC_DEV_SERVER || 'http://127.0.0.1:8090';
const syncProxy = {
  '/api': SYNC_DEV_SERVER,
  '/_/': SYNC_DEV_SERVER
};

export default defineConfig({
  plugins: [pdfData(), tailwindcss(), sveltekit()],
  worker: {
    format: 'es'
  },
  build: {
    // pdf-lib alone is about 540 kB, it only loads for a pdf export
    chunkSizeWarningLimit: 600
  },
  server: {
    // other devices on the network, a tablet with a pen above all, reach pnpm dev too
    host: true,
    watch: {
      // pdfs and notebooks people keep next to the checkout must not trigger reloads
      ignored: ['**/*.pdf', '**/*.png', '**/*.jpg', '**/*.brainotes']
    },
    proxy: syncProxy
  },
  preview: {
    host: true,
    proxy: syncProxy
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node'
  }
});
