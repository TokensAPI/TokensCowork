/**
 * The console, served at /admin/ from its build in ../admin/console/ (not committed; the Docker
 * image builds it). Every file under assets/ is named by its content hash, and nothing is
 * inlined: the console's CSP allows only same-origin scripts and styles (script-src 'self';
 * style-src 'self'), so no inline <script>, no inline <style> and no module-preload polyfill.
 *
 * `npm run dev` proxies the API and the shared console files (Tabler, brand.css, the logo) to the
 * local QA server, ops/market-dev.mjs (MARKET_DEV_ORIGIN, default http://127.0.0.1:8788).
 */
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import type { ProxyOptions } from 'vite'
import vue from '@vitejs/plugin-vue'

const backend = process.env.MARKET_DEV_ORIGIN || 'http://127.0.0.1:8788'
// The market only accepts cookie writes from its own origin; the dev proxy speaks for it.
const proxy: ProxyOptions = {
  target: backend,
  changeOrigin: true,
  configure: (server) => {
    server.on('proxyReq', (request) => request.setHeader('origin', backend))
  },
}

export default defineConfig({
  base: '/admin/console/',
  // /admin/assets/... in a template is the shared console files at run time, not a module to bundle.
  plugins: [vue({ template: { transformAssetUrls: { includeAbsolute: false } } })],
  // '@/…' is src/: a module's files import the common layer by one name wherever they sit.
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    outDir: fileURLToPath(new URL('../admin/console', import.meta.url)),
    emptyOutDir: true,
    assetsDir: 'assets',
    // Everything is a file of its own: an inlined data: script or style would be refused by the CSP.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    sourcemap: false,
    target: 'es2022',
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    // The docs center's Markdown renderer, which the console shares, lives in ../admin/assets.
    fs: { allow: ['..'] },
    proxy: { '/api': proxy, '/admin/assets': proxy },
  },
  test: {
    environment: 'happy-dom',
    include: ['src/**/*.test.ts'],
    restoreMocks: true,
    // The first page a test opens compiles Element Plus's components on the way; that is not the page being slow.
    testTimeout: 30000,
    // Element Plus's per-component style imports are CSS files: run it through Vite, not Node.
    server: { deps: { inline: ['element-plus'] } },
  },
})
