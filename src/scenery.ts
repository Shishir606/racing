import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { HANDHELD } from './device.ts'
import type { Theme } from './maps.ts'
import { boulder, broadleaf, cactus, conifer, firTexture, freeOnceLoaded, grassTexture, leafTexture, tuft, type Plant } from './plants.ts'
import { seeded } from './random.ts'
import { detail, plantMaterial } from './surfaces.ts'
import { BARRIER, EDGE, sampleAt, sampleCount, samples, trackLength, vergeDrop } from './track.ts'
import { isBare } from './venue.ts'

/** `distance` is from the middle of the road, less any extra room a venue has beside it. `covered` land lies under something else. */
export type Terrain = (x: number, z: number) => { height: number; distance: number; covered?: boolean }
export type GroundColor = (x: number, z: number) => THREE.Color
interface Spot { x: number; y: number; z: number; size: number; turn: number }

export function canvasTexture(w: number, h: number, anisotropy: number, draw: (c: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  draw(canvas.getContext('2d')!)
  const t = new THREE.CanvasTexture(canvas)
  t.colorSpace = THREE.SRGBColorSpace
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.anisotropy = anisotropy
  freeOnceLoaded(t)
  return t
}

const UP = new THREE.Vector3(0, 1, 0)
/** How far this map's fog lets anything be seen. */
let sight = Infinity

/** Add a batch of things that is only drawn while some of it is within `range` of the camera. */
function addWithin(scene: THREE.Object3D, mesh: THREE.InstancedMesh, range: number) {
  mesh.computeBoundingSphere()
  const { center, radius } = mesh.boundingSphere!
  const lod = new THREE.LOD()
  lod.position.copy(center)
  mesh.position.copy(center).negate()
  lod.addLevel(mesh, 0)
  lod.addLevel(new THREE.Object3D(), range + radius)
  scene.add(lod)
}
/** Batch by area so things outside the view or the shadow map are skipped. */
const byArea = <T extends { x: number; z: number }>(all: T[]) =>
  Map.groupBy(all, (t) => `${Math.floor(t.x / 190)},${Math.floor(t.z / 190)}`).values()

function place(scene: THREE.Object3D, all: Spot[], g: THREE.BufferGeometry, mat: THREE.Material, shades?: [string, string]) {
  const q = new THREE.Quaternion(), m = new THREE.Matrix4(), color = new THREE.Color()
  for (const list of byArea(all)) {
    const mesh = new THREE.InstancedMesh(g, mat, list.length)
    list.forEach((t, i) => {
      m.compose(new THREE.Vector3(t.x, t.y - 0.1, t.z), q.setFromAxisAngle(UP, t.turn), new THREE.Vector3().setScalar(t.size))
      mesh.setMatrixAt(i, m)
      if (shades) mesh.setColorAt(i, color.set(shades[0]).lerp(new THREE.Color(shades[1]), (t.turn * 7) % 1))
    })
    mesh.castShadow = mesh.receiveShadow = true
    addWithin(scene, mesh, sight)
  }
}

/** Trees in groves, leaving open ground between them. `count` is for a small map; larger ones get more. */
function groves(terrain: Terrain, rand: () => number, count: number, clearance: number, threshold: number) {
  const spots: Spot[] = []
  const [width, depth] = (['x', 'z'] as const).map((k) => Math.max(760, 300 + 2 * Math.max(...samples.map((s) => Math.abs(s[k])))))
  const more = (width * depth) / 760 ** 2
  for (let tries = 0; spots.length < count * more && tries < 9000 * more; tries++) {
    const x = (rand() - 0.5) * width, z = (rand() - 0.5) * depth
    const grove = Math.sin(x * 0.028 + 2) * Math.cos(z * 0.031) + (rand() - 0.5) * 0.9
    if (grove < threshold) continue
    const { height, distance } = terrain(x, z)
    if (distance < clearance) continue
    spots.push({ x, y: height, z, size: 0.8 + rand() * 0.75, turn: rand() * 6.28 })
  }
  return spots
}

const matte = (color = '#ffffff') => new THREE.MeshStandardMaterial({ color, roughness: 0.95 })
const rough = (color = '#ffffff') => detail(matte(color), 'stone')

/** Plant several varieties so neighbours never look identical. */
function forest(scene: THREE.Object3D, spots: Spot[], kinds: Plant[], map: THREE.Texture, bark: string, inner: string, shades: [string, string]) {
  const wood = rough(bark), leaves = plantMaterial(map), core = matte(inner)
  kinds.forEach((kind, i) => {
    const mine = spots.filter((_, k) => k % kinds.length === i)
    place(scene, mine, kind.wood, wood)
    place(scene, mine, kind.leaves, leaves, shades)
    if (kind.core) place(scene, mine, kind.core, core)
  })
}

/** Grass along the track, thickest where the camera passes. It shrinks away in the distance. `count` is for 720 samples. */
function verges(scene: THREE.Object3D, terrain: Terrain, rand: () => number, ground: GroundColor, count: number, size: number, tone: number) {
  count *= (sampleCount / 720) * (HANDHELD ? 0.45 : 1)
  const areas = new Map<string, { m: THREE.Matrix4; c: THREE.Color }[]>()
  const q = new THREE.Quaternion(), scale = new THREE.Vector3(), at = new THREE.Vector3()
  for (let i = 0; i < count; i++) {
    const s = sampleAt(Math.floor(rand() * sampleCount)), side = rand() < 0.5 ? -1 : 1, along = (rand() - 0.5) * 3
    const l = side * (EDGE + 0.55 + rand() ** 1.5 * 19)
    const x = s.x + s.tz * l + s.tx * along, z = s.z - s.tx * l + s.tz * along
    const land = terrain(x, z)
    if (land.distance < EDGE + 0.4 || isBare(s, l)) continue
    const verge = land.distance < BARRIER + 1
    const y = verge ? s.y + s.slope * along - vergeDrop(l) : land.height
    // Trimmed short inside the barrier, left to grow outside it.
    const k = size * (verge ? 0.38 + rand() * 0.2 : 0.75 + rand() * 0.75)
    const item = {
      m: new THREE.Matrix4().compose(at.set(x, y, z), q.setFromAxisAngle(UP, rand() * 6.28), scale.set(k * 1.15, k, k * 1.15)),
      c: ground(x, z).clone().multiplyScalar(tone * (0.85 + rand() * 0.45)),
    }
    const key = `${Math.floor(x / 60)},${Math.floor(z / 60)}`
    if (areas.has(key)) areas.get(key)!.push(item)
    else areas.set(key, [item])
  }
  const g = tuft(), material = plantMaterial(grassTexture(), 85)
  for (const list of areas.values()) {
    const mesh = new THREE.InstancedMesh(g, material, list.length)
    list.forEach(({ m, c }, i) => { mesh.setMatrixAt(i, m); mesh.setColorAt(i, c) })
    mesh.receiveShadow = true
    // Patches have faded out entirely by this distance.
    addWithin(scene, mesh, 85)
  }
}

/** Open meadows with groves, or `wooded` country that is mostly firs. */
function meadow(scene: THREE.Object3D, terrain: Terrain, rand: () => number, ground: GroundColor, wooded: boolean) {
  const spots = groves(terrain, rand, wooded ? (HANDHELD ? 520 : 1050) : 620, 21, wooded ? -0.1 : 0.12)
  const isTall = (s: Spot) => Math.sin(s.x * 0.02 + s.z * 0.017) > (wooded ? -0.45 : 0.1)
  forest(scene, spots.filter((s) => !isTall(s)), [broadleaf(1), broadleaf(2), broadleaf(3)], leafTexture(), '#5d4c3d', '#1f2f14', ['#7d9a45', '#557a37'])
  forest(scene, spots.filter(isTall), [conifer(1, false), conifer(2, false)], firTexture(), '#4f3f33', '#2a3b1f', ['#b8d0a0', '#8fae88'])
  verges(scene, terrain, rand, ground, 52000, 0.9, 2.5)
  // Low bushes at the edges of the groves.
  const bushes = spots.filter((_, i) => i % 2 === 0).map((s) => ({ ...s, x: s.x + 5 * Math.cos(s.turn), z: s.z + 5 * Math.sin(s.turn), size: s.size * 0.34 }))
    .map((s) => ({ ...s, ...terrain(s.x, s.z) })).filter((s) => s.distance > 17).map((s) => ({ ...s, y: s.height - 0.55 }))
  const bush = broadleaf(4)
  place(scene, bushes, bush.leaves.clone().translate(0, -1.4, 0), plantMaterial(leafTexture()), ['#74893f', '#4d6a31'])
}

const WHITE = new THREE.Color('#ffffff')
function painted(g: THREE.BufferGeometry, shade: (y: number, ny: number) => THREE.Color) {
  const p = g.attributes.position, n = g.attributes.normal, colors = new Float32Array(p.count * 3)
  for (let i = 0; i < p.count; i++) shade(p.getY(i), n.getY(i)).toArray(colors, i * 3)
  return g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
}

/** A flat-topped rock tower with worn ledges and bands of colour. */
function butte(rand: () => number) {
  const rings = 60, sides = 72
  const phase = [rand() * 6, rand() * 6, rand() * 6]
  const profile = Array.from({ length: rings + 1 }, (_, i) => {
    const t = i / rings, ledge = 0.022 * Math.sin(t * 31 + phase[0]) + 0.016 * Math.sin(t * 73 + phase[1])
    const skirt = 0.62 * (1 - t) ** 5
    return new THREE.Vector2(0.62 - 0.16 * t + skirt + ledge * (1 - t * 0.5), t)
  })
  profile.push(new THREE.Vector2(0.3, 1.015), new THREE.Vector2(0.0001, 1.02))
  const g = new THREE.LatheGeometry(profile, sides)
  const p = g.attributes.position
  for (let i = 0; i < p.count; i++) {
    const a = Math.atan2(p.getZ(i), p.getX(i))
    const k = 1 + 0.17 * Math.sin(a * 2 + phase[1]) + 0.1 * Math.sin(a * 5 + phase[2]) + 0.045 * Math.sin(a * 11 + phase[0]) + 0.02 * Math.sin(a * 23 + p.getY(i) * 5)
    p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k)
  }
  g.computeVertexNormals()
  return painted(g, () => WHITE)
}

