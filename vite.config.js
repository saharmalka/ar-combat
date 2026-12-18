import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
          tfjs: ['@tensorflow/tfjs', '@tensorflow-models/coco-ssd'],
          net: ['peerjs']
        }
      }
    }
  },
  server: { host: true }
});
