import solid from '@solidjs/vite-plugin'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [solid()],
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
