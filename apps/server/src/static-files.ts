import { existsSync, readdirSync, readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join, relative, sep } from 'node:path'

const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
}

// Serves the built client. The files are read once, at the start, so a request can only ever get one of them: its path
// is looked up, never opened. With no build (as in development, where Vite serves the pages) there is nothing to serve.
export class StaticFiles {
  private readonly files = new Map<string, { type: string; cacheControl: string; body: Buffer }>()

  constructor(folder: string) {
    if (!existsSync(folder)) return
    for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const file = join(entry.parentPath, entry.name)
      const path = `/${relative(folder, file).split(sep).join('/')}`
      this.files.set(path, {
        type: CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
        // Vite puts a hash of the contents in the names under assets/, so those never change.
        cacheControl: path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        body: readFileSync(file),
      })
    }
    const index = this.files.get('/index.html')
    if (index) this.files.set('/', index)
  }

  get size(): number {
    return this.files.size
  }

  // Whether the request was for one of the files, and so has been answered.
  serve(request: IncomingMessage, response: ServerResponse, path: string): boolean {
    if (request.method !== 'GET' && request.method !== 'HEAD') return false
    const file = this.files.get(path)
    if (!file) return false
    response.writeHead(200, {
      'Content-Type': file.type,
      'Content-Length': file.body.length,
      'Cache-Control': file.cacheControl,
    })
    response.end(request.method === 'HEAD' ? undefined : file.body)
    return true
  }
}
