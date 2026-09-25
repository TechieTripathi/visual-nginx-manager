import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    // The API checks the Host header, so forward it as localhost.
    proxy: { '/api': { target: 'http://127.0.0.1:5170', changeOrigin: true } },
  },
});
