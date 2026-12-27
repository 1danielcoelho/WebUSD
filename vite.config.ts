import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // works under any path, such as /WebUSD/ on GitHub Pages
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  server: { watch: { ignored: ['**/.deps/**'] } },
});