function desert(scene: THREE.Object3D, terrain: Terrain, rand: () => number, theme: Theme, ground: GroundColor) {
  const stone = detail(matte('#b8623c'), 'rock', { low: theme.cliff![0], high: theme.ground[0] })
  const towers: { x: number; z: number; r: number }[] = []
  for (let tries = 0; towers.length < 26 && tries < 3000; tries++) {
    const x = (rand() - 0.5) * 660, z = (rand() - 0.5) * 660, r = 13 + rand() * 24
    const { height, distance } = terrain(x, z)
    // The foot spreads to about one and a half times the radius.
    if (distance < 20 + r * 1.65 || Math.hypot(x, z) > 335 || towers.some((t) => Math.hypot(t.x - x, t.z - z) < (t.r + r) * 1.3)) continue
    towers.push({ x, z, r })
    const mesh = new THREE.Mesh(butte(rand), stone)
    mesh.position.set(x, height - 4, z)
    mesh.scale.set(r, r * (1 + rand() * 0.9) + 8, r)
    mesh.castShadow = mesh.receiveShadow = true
    scene.add(mesh)
  }
  const clear = (s: Spot, gap: number) => towers.every((t) => Math.hypot(t.x - s.x, t.z - s.z) > t.r * 1.3 + gap)

  const scatter = (count: number, clearance: number, size: () => number) => {
    const spots: Spot[] = []
    for (let tries = 0; spots.length < count && tries < 6000; tries++) {
      const x = (rand() - 0.5) * 640, z = (rand() - 0.5) * 640
      const { height, distance } = terrain(x, z)
      const spot = { x, y: height, z, size: size(), turn: rand() * 6.28 }
      if (distance > clearance && clear(spot, 2)) spots.push(spot)
    }
    return spots
  }
  place(scene, scatter(240, 17, () => 0.7 + rand() * 0.7), cactus(), matte(), ['#66784a', '#4d6440'])
  const rocks = scatter(300, 16, () => 0.4 + rand() ** 3 * 3), rock = detail(matte(), 'rock')
  for (const k of [0, 1, 2]) place(scene, rocks.filter((_, i) => i % 3 === k), boulder(k), rock, ['#a8603f', '#b98460'])
  // Dry scrub and sparse, sun-bleached grass.
  const scrub = scatter(420, 15.5, () => 0.22 + rand() * 0.16).map((s) => ({ ...s, y: s.y - 0.35 }))
  place(scene, scrub, broadleaf(5).leaves.clone().translate(0, -1.7, 0), plantMaterial(leafTexture()), ['#8f8455', '#6f7048'])
  verges(scene, terrain, rand, ground, 6000, 0.85, 1.9)
}

