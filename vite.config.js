import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    tailwindcss(),
    react()
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
      '@packages': path.resolve(import.meta.dirname, './src')
    }
  },
  server: {
    // Keep backend files ignored from Vite HMR watcher so server restarts or
    // writes under backend/ do not trigger a full page reload mid-request.
    watch: {
      ignored: ['**/backend/**']
    },
    host: true,
    // Vite does not read PORT on its own. The editor's preview tool assigns a
    // free port through it when 5173 is taken by another dev server; a plain
    // `npm run dev` still gets 5173. strictPort only when a port was assigned,
    // so Vite binds exactly that one instead of drifting to the next free port
    // where the preview would never find it.
    port: process.env.PORT ? Number(process.env.PORT) : 5173,
    strictPort: Boolean(process.env.PORT),
    proxy: {
      '/api': {
        target: process.env.VITE_API_URL || 'http://127.0.0.1:5000',
        changeOrigin: true,
        secure: false,
        configure: (proxy) => {
          proxy.on('error', (_err, _req, res) => {
            if (res && !res.headersSent) {
              res.writeHead(503, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: 'Backend service unavailable on port 5000' }));
            }
          });
        }
      }
    }
  }
})
