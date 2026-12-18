import react from '@vitejs/plugin-react';

/** Gleiche Einstellungen für alle kleinen Nido Apps. Beim Entwickeln gehen /api und /ws an den echten Server. */
export const nidoApp = (port) => ({
  base: './',
  plugins: [react()],
  resolve: { dedupe: ['react', 'react-dom'] },
  server: { port, strictPort: true, proxy: { '/api': 'http://localhost:8080', '/ws': { target: 'ws://localhost:8080', ws: true } } },
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' }
});