function pines(scene: THREE.Object3D, terrain: Terrain, rand: () => number) {
  const spots = groves(terrain, rand, 820, 17, -0.25).filter((s) => s.y < 85)
  forest(scene, spots, [conifer(1, true), conifer(2, true), conifer(3, true)], firTexture(), '#4a3c33', '#2b3d33', ['#ffffff', '#dfe8e4'])

  const rocks: Spot[] = []
  for (let tries = 0; rocks.length < 170 && tries < 3000; tries++) {
    const x = (rand() - 0.5) * 640, z = (rand() - 0.5) * 640, { height, distance } = terrain(x, z)
    if (distance > 17) rocks.push({ x, y: height, z, size: 0.6 + rand() ** 3 * 3, turn: rand() * 6.28 })
  }
  // Snow lies on whatever faces up.
  const stone = detail(matte(), 'rock', { low: '#6d7278', high: '#eef3f8' })
  for (const k of [0, 1, 2]) place(scene, rocks.filter((_, i) => i % 3 === k), boulder(k), stone, ['#6d7278', '#85888b'])
}

const NEON = ['#19c7e6', '#ff2f86', '#8f5bff', '#ffa02e', '#2fe093']
const SIGNS = ['HOTEL', 'NOODLES', 'CINEMA', 'ARCADE', 'DINER', 'KARAOKE', 'RAMEN', 'BOOKS']

