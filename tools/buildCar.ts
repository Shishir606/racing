/**
 * Turns the original car model into the small one the game ships:
 *
 *   node tools/buildCar.ts path/to/free_1975_porsche_911_930_turbo.glb
 *
 * It drops badges, stickers and maker's lettering, merges parts by material, makes a detailed and a light
 * version, and shrinks the textures. Needs `cwebp` (brew install webp). The original is by Lionsharp Studios,
 * CC BY 4.0: https://sketchfab.com/3d-models/free-1975-porsche-911-930-turbo-8568d9d14a994b9cae59499f0dbed21e
 */
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { deflateSync, inflateSync, crc32 } from 'node:zlib'
import * as THREE from 'three'
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
// @ts-expect-error three ships this without types
import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js'

const source = process.argv[2]
if (!source) throw new Error('Usage: node tools/buildCar.ts path/to/original.glb')
const OUT = join(import.meta.dirname, '../src/assets/car.glb')
/** Metres per unit of the original: a touch over life size, which reads better on a wide track. */
const SCALE = 0.76
/** Positions are stored as whole numbers of this many metres. */
const GRID = 1 / 8192

// ---------- Read the original ----------
const file = readFileSync(source)
const jsonLength = file.readUInt32LE(12)
const gltf = JSON.parse(file.toString('utf8', 20, 20 + jsonLength))
const binary = 28 + jsonLength
const TYPES = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array } as const
const SIZES: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }

function read(index: number) {
  const a = gltf.accessors[index], v = gltf.bufferViews[a.bufferView], n = SIZES[a.type]
  const T = TYPES[a.componentType as keyof typeof TYPES], width = T.BYTES_PER_ELEMENT
  const start = binary + (v.byteOffset ?? 0) + (a.byteOffset ?? 0), stride = v.byteStride ?? n * width
  const out = new T(a.count * n), bytes = new Uint8Array(out.buffer)
  for (let i = 0; i < a.count; i++) bytes.set(file.subarray(start + i * stride, start + i * stride + n * width), i * n * width)
  return { array: out, size: n }
}

interface Part { node: string; mesh: string; material: string; geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }
const parts: Part[] = []
function walk(index: number, parent: THREE.Matrix4, parentName: string) {
  const node = gltf.nodes[index], matrix = parent.clone()
  if (node.matrix) matrix.multiply(new THREE.Matrix4().fromArray(node.matrix))
  if (node.mesh !== undefined) {
    for (const p of gltf.meshes[node.mesh].primitives) {
      const geometry = new THREE.BufferGeometry()
      for (const [name, key] of [['position', 'POSITION'], ['normal', 'NORMAL'], ['uv', 'TEXCOORD_0']]) {
        const { array, size } = read(p.attributes[key])
        geometry.setAttribute(name, new THREE.BufferAttribute(array, size))
      }
      geometry.setIndex(new THREE.BufferAttribute(read(p.indices).array, 1))
      parts.push({ node: parentName, mesh: node.name, material: gltf.materials[p.material].name, geometry, matrix })
    }
  }
  for (const child of node.children ?? []) walk(child, matrix, node.name)
}
// The outermost node only rescales the whole model for display.
for (const child of gltf.nodes[gltf.scenes[0].nodes[0]].children) walk(child, new THREE.Matrix4().makeRotationX(-Math.PI / 2), '')

// ---------- Sort the parts ----------
const DROP_MATERIALS = ['930_stickers', '930_wunderbaum', 'coat', 'material_0']
const DROP_NODES = [
  'Plane.011_25', // "turbo" script
  'Plane.010_26', // bonnet crest
  'Cylinder.006_20', // aerial, too thin to draw cleanly
  'Circle.048_52', // stray valve cap
]
const MATERIALS: Record<string, string> = {
  paint: 'paint', '930_plastics': 'trim', '930_chromes': 'chrome', '930_lights': 'lamps', '930_lights_refraction': 'lamps',
  glass: 'glass', black: 'interior', plate: 'plate', '930_rim': 'rim', '930_tire': 'tyre',
}
const FRONT = 'Circle.051_37', REAR = 'Circle.050_51' // the left wheels; the right ones are the same, turned round
const origin = (node: string) => new THREE.Vector3().setFromMatrixPosition(parts.find((p) => p.node === node)!.matrix)
const front = origin(FRONT), rear = origin(REAR)
const centre = (front.z + rear.z) / 2
const radius = (node: string) => {
  const g = parts.find((p) => p.node === node && p.material === '930_tire')!
  g.geometry.computeBoundingBox()
  return g.geometry.boundingBox!.max.y * new THREE.Vector3().setFromMatrixScale(g.matrix).y
}
const ground = front.y - radius(FRONT)

