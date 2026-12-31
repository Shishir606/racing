import { readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, relative, sep } from 'node:path'
import { attachRooms } from './rooms.ts'

// Production server: the built game and the race rooms on one port. Run `npm run build` first.
const DIST = join(import.meta.dirname, '../dist')
const PORT = Number(process.env.PORT) || 3000
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.glb': 'model/gltf-binary',
}

// The build is small, so it is held in memory, already compressed by compress.ts. Only these exact paths can be served.
const files = new Map<string, { type: string; cache: string; plain: Buffer; gzip: Buffer; br: Buffer }>()
for (const entry of readdirSync(DIST, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || /\.(br|gz)$/.test(entry.name)) continue
  const path = join(entry.parentPath, entry.name)
  const url = '/' + relative(DIST, path).split(sep).join('/')
  const plain = readFileSync(path)
  files.set(url, {
    type: TYPES[extname(path)] ?? 'application/octet-stream',
    // Asset names contain a content hash, so they can be cached forever.
    cache: url.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    plain, gzip: readFileSync(`${path}.gz`), br: readFileSync(`${path}.br`),
  })
}
const home = files.get('/index.html')
if (!home) throw new Error('dist/index.html is missing. Run "npm run build" first.')
files.set('/', home)

const server = createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0]
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return }
  if (path === '/healthz') { res.end('ok'); return }
  const file = files.get(path)
  if (!file) { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found'); return }
  const accepts = String(req.headers['accept-encoding'] ?? '')
  const encoding = /\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) ? 'gzip' : undefined
  const body = file[encoding ?? 'plain']
  if (encoding) res.setHeader('Content-Encoding', encoding)
  res.writeHead(200, { 'Content-Type': file.type, 'Cache-Control': file.cache, 'Content-Length': body.length, Vary: 'Accept-Encoding' })
  res.end(req.method === 'HEAD' ? undefined : body)
})

const rooms = attachRooms(server, { rejectOtherUpgrades: true })
server.listen(PORT, '0.0.0.0', () => console.log(`Racing on port ${PORT}`))

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    rooms.close()
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 5000).unref()
  })
}