/** Colour, glow and gloss for a wall of windows. One tile is 16 by 16, each window 3 m wide and 4 m tall. */
function facade(rand: () => number, anisotropy: number) {
  const cells = 16, px = 64, size = cells * px
  const rooms = Array.from({ length: cells * cells }, () => ({ lit: rand() > 0.7, warm: rand(), blind: rand(), level: 0.35 + rand() * 0.65 }))
  const each = (draw: (x: number, y: number, room: (typeof rooms)[number]) => void) =>
    rooms.forEach((room, i) => draw((i % cells) * px, Math.floor(i / cells) * px, room))
  const map = canvasTexture(size, size, anisotropy, (c) => {
    c.fillStyle = '#8d8984'
    c.fillRect(0, 0, size, size)
    for (let i = 0; i < 5000; i++) { c.fillStyle = `rgba(${rand() > 0.5 ? '255,255,255' : '0,0,0'},.05)`; c.fillRect(rand() * size, rand() * size, 3, 3 + rand() * 26) }
    each((x, y) => {
      c.fillStyle = 'rgba(0,0,0,.28)'; c.fillRect(x, y + px - 5, px, 5) // floor joint
      c.fillStyle = '#2b2d31'; c.fillRect(x + 8, y + 8, px - 16, px - 20)
      c.fillStyle = '#3d4a58'; c.fillRect(x + 11, y + 11, px - 22, px - 26)
      c.fillStyle = '#2b2d31'; c.fillRect(x + px / 2 - 1, y + 10, 2, px - 24)
      c.fillStyle = '#b5b0a8'; c.fillRect(x + 5, y + px - 13, px - 10, 4) // sill
    })
  })
  const emissive = canvasTexture(size, size, anisotropy, (c) => {
    c.fillStyle = '#000'
    c.fillRect(0, 0, size, size)
    each((x, y, { lit, warm, blind, level }) => {
      if (!lit) return
      const [r, g, b] = warm > 0.75 ? [190, 215, 255] : warm > 0.3 ? [255, 196, 120] : [255, 222, 170]
      const top = y + 11, h = px - 26
      const fade = c.createLinearGradient(0, top, 0, top + h)
      fade.addColorStop(0, `rgba(${r},${g},${b},${level})`)
      fade.addColorStop(1, `rgba(${r * 0.75},${g * 0.55},${b * 0.45},${level * 0.55})`)
      c.fillStyle = fade
      c.fillRect(x + 11, top, px - 22, h)
      // Blinds, furniture and the odd person against the light.
      c.fillStyle = 'rgba(0,0,0,.5)'
      if (blind > 0.6) for (let k = 0; k < h * (blind - 0.4); k += 3) c.fillRect(x + 11, top + k, px - 22, 1.5)
      c.fillRect(x + 13 + warm * 22, top + h - 9 - blind * 9, 8, 9 + blind * 9)
      c.fillStyle = '#000'
      c.fillRect(x + px / 2 - 1, top, 2, h)
    })
  })
  // Green is roughness and blue metalness: glossy glass in dull walls.
  const gloss = canvasTexture(size, size, anisotropy, (c) => {
    c.fillStyle = 'rgb(0,225,0)'
    c.fillRect(0, 0, size, size)
    each((x, y) => { c.fillStyle = 'rgb(0,26,190)'; c.fillRect(x + 11, y + 11, px - 22, px - 26) })
  })
  gloss.colorSpace = THREE.NoColorSpace
  return { cells, material: new THREE.MeshStandardMaterial({ map, vertexColors: true, roughness: 1, metalness: 1, roughnessMap: gloss, metalnessMap: gloss, emissive: '#ffffff', emissiveMap: emissive, emissiveIntensity: 1.5 }) }
}