const groups = new Map<string, THREE.BufferGeometry[]>()
for (const part of parts) {
  if (DROP_MATERIALS.includes(part.material) || DROP_NODES.includes(part.node)) continue
  const wheel = part.material === '930_rim' || part.material === '930_tire'
  if (wheel && part.node !== FRONT && part.node !== REAR) continue
  const g = part.geometry.clone()
  if (wheel) g.applyMatrix4(new THREE.Matrix4().makeScale(...new THREE.Vector3().setFromMatrixScale(part.matrix).multiplyScalar(SCALE).toArray()))
  else g.applyMatrix4(new THREE.Matrix4().makeScale(SCALE, SCALE, SCALE).multiply(new THREE.Matrix4().makeTranslation(0, -ground, -centre)).multiply(part.matrix))
  const name = MATERIALS[part.material] + (wheel ? (part.node === FRONT ? 'Front' : 'Rear') : '')
  groups.set(name, [...(groups.get(name) ?? []), g])
}

// ---------- Simplify ----------
await MeshoptSimplifier.ready
function simplify(g: THREE.BufferGeometry, triangles: number, error: number, flags: ('Prune' | 'Permissive')[]) {
  const position = g.attributes.position.array as Float32Array, count = g.attributes.position.count
  const look = new Float32Array(count * 5)
  for (let i = 0; i < count; i++) {
    look.set([g.attributes.normal.getX(i), g.attributes.normal.getY(i), g.attributes.normal.getZ(i), g.attributes.uv.getX(i), g.attributes.uv.getY(i)], i * 5)
  }
  const [index]: [Uint32Array] = MeshoptSimplifier.simplifyWithAttributes(
    new Uint32Array(g.index!.array), position, 3, look, 5, [0.4, 0.4, 0.4, 0.5, 0.5], null, triangles * 3, error, flags)
  // Keep only the vertices still in use.
  const remap = new Map<number, number>()
  const order = Array.from(index, (i) => { if (!remap.has(i)) remap.set(i, remap.size); return remap.get(i)! })
  const out = new THREE.BufferGeometry()
  for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2]] as const) {
    const from = g.attributes[name].array, to = new Float32Array(remap.size * size)
    for (const [a, b] of remap) for (let k = 0; k < size; k++) to[b * size + k] = from[a * size + k]
    out.setAttribute(name, new THREE.BufferAttribute(to, size))
  }
  return out.setIndex(order)
}
/** Most triangles each part may keep, in the detailed and the light version. */
const BUDGET: Record<string, [number, number]> = {
  paint: [30000, 6500], trim: [14000, 3200], chrome: [4500, 700], lamps: [2600, 500], glass: [1600, 500], interior: [2200, 500],
  plate: [536, 536], rimFront: [2600, 420], rimRear: [2600, 420], tyreFront: [1500, 320], tyreRear: [1500, 320],
}
const meshes: { name: string; material: string; geometry: THREE.BufferGeometry }[] = []
for (const [name, [full, light]] of Object.entries(BUDGET)) {
  const whole = mergeVertices(mergeGeometries(groups.get(name)!)!, 1e-5)
  const material = name.replace(/Front|Rear/, '')
  // Trim lies flush on the paint. Raise it slightly, so simplifying either one can't make it sink in,
  // and a little more at the stone guards ahead of the rear wheels, where the bodywork curves the most.
  if (material === 'trim') for (let i = 0, { position, normal } = whole.attributes; i < position.count; i++) {
    const guard = Math.abs(position.getX(i)) > 0.6 ? Math.exp(-(((position.getZ(i) + 0.65) / 0.28) ** 2)) : 0
    const lift = 0.005 + 0.011 * guard
    position.setXYZ(i, position.getX(i) + normal.getX(i) * lift, position.getY(i) + normal.getY(i) * lift, position.getZ(i) + normal.getZ(i) * lift)
  }
  meshes.push({ name, material, geometry: simplify(whole, full, 0.0015, ['Prune']) }, { name: `${name}Light`, material, geometry: simplify(whole, light, 0.01, ['Prune', 'Permissive']) })
}

