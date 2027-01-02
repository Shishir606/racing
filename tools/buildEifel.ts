/**
 * Makes the Eifel Grand Prix map, `src/eifel.ts`, from public data:
 *
 *   node tools/buildEifel.ts
 *
 * The layout and grandstands are those of the Nürburgring's Grand Prix circuit, © OpenStreetMap contributors, ODbL:
 * https://www.openstreetmap.org/relation/38567
 * The heights are the state's 1 m laser survey, © GeoBasis-DE / LVermGeoRP 2025, dl-de/by-2-0:
 * https://geoshop.rlp.de/opendata-dgm1.html
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

type Flat = [east: number, north: number]
const OUT = join(import.meta.dirname, '../src/eifel.ts')
const CIRCUIT = 38567, START_LINE = 3099078401, AREA = '50.3215,6.930,50.3395,6.953'
/** Survey tiles to read, in whole kilometres. */
const EAST = [352, 353, 354], NORTH = [5576, 5577, 5578]
/** Metres between the control points written out, and between the heights of the land. */
const SPACING = 10, CELL = 100
/** How far along the road to average away jitter in the mapped line and in the survey, in metres. */
const SMOOTH_LINE = 9, SMOOTH_HEIGHT = 14
/** Dips shorter than this are underpasses, in metres. */
const BRIDGE = 60
/** Radius of the sharpest bend allowed, in metres. The game's barriers stand 12.5 m out and would cross inside a tighter one. */
const TIGHTEST = 18

async function get(url: string, init?: RequestInit) {
  const response = await fetch(url, init)
  if (!response.ok) throw new Error(`${response.status} from ${url}`)
  return Buffer.from(await response.arrayBuffer())
}

// ---------- Layout ----------
/** Latitude and longitude to metres in UTM zone 32N, which the survey uses. */
function utm({ lat, lon }: { lat: number; lon: number }): Flat {
  const a = 6378137, f = 1 / 298.257222101, k = 0.9996, e = f * (2 - f), e1 = e / (1 - e)
  const p = (lat * Math.PI) / 180, l = ((lon - 9) * Math.PI) / 180
  const N = a / Math.sqrt(1 - e * Math.sin(p) ** 2), T = Math.tan(p) ** 2, C = e1 * Math.cos(p) ** 2, A = Math.cos(p) * l
  const M = a * ((1 - e / 4 - (3 * e ** 2) / 64 - (5 * e ** 3) / 256) * p
    - ((3 * e) / 8 + (3 * e ** 2) / 32 + (45 * e ** 3) / 1024) * Math.sin(2 * p)
    + ((15 * e ** 2) / 256 + (45 * e ** 3) / 1024) * Math.sin(4 * p) - ((35 * e ** 3) / 3072) * Math.sin(6 * p))
  return [
    500000 + k * N * (A + ((1 - T + C) * A ** 3) / 6 + ((5 - 18 * T + T ** 2 + 72 * C - 58 * e1) * A ** 5) / 120),
    k * (M + N * Math.tan(p) * (A ** 2 / 2 + ((5 - T + 9 * C + 4 * C ** 2) * A ** 4) / 24 + ((61 - 58 * T + T ** 2 + 600 * C - 330 * e1) * A ** 6) / 720)),
  ]
}

const query = `[out:json];relation(${CIRCUIT});out geom;node(${START_LINE});out;way[building=grandstand](${AREA});out geom;`
const { elements } = JSON.parse((await get('https://overpass-api.de/api/interpreter', {
  method: 'POST', body: new URLSearchParams({ data: query }), headers: { 'User-Agent': 'track-builder/1.0' },
})).toString())
const pieces: Flat[][] = elements[0].members.filter((m: { type: string }) => m.type === 'way').map((m: { geometry: [] }) => m.geometry.map(utm))