function shopfronts(anisotropy: number) {
  const draw = (glow: boolean) => canvasTexture(1024, 256, anisotropy, (c) => {
    const r = seeded(5) // the same shops in both pictures
    c.fillStyle = glow ? '#000' : '#34343a'
    c.fillRect(0, 0, 1024, 256)
    for (let i = 0; i < 4; i++) {
      const x = i * 256, open = r() > 0.2, hue = NEON[Math.floor(r() * NEON.length)], warm = r() > 0.4
      if (glow) {
        c.fillStyle = hue; c.globalAlpha = 0.8; c.fillRect(x + 24, 26, 208, 26); c.globalAlpha = 1
        c.fillStyle = '#000'
        for (let k = 0; k < 9; k++) c.fillRect(x + 40 + k * 20, 32, 5 + r() * 9, 14)
        if (!open) continue
        const g = c.createLinearGradient(0, 70, 0, 236)
        g.addColorStop(0, warm ? '#ffd9a0' : '#d5e6ff'); g.addColorStop(1, warm ? '#7a4a22' : '#3d5474')
        c.fillStyle = g; c.fillRect(x + 18, 72, 220, 164)
        c.fillStyle = 'rgba(0,0,0,.62)'
        for (let k = 0; k < 8; k++) c.fillRect(x + 24 + k * 27, 160 + r() * 40, 8 + r() * 14, 80)
        c.fillStyle = '#000'
        c.fillRect(x + 90, 72, 5, 164); c.fillRect(x + 164, 72, 5, 164)
      } else {
        c.fillStyle = '#1b2026'; c.fillRect(x + 18, 72, 220, 164)
        c.fillStyle = '#55555c'; c.fillRect(x + 90, 72, 5, 164); c.fillRect(x + 164, 72, 5, 164)
      }
    }
  })
  return new THREE.MeshStandardMaterial({ map: draw(false), emissive: '#ffffff', emissiveMap: draw(true), emissiveIntensity: 1.5, roughness: 0.35 })
}