// ---------- Textures ----------
interface Picture { width: number; height: number; /** RGBA */ data: Uint8Array }
const image = (i: number) => {
  const v = gltf.bufferViews[gltf.images[gltf.textures[i].source].bufferView], start = binary + (v.byteOffset ?? 0)
  return decode(file.subarray(start, start + v.byteLength))
}
function decode(png: Buffer): Picture {
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20), n = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[png[25]]
  if (png[24] !== 8 || !n || png[28]) throw new Error('Unexpected kind of PNG')
  const chunks: Record<string, Buffer[]> = {}
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at)
    ;(chunks[png.toString('latin1', at + 4, at + 8)] ??= []).push(png.subarray(at + 8, at + 8 + length))
    at += length + 12
  }
  const palette = chunks.PLTE?.[0], clear = chunks.tRNS?.[0]
  const raw = inflateSync(Buffer.concat(chunks.IDAT)), row = width * n, pixels = new Uint8Array(row * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)]
    for (let x = 0; x < row; x++) {
      const a = x >= n ? pixels[y * row + x - n] : 0, b = y ? pixels[(y - 1) * row + x] : 0, c = x >= n && y ? pixels[(y - 1) * row + x - n] : 0
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c)
      const guess = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]
      pixels[y * row + x] = raw[y * (row + 1) + 1 + x] + guess
    }
  }
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    const p = i * n, grey = n < 3
    if (palette) { const c = pixels[i]; data.set([...palette.subarray(c * 3, c * 3 + 3), clear?.[c] ?? 255], i * 4); continue }
    data.set([pixels[p], pixels[grey ? p : p + 1], pixels[grey ? p : p + 2], n === 4 ? pixels[p + 3] : n === 2 ? pixels[p + 1] : 255], i * 4)
  }
  return { width, height, data }
}
function encode({ width, height, data }: Picture) {
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) raw.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1)
  const chunk = (type: string, body: Buffer) => {
    const out = Buffer.alloc(body.length + 12)
    out.writeUInt32BE(body.length); out.write(type, 4, 'latin1'); out.set(body, 8)
    out.writeUInt32BE(crc32(out.subarray(4, body.length + 8)), body.length + 8)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header.set([8, 6], 8)
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))])
}

/** Paint out lettering by blending straight down across a box, given as fractions of the picture. */
function wipe(p: Picture, x0: number, x1: number, y0: number, y1: number) {
  const top = Math.round(y0 * p.height), bottom = Math.round(y1 * p.height)
  for (let x = Math.round(x0 * p.width); x < x1 * p.width; x++) for (let y = top; y < bottom; y++) for (let k = 0; k < 4; k++) {
    const at = (row: number) => p.data[(row * p.width + x) * 4 + k]
    p.data[(y * p.width + x) * 4 + k] = at(top) + (at(bottom) - at(top)) * ((y - top) / (bottom - top))
  }
  return p
}
/** Smear a wheel's outer ring around its centre: mouldings survive, lettering doesn't. */
function smear(p: Picture, inner: number, normals = false) {
  const { width: w, data } = p, bins = Math.ceil(w * 0.75), sum = new Float64Array(bins * 4), hits = new Float64Array(bins)
  const each = (visit: (i: number, r: number, cos: number, sin: number) => void) => {
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
      const dx = x + 0.5 - w / 2, dy = y + 0.5 - w / 2, r = Math.hypot(dx, dy)
      if (r >= inner * w) visit((y * w + x) * 4, Math.floor(r), dx / r, dy / r)
    }
  }
  // Slopes in a normal map are turned to point outwards before averaging. Its green axis runs up the picture.
  each((i, r, cos, sin) => {
    const a = data[i] - 128, b = 128 - data[i + 1]
    const v = normals ? [a * cos + b * sin, b * cos - a * sin, data[i + 2], 255] : data.subarray(i, i + 4)
    for (let k = 0; k < 4; k++) sum[r * 4 + k] += v[k]
    hits[r]++
  })
  each((i, r, cos, sin) => {
    const [a, b, c, d] = [0, 1, 2, 3].map((k) => sum[r * 4 + k] / hits[r])
    data.set(normals ? [128 + a * cos, 128 - a * sin, c, 255] : [a, b, c, d], i)
  })
  return p
}