const apart = (a: Flat, b: Flat) => Math.hypot(a[0] - b[0], a[1] - b[1])
const mapped = pieces.shift()!
while (pieces.length) {
  const next = pieces.findIndex((piece) => apart(piece[0], mapped.at(-1)!) < 0.1)
  if (next < 0) throw new Error('The circuit has a gap')
  mapped.push(...pieces.splice(next, 1)[0].slice(1))
}
if (apart(mapped[0], mapped.at(-1)!) > 0.1) throw new Error('The circuit is not a loop')

/** Walk round a closed line in equal steps of about `step`, beginning near `from`. */
function walk(line: Flat[], step: number, from: Flat) {
  const at = [0]
  for (let i = 1; i < line.length; i++) at.push(at[i - 1] + apart(line[i - 1], line[i]))
  const length = at.at(-1)!, count = Math.round(length / step)
  const point = (s: number): Flat => {
    const wrapped = ((s % length) + length) % length, i = Math.max(1, at.findIndex((v) => v >= wrapped))
    const f = (wrapped - at[i - 1]) / (at[i] - at[i - 1])
    return [0, 1].map((k) => line[i - 1][k] + (line[i][k] - line[i - 1][k]) * f) as Flat
  }
  let start = 0
  for (let s = 0; s < length; s++) if (apart(point(s), from) < apart(point(start), from)) start = s
  return Array.from({ length: count }, (_, i) => point(start + (i / count) * length))
}

/** Gaussian average of values around a loop; `reach` is in steps. */
function smooth(values: number[], reach: number) {
  const n = values.length, span = Math.ceil(reach * 3)
  return values.map((_, i) => {
    let sum = 0, weights = 0
    for (let k = -span; k <= span; k++) {
      const w = Math.exp(-0.5 * (k / reach) ** 2)
      sum += values[(i + k + n) % n] * w; weights += w
    }
    return sum / weights
  })
}

const FINE = 2
const fine = walk(mapped, FINE, utm(elements[1]))
const [east, north] = [0, 1].map((k) => smooth(fine.map((p) => p[k]), SMOOTH_LINE / FINE))

// Ease open any bend that is too tight, leaving the rest as mapped.
const around = (list: number[], i: number) => list[(i + list.length) % list.length]
function radius(i: number) {
  const [a, b, c] = [i - 2, i, i + 2].map((k): Flat => [around(east, k), around(north, k)])
  const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2
  return (apart(a, b) * apart(b, c) * apart(a, c)) / (4 * area)
}
for (let round = 0; ; round++) {
  const tight = east.flatMap((_, i) => (radius(i) < TIGHTEST ? [i] : []))
  if (!tight.length) break
  if (round === 2000) throw new Error('A bend is too tight to ease open')
  const near = new Set(tight.flatMap((i) => Array.from({ length: 21 }, (_, k) => (i + k - 10 + east.length) % east.length)))
  for (const list of [east, north]) {
    const eased = [...near].map((i) => [i, (around(list, i - 2) + around(list, i) * 2 + around(list, i + 2)) / 4])
    for (const [i, value] of eased) list[i] = value
  }
}

// ---------- Heights ----------
/** Unpack TIFF's flavour of LZW. */
function unpack(data: Buffer, size: number) {
  const out = Buffer.alloc(size)
  let table: Buffer[] = [], width = 9, bits = 0, held = 0, at = 0, last: Buffer | undefined
  const reset = () => { table = Array.from({ length: 258 }, (_, i) => Buffer.from([i & 255])); width = 9; last = undefined }
  for (const byte of data) {
    held = ((held << 8) | byte) & 0xffffff; bits += 8
    if (bits < width) continue
    bits -= width
    const code = (held >> bits) & ((1 << width) - 1)
    if (code === 257) break
    if (code === 256) { reset(); continue }
    const entry: Buffer = table[code] ?? Buffer.concat([last!, last!.subarray(0, 1)])
    at += entry.copy(out, at)
    if (last) table.push(Buffer.concat([last, entry.subarray(0, 1)]))
    last = entry
    width = table.length >= 2047 ? 12 : table.length >= 1023 ? 11 : table.length >= 511 ? 10 : 9
  }
  if (at !== size) throw new Error('A survey tile is damaged')
  return out
}