function city(scene: THREE.Object3D, terrain: Terrain, rand: () => number, anisotropy: number) {
  const { cells, material: wall } = facade(rand, anisotropy)
  type Part = { x: number; z: number; g: THREE.BufferGeometry }
  const walls: Part[] = [], trims: Part[] = [], shops: Part[] = [], signs: Part[] = []
  const shade = new THREE.Color(), WALLS = ['#8c8580', '#6f7480', '#9a8272', '#5f6670', '#7d6a62']
  const LOT = 34
  /** Give a box's side walls texture coordinates in real-world sizes; its top uses one plain texel. */
  const wrap = (g: THREE.BoxGeometry, w: number, d: number, u0: number, v0: number, across: number, up: number) => {
    const uv = g.attributes.uv, n = g.attributes.normal
    for (let i = 0; i < uv.count; i++) {
      if (Math.abs(n.getY(i)) > 0.5) uv.setXY(i, 0.002, 0.03)
      else uv.setXY(i, u0 + uv.getX(i) * across * (Math.abs(n.getX(i)) > 0.5 ? d : w), v0 + uv.getY(i) * up)
    }
    return g
  }
  for (let gx = -9; gx <= 9; gx++) for (let gz = -9; gz <= 9; gz++) {
    const x = gx * LOT + (rand() - 0.5) * 4, z = gz * LOT + (rand() - 0.5) * 4
    const w = 3 * Math.round(5 + rand() * 3.6), d = 3 * Math.round(5 + rand() * 3.6)
    const { height, distance } = terrain(x, z)
    if (distance < BARRIER + 5 + Math.hypot(w, d) / 2 || rand() < 0.06) continue
    const far = Math.max(Math.abs(gx), Math.abs(gz)) / 9
    const tall = 4 * Math.round((14 + rand() ** 2 * 46 + far * 34) / 4)
    shade.set(WALLS[Math.floor(rand() * WALLS.length)]).multiplyScalar(0.8 + rand() * 0.4)
    const tint = shade.clone()
    const block = (bw: number, bh: number, bd: number, bx: number, y: number, bz: number) => {
      const g = new THREE.BoxGeometry(bw, bh, bd).translate(x + bx, y + bh / 2, z + bz)
      wrap(g, bw, bd, Math.floor(rand() * cells) / cells, Math.floor(rand() * cells) / cells, 1 / 3 / cells, bh / 4 / cells)
      walls.push({ x, z, g: painted(g, () => tint) })
    }
    const plain = (bw: number, bh: number, bd: number, bx: number, y: number, bz: number) => {
      const g = new THREE.BoxGeometry(bw, bh, bd).translate(x + bx, y + bh / 2, z + bz)
      const uv = g.attributes.uv
      for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.002, 0.03)
      walls.push({ x, z, g: painted(g, () => tint) })
    }
    const top = height + tall
    // Taller towers step in part of the way up.
    const step = tall > 36 && rand() < 0.6 ? 4 * Math.round(tall * 0.15) : 0
    block(w, tall - step + 4, d, 0, height - 4, 0)
    if (step) block(w - 6, step, d - 6, 0, top - step, 0)
    const rw = step ? w - 6 : w, rd = step ? d - 6 : d
    for (const side of [1, -1]) {
      plain(rw + 0.5, 0.9, 0.4, 0, top, (side * rd) / 2)
      plain(0.4, 0.9, rd + 0.5, (side * rw) / 2, top, 0)
    }
    for (let k = 0; k < 3; k++) plain(1.5 + rand() * 3, 1.4 + rand() * 2, 1.5 + rand() * 3, (rand() - 0.5) * (rw - 5), top, (rand() - 0.5) * (rd - 5))
    if (rand() < 0.3) plain(0.2, 7 + rand() * 6, 0.2, 0, top, 0)
    if (distance < 60) shops.push({ x, z, g: wrap(new THREE.BoxGeometry(w + 0.4, 6.5, d + 0.4).translate(x, height + 1.25, z), w, d, Math.floor(rand() * 4) / 4, 0, 1 / 24, 1) })

    if (rand() < 0.3) {
      const neon = new THREE.Color(NEON[Math.floor(rand() * NEON.length)]).multiplyScalar(1.7)
      for (const side of [1, -1]) {
        trims.push({ x, z, g: painted(new THREE.BoxGeometry(rw + 0.7, 0.18, 0.18).translate(x, top + 0.5, z + side * (rd / 2 + 0.3)), () => neon) })
        trims.push({ x, z, g: painted(new THREE.BoxGeometry(0.18, 0.18, rd + 0.7).translate(x + side * (rw / 2 + 0.3), top + 0.5, z), () => neon) })
      }
    }
    if (distance < 62 && rand() < 0.75) {
      const word = Math.floor(rand() * SIGNS.length), side = rand() < 0.5 ? 1 : -1, y = height + 11 + rand() * 4
      const g = new THREE.BoxGeometry(rand() < 0.5 ? 1.9 : 0.35, 9, 0.35)
      const thinX = (g.parameters.width < 1)
      // Lettering on the two broad faces, dark edges elsewhere.
      const uv = g.attributes.uv, n = g.attributes.normal
      if (thinX) g.scale(1, 1, 1.9 / 0.35)
      for (let i = 0; i < uv.count; i++) {
        const broad = Math.abs(thinX ? n.getX(i) : n.getZ(i)) > 0.5
        if (broad) uv.setX(i, (word + uv.getX(i)) / SIGNS.length)
        else uv.setXY(i, 0.001, 0.001)
      }
      g.translate(thinX ? x + (rand() - 0.5) * w * 0.5 : x + side * (w / 2 + 1.2), y, thinX ? z + side * (d / 2 + 1.2) : z + (rand() - 0.5) * d * 0.5)
      signs.push({ x, z, g })
    }
  }
  const signMap = canvasTexture(SIGNS.length * 128, 608, anisotropy, (c) => {
    c.fillStyle = '#07070b'
    c.fillRect(0, 0, SIGNS.length * 128, 608)
    c.textAlign = 'center'; c.textBaseline = 'middle'
    SIGNS.forEach((word, i) => {
      const x = i * 128, color = NEON[i % NEON.length]
      c.strokeStyle = c.fillStyle = color
      c.lineWidth = 5
      c.strokeRect(x + 12, 12, 104, 584)
      const step = 560 / word.length
      c.font = `800 ${Math.min(84, step * 0.95)}px system-ui, sans-serif`
      ;[...word].forEach((letter, k) => c.fillText(letter, x + 64, 26 + step * (k + 0.5)))
    })
  })
  const neon = new THREE.MeshBasicMaterial({ map: signMap, color: new THREE.Color(2.2, 2.2, 2.2) })
  for (const [list, material, solid] of [
    [walls, wall, true], [shops, shopfronts(anisotropy), true], [trims, new THREE.MeshBasicMaterial({ vertexColors: true }), false], [signs, neon, false],
  ] as const) for (const area of byArea([...list])) {
    const mesh = new THREE.Mesh(mergeGeometries(area.map((b) => b.g)), material)
    mesh.castShadow = mesh.receiveShadow = solid
    scene.add(mesh)
  }

  // Street lamps on alternate sides, each with a soft pool of light on the road.
  const count = Math.round(trackLength / 26)
  const post = mergeGeometries([
    new THREE.CylinderGeometry(0.08, 0.14, 8.6, 12).translate(0, 3.9, 0),
    new THREE.CylinderGeometry(0.2, 0.24, 1.1, 12).translate(0, 0.2, 0),
    new THREE.CylinderGeometry(0.05, 0.07, 4.3, 8).rotateZ(Math.PI / 2 - 0.05).translate(-2.1, 8.18, 0),
    new THREE.BoxGeometry(1.5, 0.16, 0.44).translate(-3.8, 8.32, 0),
  ])
  const posts = new THREE.InstancedMesh(post, new THREE.MeshStandardMaterial({ color: '#4c5058', roughness: 0.45, metalness: 0.6 }), count)
  const heads = new THREE.InstancedMesh(new THREE.BoxGeometry(1.2, 0.05, 0.32).translate(-3.8, 8.22, 0), new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffdba6').multiplyScalar(4) }), count)
  const spot = canvasTexture(128, 128, 1, (c) => {
    const fade = c.createRadialGradient(64, 64, 0, 64, 64, 64)
    fade.addColorStop(0, 'rgba(255,205,140,.2)')
    fade.addColorStop(0.45, 'rgba(255,195,125,.08)')
    fade.addColorStop(1, 'rgba(255,190,120,0)')
    c.fillStyle = fade
    c.fillRect(0, 0, 128, 128)
  })
  const pools = new THREE.InstancedMesh(new THREE.PlaneGeometry(17, 21).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: spot, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5 }), count)
  const lamps: THREE.Vector3[] = []
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), tilt = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1)
  for (let i = 0; i < count; i++) {
    const s = sampleAt(Math.round((i + 0.5) * (sampleCount / count))), side = i % 2 ? -1 : 1
    const at = (l: number, y: number) => new THREE.Vector3(s.x + s.tz * l, s.y + y, s.z - s.tx * l)
    // The arm points along local -x, which must face the road.
    q.setFromAxisAngle(UP, Math.atan2(s.tx, s.tz) + (side > 0 ? 0 : Math.PI))
    m.compose(at(side * (BARRIER + 0.7), 0), q, one)
    posts.setMatrixAt(i, m)
    heads.setMatrixAt(i, m)
    lamps.push(at(side * (BARRIER - 3.1), 7.9))
    tilt.setFromUnitVectors(UP, new THREE.Vector3(-s.slope * s.tx, 1, -s.slope * s.tz).normalize())
    pools.setMatrixAt(i, m.compose(at(side * 6, 0.05), tilt.multiply(q), one))
  }
  posts.castShadow = true
  pools.renderOrder = 1
  scene.add(posts, heads, pools)
  return lamps
}