const temporary = mkdtempSync(join(tmpdir(), 'car-'))
let encoded = 0
async function webp(p: Picture, size: number, quality = 80) {
  const out = join(temporary, `${encoded++}.webp`), png = `${out}.png`
  writeFileSync(png, encode(p))
  await promisify(execFile)('cwebp', ['-quiet', '-q', String(quality), '-alpha_q', '90', '-m', '6', '-sharp_yuv', '-resize', String(size), '0', png, '-o', out])
  return readFileSync(out)
}
const grey = (p: Picture, channel: number) => {
  for (let i = 0; i < p.data.length; i += 4) p.data[i] = p.data[i + 1] = p.data[i + 2] = p.data[i + channel]
  return p
}
const lamps = (p: Picture) => wipe(wipe(p, 0.03, 0.97, 0.915, 0.985), 0.45, 0.72, 0.535, 0.578)
const jobs = {
  paintShade: webp(wipe(grey(image(19), 0), 0.165, 0.22, 0.6, 0.655), 1024),
  trim: webp(image(1), 512), trimSurface: webp(image(2), 512),
  chrome: webp(image(17), 512), chromeSurface: webp(image(18), 512),
  lamps: webp(lamps(image(12)), 1024, 85), lampsNormal: webp(lamps(image(14)), 512, 85),
  glass: webp(image(15), 512, 85),
  rim: webp(smear(image(6), 0.31), 512), rimSurface: webp(smear(image(7), 0.31), 512),
  tyre: webp(smear(image(9), 0.4), 512), tyreNormal: webp(smear(image(11), 0.4, true), 512, 85),
}
const textures = Object.fromEntries(await Promise.all(Object.entries(jobs).map(async ([name, job]) => [name, await job] as const)))
rmSync(temporary, { recursive: true })

