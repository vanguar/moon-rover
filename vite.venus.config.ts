import { defineConfig } from 'vite';

/** The Venus trial patch (venus.html): its own small dev server and build, apart from the game. */
export default defineConfig({
  base: './',
  publicDir: false,
  cacheDir: '.vite-venus',
  server: { port: 5195, strictPort: true, fs: { allow: ['.', '../Moon/node_modules'] } },
  build: { target: 'es2022', outDir: 'dist-venus', rollupOptions: { input: 'venus.html' }, chunkSizeWarningLimit: 3000 },
});
