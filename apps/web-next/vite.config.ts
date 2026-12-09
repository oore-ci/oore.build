import { fileURLToPath } from 'node:url'
import solid from '@solidjs/vite-plugin'
import { defineConfig } from 'vite'

// The demo build reuses the dataset and request handlers of apps/web. Those
// files import each other through `@/`, so the alias points at that app.
const webSrc = fileURLToPath(new URL('../web/src/', import.meta.url))

export default defineConfig({
  plugins: [solid()],
  resolve: {
    alias: [
      { find: /^web-src\//, replacement: webSrc },
      { find: /^@\//, replacement: webSrc },
    ],
  },
  optimizeDeps: { exclude: ['@ui-sdk/core'] },
  server: {
    proxy: {
      '/v1': {
        target: process.env.OORED_URL || 'http://127.0.0.1:8787',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    target: 'es2022',
    manifest: true,
    cssCodeSplit: false,
    // Every browser the es2022 target reaches preloads modules itself.
    modulePreload: { polyfill: false },
  },
})
