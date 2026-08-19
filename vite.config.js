import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The SPA build. Everything under src/ compiles to dist/; lib/ and api/ are the
// server and are not touched by this.
//
// `publicDir` was switched off while public/ held the hand-written operational
// pages, which Vite would otherwise have copied into dist/ and used to shadow
// the app's own routes. Every one of those pages is a route now and public/ is
// gone, so the default is back: drop a favicon or an image in public/ and it
// will be copied as you would expect.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // Split the libraries every page shares into stable, cacheable chunks
        // so an app change does not invalidate the whole download. Anything
        // used by a single route is left to Rollup, so it stays scoped to that
        // route rather than being dragged into the shell.
        manualChunks(id) {
          if (!id.includes('node_modules')) return
          if (id.includes('react-dom') || id.includes('/react/')
            || id.includes('react-router') || id.includes('scheduler')) return 'react-vendor'
          if (id.includes('@astryxdesign')) return 'astryx'
        },
      },
    },
  },
  server: {
    // `npm run dev` runs Vite and the API server side by side. The SPA calls
    // /api/* relative, so it has to reach the real server rather than 404 in
    // Vite's own dev server.
    proxy: { '/api': { target: 'http://localhost:3000', changeOrigin: true } },
  },
})