// ---------- Write ----------
const views: object[] = [], accessors: object[] = [], blobs: Buffer[] = []
let offset = 0
function view(data: ArrayBufferView, target?: number, byteStride?: number) {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength), padded = Buffer.alloc(Math.ceil(bytes.length / 4) * 4)
  padded.set(bytes)
  blobs.push(padded)
  views.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, ...(target && { target }), ...(byteStride && { byteStride }) })
  offset += padded.length
  return views.length - 1
}
const names = Object.keys(textures), slot = (name: string) => ({ index: names.indexOf(name) })
const materials = [
  { name: 'paint', occlusionTexture: slot('paintShade') },
  { name: 'trim', pbrMetallicRoughness: { baseColorTexture: slot('trim'), metallicRoughnessTexture: slot('trimSurface') } },
  { name: 'chrome', pbrMetallicRoughness: { baseColorTexture: slot('chrome'), metallicRoughnessTexture: slot('chromeSurface') } },
  { name: 'lamps', alphaMode: 'BLEND', normalTexture: slot('lampsNormal'), pbrMetallicRoughness: { baseColorTexture: slot('lamps') } },
  { name: 'glass', alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorTexture: slot('glass') } },
  { name: 'interior' }, { name: 'plate' },
  { name: 'rim', occlusionTexture: slot('rimSurface'), pbrMetallicRoughness: { baseColorTexture: slot('rim'), metallicRoughnessTexture: slot('rimSurface') } },
  { name: 'tyre', normalTexture: slot('tyreNormal'), pbrMetallicRoughness: { baseColorTexture: slot('tyre') } },
]
const output = meshes.map(({ name, material, geometry: g }) => {
  const count = g.attributes.position.count, at = g.attributes
  const position = new Int16Array(count * 4), normal = new Int8Array(count * 4), uv = new Uint16Array(count * 2)
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) {
      const v = Math.round(at.position.array[i * 3 + k] / GRID)
      position[i * 4 + k] = v
      min[k] = Math.min(min[k], v); max[k] = Math.max(max[k], v)
      normal[i * 4 + k] = Math.round(at.normal.array[i * 3 + k] * 127)
    }
    for (let k = 0; k < 2; k++) uv[i * 2 + k] = Math.round(THREE.MathUtils.clamp(at.uv.array[i * 2 + k], 0, 1) * 65535)
  }
  const add = (a: object) => accessors.push(a) - 1
  console.log(name.padEnd(16), String(g.index!.count / 3).padStart(6), 'triangles', String(count).padStart(6), 'vertices')
  return {
    name,
    primitives: [{
      attributes: {
        POSITION: add({ bufferView: view(position, 34962, 8), componentType: 5122, count, type: 'VEC3', min, max }),
        NORMAL: add({ bufferView: view(normal, 34962, 4), componentType: 5120, normalized: true, count, type: 'VEC3' }),
        TEXCOORD_0: add({ bufferView: view(uv, 34962), componentType: 5123, normalized: true, count, type: 'VEC2' }),
      },
      indices: add({ bufferView: view(new Uint16Array(g.index!.array), 34963), componentType: 5123, count: g.index!.count, type: 'SCALAR' }),
      material: materials.findIndex((m) => m.name === material),
    }],
  }
})
if (meshes.some((m) => m.geometry.attributes.position.count > 65535)) throw new Error('A part has too many vertices for short indices')
const images = names.map((name) => ({ name, mimeType: 'image/webp', bufferView: view(textures[name]) }))
const place = (v: THREE.Vector3, y: number) => [v.x * SCALE, y * SCALE, (v.z - centre) * SCALE].map((n) => Number(n.toFixed(4)))
const json = Buffer.from(JSON.stringify({
  asset: { version: '2.0', generator: 'tools/buildCar.ts', copyright: 'Based on "FREE 1975 Porsche 911 (930) Turbo" by Lionsharp Studios, CC BY 4.0, modified' },
  extensionsUsed: ['KHR_mesh_quantization', 'EXT_texture_webp'], extensionsRequired: ['KHR_mesh_quantization', 'EXT_texture_webp'],
  scene: 0, scenes: [{ nodes: output.map((_, i) => i) }],
  nodes: output.map((m, mesh) => ({ name: m.name, mesh, scale: [GRID, GRID, GRID], ...(/Front/.test(m.name) && { translation: place(front, radius(FRONT)) }), ...(/Rear/.test(m.name) && { translation: place(rear, radius(REAR)) }) })),
  meshes: output, materials, accessors, images,
  textures: names.map((_, source) => ({ extensions: { EXT_texture_webp: { source } } })),
  bufferViews: views, buffers: [{ byteLength: offset }],
}))
const text = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, ' ')]), body = Buffer.concat(blobs), head = Buffer.alloc(20), mid = Buffer.alloc(8)
head.write('glTF', 'latin1'); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + text.length + body.length, 8); head.writeUInt32LE(text.length, 12); head.write('JSON', 16, 'latin1')
mid.writeUInt32LE(body.length); mid.write('BIN\0', 4, 'latin1')
writeFileSync(OUT, Buffer.concat([head, text, mid, body]))
for (const name of names) console.log(name.padEnd(16), Math.round(textures[name].length / 1024), 'KB')
console.log('axles', place(front, radius(FRONT)), place(rear, radius(REAR)), 'total', ((28 + text.length + body.length) / 1e6).toFixed(2), 'MB')