/** Read one 1000 by 1000 tile of heights, northern row first. */
function readTile(file: Buffer) {
  const tags = new Map<number, number[]>()
  for (let i = 0, o = file.readUInt32LE(4); i < file.readUInt16LE(o); i++) {
    const e = o + 2 + i * 12, type = file.readUInt16LE(e + 2), count = file.readUInt32LE(e + 4)
    if (type !== 3 && type !== 4) continue
    const bytes = type === 3 ? 2 : 4, start = count * bytes > 4 ? file.readUInt32LE(e + 8) : e + 8
    tags.set(file.readUInt16LE(e), Array.from({ length: count }, (_, k) => file.readUIntLE(start + k * bytes, bytes)))
  }
  const one = (tag: number) => tags.get(tag)?.[0]
  if (one(256) !== 1000 || one(257) !== 1000 || one(259) !== 5 || one(317) !== 2 || one(339) !== 3) throw new Error('Unexpected survey format')
  const rows = one(278)!, heights = new Float32Array(1e6), whole = new Uint32Array(heights.buffer)
  tags.get(273)!.forEach((offset, strip) => {
    const here = Math.min(rows, 1000 - strip * rows) * 1000
    const raw = unpack(file.subarray(offset, offset + tags.get(279)![strip]), here * 4)
    // Each value is stored as the difference from its neighbour.
    for (let i = 0; i < here; i++) whole[strip * rows * 1000 + i] = raw.readUInt32LE(i * 4) + (i % 1000 ? whole[strip * rows * 1000 + i - 1] : 0)
  })
  return heights
}

const tiles = new Map<string, Float32Array>()
await Promise.all(EAST.flatMap((e) => NORTH.map(async (n) => {
  tiles.set(`${e},${n}`, readTile(await get(`https://geobasis-rlp.de/data/dgm1/current/tif/dgm1_32_${e}_${n}_1_rp_2025.tif`)))
})))
/** Average height of a square `size` metres wide. */
function survey(e: number, n: number, size: number) {
  let sum = 0, count = 0
  for (let x = Math.round(e - size / 2); x <= e + size / 2; x++) for (let y = Math.round(n - size / 2); y <= n + size / 2; y++) {
    const height = tiles.get(`${Math.floor(x / 1000)},${Math.floor(y / 1000)}`)?.[(999 - (y % 1000)) * 1000 + (x % 1000)]
    if (height !== undefined && height > 0) { sum += height; count++ }
  }
  if (!count) throw new Error(`No survey at ${e}, ${n}`)
  return sum / count
}

// ---------- Write ----------
const middle = [east, north].map((v) => Math.round((Math.min(...v) + Math.max(...v)) / 2))
// The survey leaves bridges out, so the road would dive into the underpasses. Fill any dip too narrow to be a real one.
const ground = east.map((e, i) => survey(e, north[i], 5)), half = Math.round(BRIDGE / 2 / FINE)
const sweep = (list: number[], pick: (...v: number[]) => number) =>
  list.map((_, i) => pick(...Array.from({ length: half * 2 + 1 }, (_, k) => around(list, i + k - half))))
const filled = sweep(sweep(ground, Math.max), Math.min)
filled.forEach((h, i) => { if (h - ground[i] > 1 && filled[i - 1] - ground[i - 1] <= 1) console.log(`Bridged a ${(Math.max(...filled.slice(i, i + half * 2).map((v, k) => v - ground[i + k]))).toFixed(1)} m dip at ${i * FINE} m`) })
const height = smooth(filled, SMOOTH_HEIGHT / FINE)
const base = Math.floor(Math.min(...height))
// The game's x runs west and its z north, so the map on screen has north at the top.
const line = walk([...east.map((e, i): Flat => [e, north[i]]), [east[0], north[0]]], SPACING, [east[0], north[0]])
const points = line.map((p) => {
  let near = 0
  east.forEach((e, i) => { if (apart([e, north[i]], p) < apart([east[near], north[near]], p)) near = i })
  return [middle[0] - p[0], height[near] - base, p[1] - middle[1]].map((v) => Number(v.toFixed(1)))
})

