import { defineConfig } from 'vite';

// base './' so assets resolve under the HA ingress path (/api/hassio_ingress/<token>/), and under /j/ for the movie
// night guest page (guest.html, served at /j/<token> by the guest listener: ./assets → /j/assets).
const server = `http://127.0.0.1:${process.env.JAMFIN_PORT ?? 8099}`;
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: { input: { main: 'index.html', guest: 'guest.html' } },
  },
  server: {
    // IPv4 loopback: Node's fetch (smoke test, UI tests) resolves localhost to 127.0.0.1 first.
    host: process.env.JAMFIN_VITE_HOST ?? '127.0.0.1',
    port: Number(process.env.JAMFIN_VITE_PORT ?? 5173),
    proxy: {
      '/api': { target: server, ws: true },
      '/art': { target: server },
    },
  },
});
