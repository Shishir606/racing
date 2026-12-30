import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'

// Build step: compress the game once here, so a sleeping server doesn't have to each time it wakes.
const DIST = join(import.meta.dirname, '../dist')
for (const entry of readdirSync(DIST, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || /\.(br|gz)$/.test(entry.name)) continue
  const path = join(entry.parentPath, entry.name), plain = readFileSync(path)
  writeFileSync(`${path}.gz`, gzipSync(plain))
  writeFileSync(`${path}.br`, brotliCompressSync(plain))
}