/** Grandstands by where they stand along the lap, which side they are on and how close they come. */
const stands = elements.slice(2).map(({ geometry }: { geometry: { lat: number; lon: number }[] }) => {
  const n = east.length
  const spots = walk(geometry.map(utm), 4, utm(geometry[0])).map((p) => {
    let near = 0
    east.forEach((e, i) => { if (apart([e, north[i]], p) < apart([east[near], north[near]], p)) near = i })
    const b = (near + 1) % n
    const left = (north[b] - north[near]) * (east[near] - p[0]) + (east[b] - east[near]) * (p[1] - north[near]) > 0
    return { near, left, away: apart([east[near], north[near]], p) }
  })
  // Measured from one of its own points, a stand across the start line still has a first and a last.
  const from = spots[0].near, order = spots.map((s) => ({ ...s, along: ((s.near - from + n * 1.5) % n) - n / 2 })).sort((a, b) => a.along - b.along)
  // Where the track loops back, some points are nearer to its other side. Keep the stretch that most of them face.
  const groups = [[order[0]]]
  for (const s of order.slice(1)) {
    if (s.along - groups.at(-1)!.at(-1)!.along > 60 / FINE) groups.push([s])
    else groups.at(-1)!.push(s)
  }
  const facing = groups.sort((a, b) => b.length - a.length)[0]
  const lap = (v: number) => Number(((((from + v) % n) + n) % n / n).toFixed(4))
  const side = facing.filter((s) => s.left).length * 2 > facing.length ? 1 : -1
  return [lap(facing[0].along), lap(facing.at(-1)!.along), side, Math.round(Math.min(...facing.map((s) => s.away)))]
}).sort((a: number[], b: number[]) => a[0] - b[0])

const edge = [EAST, NORTH].map((km, k) => Math.floor(Math.min(middle[k] - km[0] * 1000, (km.at(-1)! + 1) * 1000 - middle[k]) / CELL))
const rows = Array.from({ length: edge[1] * 2 + 1 }, (_, r) => Array.from({ length: edge[0] * 2 + 1 }, (_, c) =>
  Math.round(survey(middle[0] - (c - edge[0]) * CELL, middle[1] + (r - edge[1]) * CELL, 60) - base)))

const wrapped = <T>(list: T[], per: number) => Array.from({ length: Math.ceil(list.length / per) }, (_, i) => list.slice(i * per, i * per + per))
writeFileSync(OUT, `// Made by tools/buildEifel.ts; edit that instead.
// Layout © OpenStreetMap contributors. This data is available under the ODbL: https://opendatacommons.org/licenses/odbl/
// Heights © GeoBasis-DE / LVermGeoRP 2025, dl-de/by-2-0, www.lvermgeo.rlp.de [data edited]
import type { Point, Venue } from './maps.ts'

export const EIFEL_POINTS: Point[] = [
${wrapped(points, 6).map((some) => `  ${some.map((p) => `[${p.join(', ')}]`).join(', ')},`).join('\n')}
]

/** Height of the surrounding land every ${CELL} m: each row runs along x, and the middle number is at 0, 0. */
export const EIFEL_LAND = [
${rows.map((row) => `  [${row.join(', ')}],`).join('\n')}
]

export const EIFEL_STANDS: Venue['stands'] = [
${stands.map((s: number[]) => `  [${s.join(', ')}],`).join('\n')}
]
`)
console.log(`${points.length} points, ${Math.round(line.length * SPACING)} m, ${Math.round(Math.max(...height) - Math.min(...height))} m of climb, land ${rows[0].length} by ${rows.length}, base ${base} m`)
