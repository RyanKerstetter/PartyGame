import { defineConfig } from 'vite'

// In development the browser talks only to Vite, which forwards the lobby API and Geckos signaling to the game server on
// the same machine. In production the game server serves the built pages itself.
const gameServer = `http://127.0.0.1:${process.env.PORT ?? '9210'}`
const webPort = Number(process.env.CLIENT_PORT ?? 5180)

export default defineConfig({
  server: {
    host: true,
    port: webPort,
    strictPort: true,
    allowedHosts: true,
    proxy: { '/api': gameServer, '/.wrtc': gameServer },
  },
})
