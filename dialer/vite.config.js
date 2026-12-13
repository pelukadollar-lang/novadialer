import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    minify: 'esbuild',
    sourcemap: false,
    // Separar chunks grandes: el browser cachea vendor independiente del código de la app.
    // Si solo cambia Dialer.jsx, el browser ya tiene react/sip en caché → carga instantánea.
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        entryFileNames: '[hash].js',
        chunkFileNames: '[hash].js',
        assetFileNames: '[hash].[ext]',
        manualChunks(id) {
          // React core + DOM → chunk separado (cambia muy poco, se cachea largo)
          if (id.includes('node_modules/react') || id.includes('node_modules/react-dom') || id.includes('node_modules/scheduler')) {
            return 'vendor-react';
          }
          // SIP.js y dependencias VoIP → chunk propio
          if (id.includes('node_modules/sip') || id.includes('node_modules/jssip') || id.includes('node_modules/@jssip')) {
            return 'vendor-sip';
          }
          // Resto de node_modules → vendor genérico
          if (id.includes('node_modules')) {
            return 'vendor';
          }
        },
      },
    },
  },
  esbuild: {
    // Elimina todos los console.* y debugger del bundle final
    drop: ['console', 'debugger'],
    // Ofuscación máxima de esbuild
    minifyIdentifiers: true,
    minifySyntax: true,
    minifyWhitespace: true,
    legalComments: 'none',  // elimina todos los comentarios
  },
  server: {
    port: 3000,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
});
