import { defineConfig } from 'vite';

/** Venus and Titan (venus.html, titan.html): their own small dev server and build, apart from the game. */
export default defineConfig({
  base: './',
  publicDir: false,
  cacheDir: '.vite-venus',
  server: { port: 5195, strictPort: true, fs: { allow: ['.', '../node_modules'] }, watch: { ignored: [`${process.cwd().replace(/\\/g, '/')}/Moon-*/**`] } },
  build: { target: 'es2022', outDir: 'dist-venus', rollupOptions: { input: ['venus.html', 'titan.html'] }, chunkSizeWarningLimit: 3000 },
});