/** Snowflakes in a box that travels with the camera, wrapping around so it never runs out. */
export function buildSnowfall(scene: THREE.Object3D) {
  const count = 2600, size = 60
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from({ length: count * 3 }, () => Math.random() * size), 3))
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { eye: { value: new THREE.Vector3() }, time: { value: 0 }, scale: { value: 800 } },
    vertexShader: /* glsl */ `
      uniform vec3 eye;
      uniform float time, scale;
      varying float vFade;
      void main() {
        vec3 p = position + vec3(sin(time * 0.6 + position.y) * 0.8 + time * 1.2, -time * 3.2, cos(time * 0.5 + position.x) * 0.8);
        p = mod(p - eye, ${size.toFixed(1)}) - ${(size / 2).toFixed(1)};
        vec4 v = viewMatrix * vec4(p + eye, 1.0);
        vFade = smoothstep(${(size / 2).toFixed(1)}, 14.0, length(p)) * smoothstep(1.5, 4.0, -v.z);
        gl_Position = projectionMatrix * v;
        gl_PointSize = 0.085 * scale / max(1.0, -v.z);
      }`,
    fragmentShader: /* glsl */ `
      varying float vFade;
      void main() {
        gl_FragColor = vec4(vec3(1.0), smoothstep(0.5, 0.15, length(gl_PointCoord - 0.5)) * vFade * 0.85);
        #include <colorspace_fragment>
      }`,
  })
  const flakes = new THREE.Points(g, material)
  flakes.frustumCulled = false
  flakes.renderOrder = 3
  scene.add(flakes)
  const buffer = new THREE.Vector2()
  flakes.onBeforeRender = (renderer) => { material.uniforms.scale.value = renderer.getDrawingBufferSize(buffer).y }
  return (eye: THREE.Vector3) => {
    material.uniforms.eye.value.copy(eye)
    material.uniforms.time.value = performance.now() / 1000
  }
}

/** Fill the land around the track. Returns where any street lamps hang. */
export function buildScenery(scene: THREE.Object3D, theme: Theme, terrain: Terrain, ground: GroundColor, anisotropy: number): THREE.Vector3[] {
  const rand = seeded(42)
  sight = theme.fog[1]
  if (theme.scenery === 'city') return city(scene, terrain, rand, anisotropy)
  if (theme.scenery === 'groves' || theme.scenery === 'woods') meadow(scene, terrain, rand, ground, theme.scenery === 'woods')
  else if (theme.scenery === 'desert') desert(scene, terrain, rand, theme, ground)
  else pines(scene, terrain, rand)
  return []
}
