import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false, // registered from src/app/pwa.ts so we can show an update prompt
      includeAssets: ['icons/icon.svg', 'icons/apple-touch-icon.png'],
      manifest: {
        name: 'Unmeasured — Family Recipe Vault',
        short_name: 'Unmeasured',
        description: "Keep your family's unwritten recipes, in their own voices.",
        lang: 'en',
        start_url: '/vault',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        background_color: '#FAF6F0',
        theme_color: '#FAF6F0',
        categories: ['food', 'lifestyle'],
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: '/icons/icon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
      },
      workbox: {
        // App shell + locale bundles are precached so the UI opens in Airplane Mode.
        // Recipe media is NOT cached here: Dexie media_cache (keyed by media_id) owns it.
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/share\//, /^\/spike\//],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  server: { port: 5173 },
  // ~240 KB gzipped, precached once by the service worker. Route-level splitting can come with Phase 2.
  build: { chunkSizeWarningLimit: 900 },
});
