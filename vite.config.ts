import { defineConfig } from 'vite'
import type { Server } from 'node:http'
import { attachRooms } from './server/rooms.ts'

export default defineConfig({
  server: { port: 5173, strictPort: true },
  build: { chunkSizeWarningLimit: 1000 },
  plugins: [
    {
      // In development the room server shares Vite's port, so there is only one process to run.
      name: 'game-rooms',
      configureServer(server) {
        if (server.httpServer) attachRooms(server.httpServer as Server)
      },
    },
  ],
})
