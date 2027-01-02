import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { Theme, Venue } from './maps.ts'
import { seeded } from './random.ts'
import { canvasTexture } from './scenery.ts'
import { detail } from './surfaces.ts'
import { BARRIER, gridSpot, placeOnTrack, sampleAt, sampleCount, samples, seating, trackLength, type Sample } from './track.ts'
import { PITS, STAND, gravelFrom, isGravel, within, type Seating } from './venue.ts'

type Side = 1 | -1
type Measure = number | ((s: Sample) => number)
/** A line along the track: metres out from the middle of the road, and above it. */
type Rail = [out: Measure, rise: Measure]

const measure = (m: Measure, s: Sample) => (typeof m === 'number' ? m : m(s))
const wallAt = (s: Sample, side: Side) => s.walls[side > 0 ? 0 : 1]
const point = (s: Sample, out: number, rise: number) => new THREE.Vector3(s.x + s.tz * out, s.y + rise, s.z - s.tx * out)
const samplesIn = (metres: number) => Math.round((metres / trackLength) * sampleCount)

/** Sample numbers from one place to another, always ending exactly on the last. */
function stretch(from: number, to: number, step = 1) {
  const count = (((to - from) % sampleCount) + sampleCount) % sampleCount, list: number[] = []
  for (let k = 0; k < count; k += step) list.push(from + k)
  list.push(from + count)
  return list
}

/** Every stretch of track where something applies, cut into lengths short enough to skip when out of view. */
function stretches(include: (s: Sample, i: number) => boolean, step = 1, most = 90) {
  const all: number[][] = []
  let from = -1
  for (let i = 0; i <= sampleCount; i++) {
    const on = i < sampleCount && include(samples[i], i)
    if (on && from < 0) from = i
    if (from >= 0 && (!on || i - from >= most)) {
      if (i - from > 2) all.push(stretch(from, i, step))
      from = on ? i : -1
    }
  }
  return all
}

/**
 * A surface between two rails. Its picture repeats every `tile` metres, reads the right way round from the
 * road, and spans the height from `a` to `b`.
 */
function sheet(list: number[], side: Side, a: Rail, b: Rail, tile = 10, shift = 0) {
  const position: number[] = [], uv: number[] = [], index: number[] = [], metre = trackLength / sampleCount
  list.forEach((i, n) => {
    const s = sampleAt(i)
    for (const [v, [out, rise]] of [a, b].entries()) {
      position.push(...point(s, measure(out, s) * side, measure(rise, s)).toArray())
      uv.push(shift + (side * i * metre) / tile, v)
    }
    if (n) index.push(n * 2 - 2, n * 2, n * 2 - 1, n * 2 - 1, n * 2, n * 2 + 1)
  })
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setIndex(index)
  g.computeVertexNormals()
  return g
}

/** Close off the end of something built from sheets. The outline must bulge outwards all the way round. */
function cap(i: number, side: Side, outline: [out: number, rise: number][]) {
  const s = sampleAt(i), g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(outline.flatMap(([out, rise]) => point(s, out * side, rise).toArray()), 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(outline.flatMap(([out, rise]) => [out / 10, rise / 10]), 2))
  g.setIndex(outline.slice(2).flatMap((_, k) => [0, k + 1, k + 2]))
  g.computeVertexNormals()
  return g
}

const UP = new THREE.Vector3(0, 1, 0), ONE = new THREE.Vector3(1, 1, 1)
/** Where to stand something beside the track. Its own z points along the road and its x to the left. */
function spot(i: number, out: number, rise: number, turn = 0) {
  const s = sampleAt(i), q = new THREE.Quaternion().setFromAxisAngle(UP, Math.atan2(s.tx, s.tz) + turn)
  return new THREE.Matrix4().compose(point(s, out, rise), q, ONE)
}
const block = (w: number, h: number, d: number, x = 0, y = 0, z = 0) => new THREE.BoxGeometry(w, h, d).translate(x, y, z)

// Invented names: real sponsors and teams would need their owners' permission.
const SPONSORS: [name: string, back: string, ink: string][] = [
  ['VOLTRA', '#0b1f4b', '#ffffff'], ['KESTRO OIL', '#d8232a', '#ffffff'], ['GRIPPA TYRES', '#f5c518', '#141414'], ['FJELLBANK', '#f4f5f6', '#0a5c46'],
  ['NORDALE', '#0f8a6a', '#ffffff'], ['ZEPHRA AIR', '#f4f5f6', '#c8102e'], ['TURBINO', '#141518', '#ff7a1a'], ['LUMENTO', '#5a2ca0', '#ffffff'],
]
const TEAMS = ['#c8102e', '#14b8a6', '#1e3a8a', '#f97316', '#0f5c3f', '#e5e7eb', '#2563eb', '#111827']
const FONT = 'system-ui, sans-serif'

const sponsorBoards = (anisotropy: number) => canvasTexture(4096, 128, anisotropy, (c) => {
  c.textAlign = 'center'; c.textBaseline = 'middle'
  SPONSORS.forEach(([name, back, ink], i) => {
    c.fillStyle = back; c.fillRect(i * 512, 0, 512, 128)
    c.fillStyle = ink
    c.font = `italic 900 78px ${FONT}`
    c.fillText(name, i * 512 + 256, 68, 440)
    c.fillRect(i * 512 + 36, 112, 440, 5)
  })
})

/** One row of people, sitting shoulder to shoulder on a clear background. */
const crowdRow = (anisotropy: number) => canvasTexture(2048, 128, anisotropy, (c) => {
  const rand = seeded(7), pick = <T>(list: T[]) => list[Math.floor(rand() * list.length)]
  const shirts = ['#d3202b', '#d3202b', '#f2f2ee', '#1c3f94', '#16181d', '#f08a1d', '#0f9d8a', '#f3cf3a', '#6b7280', '#8a2be2', '#e8e4da'], skins = ['#f1c9a5', '#d9a47a', '#a8714a', '#6f472d', '#f5d6ba']
  for (let i = 0; i < 48; i++) {
    if (rand() < 0.1) continue
    const x = 21 + i * 42.6 + (rand() - 0.5) * 8, y = 44 + rand() * 12, shirt = pick(shirts), skin = pick(skins)
    c.fillStyle = shirt
    c.beginPath(); c.roundRect(x - 17, y + 15, 34, 128, 11); c.fill()
    if (rand() < 0.16) {
      // Arms up, some with a flag or a banner.
      c.lineWidth = 8; c.strokeStyle = skin; c.lineCap = 'round'
      for (const side of [1, -1]) { c.beginPath(); c.moveTo(x + side * 14, y + 24); c.lineTo(x + side * 20, y - 22); c.stroke() }
      if (rand() < 0.5) { c.fillStyle = pick(shirts); c.fillRect(x - 22, y - 42, 44, 20) }
    }
    c.fillStyle = skin
    c.beginPath(); c.arc(x, y, 11.5, 0, 6.3); c.fill()
    c.fillStyle = rand() < 0.45 ? pick(shirts) : pick(['#2b1d14', '#4a3222', '#1a1a1c', '#b08a4e', '#8b8680'])
    c.beginPath(); c.arc(x, y - 3, 12.5, Math.PI, 0); c.fill()
  }
})

/** Eight open garages, each 6 m wide and 4.9 m tall. */
const garageFronts = (anisotropy: number) => canvasTexture(2048, 210, anisotropy, (c) => {
  TEAMS.forEach((team, i) => {
    const x = i * 256
    c.fillStyle = '#d9dbdd'; c.fillRect(x, 0, 256, 210)
    c.fillStyle = team; c.fillRect(x + 6, 8, 244, 34)
    c.fillStyle = team === '#e5e7eb' ? '#16181d' : '#ffffff'
    c.font = `800 24px ${FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle'
    c.fillText(`${SPONSORS[i][0]} RACING`, x + 128, 26, 220)
    // Looking in: a bright ceiling, team-coloured walls, tool chests and a car under covers.
    const room = c.createLinearGradient(0, 50, 0, 200)
    room.addColorStop(0, '#f4f7fa'); room.addColorStop(0.2, '#9aa2ab'); room.addColorStop(1, '#4a4f56')
    c.fillStyle = room; c.fillRect(x + 14, 50, 228, 160)
    c.fillStyle = team; c.globalAlpha = 0.85
    c.fillRect(x + 14, 78, 30, 112); c.fillRect(x + 212, 78, 30, 112)
    c.globalAlpha = 1
    c.fillStyle = '#ffffff'
    for (const k of [0, 1, 2]) c.fillRect(x + 58 + k * 52, 58, 36, 6)
    c.fillStyle = '#23262b'; c.fillRect(x + 52, 132, 46, 52); c.fillRect(x + 160, 138, 42, 46)
    c.fillStyle = '#0d0f12'; c.fillRect(x + 66, 96, 40, 24); c.fillRect(x + 150, 96, 40, 24)
    c.fillStyle = team; c.beginPath(); c.ellipse(x + 128, 184, 46, 13, 0, Math.PI, 0); c.fill()
    c.fillStyle = '#101114'; c.fillRect(x + 82, 178, 20, 20); c.fillRect(x + 154, 178, 20, 20)
  })
})

const windows = (anisotropy: number) => canvasTexture(512, 128, anisotropy, (c) => {
  const glass = c.createLinearGradient(0, 0, 0, 128)
  glass.addColorStop(0, '#31485c'); glass.addColorStop(1, '#182430')
  c.fillStyle = glass; c.fillRect(0, 0, 512, 128)
  c.fillStyle = '#c9cdd0'
  for (let k = 0; k < 4; k++) c.fillRect(k * 128, 0, 5, 128)
  c.fillRect(0, 0, 512, 6); c.fillRect(0, 84, 512, 3)
})

/** Shared by everything below; `world.ts` frees them with the map. */
function materials(anisotropy: number) {
  const solid = (color: string, roughness = 0.6, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness, side: THREE.DoubleSide })
  // Drawn over the grass just beneath it.
  const laid = (color: string, roughness: number) => Object.assign(solid(color, roughness), { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
  const printed = (map: THREE.Texture, roughness = 0.55) => new THREE.MeshStandardMaterial({ map, roughness, side: THREE.DoubleSide })
  const boards = sponsorBoards(anisotropy)
  return {
    boards: printed(boards),
    concrete: detail(solid('#b3b1aa', 0.9), 'stone'),
    tarmac: detail(laid('#4b4c4f', 0.9), 'stone'),
    gravel: detail(laid('#c3b595', 0.97), 'sand'),
    white: solid('#eceeee', 0.5),
    steel: solid('#8d9296', 0.45, 0.6),
    dark: solid('#1d2025', 0.5, 0.3),
    seats: [solid('#2457a6', 0.55), solid('#9aa0a6', 0.55), solid('#b3262c', 0.55)],
    garages: printed(garageFronts(anisotropy)),
    glass: new THREE.MeshStandardMaterial({ map: windows(anisotropy), roughness: 0.12, metalness: 0.55, side: THREE.DoubleSide }),
    crowd: new THREE.MeshStandardMaterial({ map: crowdRow(anisotropy), roughness: 0.9, side: THREE.DoubleSide, alphaTest: 0.45, alphaToCoverage: true }),
  }
}
type Kit = ReturnType<typeof materials>

/** Adds merged sheets and repeated objects to the world. */
function builder(scene: THREE.Object3D) {
  // Neighbouring surfaces of one material become one object, small enough to skip when out of view.
  const areas = new Map<string, { material: THREE.Material; cast: boolean; parts: THREE.BufferGeometry[] }>()
  const build = (parts: THREE.BufferGeometry[], material: THREE.Material, cast = true) => {
    for (const g of parts) {
      const p = g.getAttribute('position'), cell = (v: number) => Math.round(v / 320)
      const key = [material.uuid, cast, cell(p.getX(0)), cell(p.getZ(0))].join()
      if (!areas.has(key)) areas.set(key, { material, cast, parts: [] })
      areas.get(key)!.parts.push(g)
    }
  }
  const finish = () => {
    for (const { material, cast, parts } of areas.values()) {
      const mesh = new THREE.Mesh(mergeGeometries(parts), material)
      mesh.castShadow = cast
      mesh.receiveShadow = true
      scene.add(mesh)
    }
  }
  const repeat = (g: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], spots: THREE.Matrix4[], colors?: string[], cast = true) => {
    if (!spots.length) return
    const mesh = new THREE.InstancedMesh(g, material, spots.length), color = new THREE.Color()
    spots.forEach((m, i) => {
      mesh.setMatrixAt(i, m)
      if (colors) mesh.setColorAt(i, color.set(colors[i % colors.length]))
    })
    mesh.castShadow = cast
    mesh.receiveShadow = true
    scene.add(mesh)
  }
  return { build, repeat, finish }
}
type Builder = ReturnType<typeof builder>

function buildStand({ build, repeat }: Builder, kit: Kit, seat: Seating, number: number, rand: () => number) {
  const { from, to, side, distance: o } = seat, { depth, rows, front, rise } = STAND
  const list = stretch(from, to, 2), row = depth / rows, top = front + rows * rise
  const structure = [
    sheet(list, side, [o, -0.6], [o, front]),
    sheet(list, side, [o + depth, -3], [o + depth, top + 1.1]),
    ...[list[0], list.at(-1)!].map((i) => cap(i, side, [[o, -3], [o, front], [o + depth, top], [o + depth, -3]])),
  ]
  build(structure, kit.concrete)
  build([sheet(list, side, [o - 0.06, 0.45], [o - 0.06, 1.45], 64, rand())], kit.boards, false)

  const steps: THREE.BufferGeometry[] = [], people: THREE.BufferGeometry[] = []
  for (let r = 0; r < rows; r++) {
    const d = o + r * row, y = front + r * rise
    steps.push(sheet(list, side, [d, y], [d + row, y]), sheet(list, side, [d + row, y], [d + row, y + rise]))
    people.push(sheet(list, side, [d + 0.45, y + 0.02], [d + 0.55, y + 1.22], 24, rand()))
  }
  build(steps, kit.seats[number % kit.seats.length], false)
  build(people, kit.crowd, false)

  const along = stretch(from, to, samplesIn(12))
  if (stretch(from, to).length > samplesIn(190)) {
    // The big stands have roofs, held up from behind.
    build([
      sheet(list, side, [o + 1, top + 4.6], [o + depth + 0.6, top + 3.2]),
      sheet(list, side, [o + 1, top + 4.6], [o + 1, top + 3.9]),
    ], kit.white)
    repeat(block(0.35, top + 6.5, 0.35, 0, (top + 6.5) / 2 - 3, 0), kit.steel, along.map((i) => spot(i, (o + depth + 0.3) * side, 0)))
  } else {
    repeat(block(0.08, 5, 0.08, 0, 2.5, 0), kit.steel, along.map((i) => spot(i, (o + depth) * side, top)), undefined, false)
    repeat(block(0.03, 1.1, 1.7, 0, 4.4, 0.9), new THREE.MeshStandardMaterial({ roughness: 0.8 }), along.map((i) => spot(i, (o + depth) * side, top, rand() * 0.5)),
      ['#d3202b', '#f3cf3a', '#16181d', '#f4f5f6', '#1c3f94'], false)
  }
}

function buildPits({ build, repeat }: Builder, kit: Kit, venue: Venue, rand: () => number) {
  const [from, to] = venue.pits.map(samplesIn), list = stretch(from, to, 2), side = -1, { doors, back } = PITS
  // The pit wall, with a team's timing stand every few metres.
  build([
    sheet(list, side, [BARRIER + 0.45, -0.3], [BARRIER + 0.45, 1.1]), sheet(list, side, [BARRIER, 1.1], [BARRIER + 0.45, 1.1]), sheet(list, side, [BARRIER, -0.3], [BARRIER, 1.1]),
  ], kit.concrete)
  build([sheet(list, side, [BARRIER - 0.03, 0.12], [BARRIER - 0.03, 1], 64)], kit.boards, false)
  const posts = stretch(from + samplesIn(18), to - samplesIn(18), samplesIn(13))
  const places = posts.map((i) => spot(i, -(BARRIER + 2), -0.2))
  repeat(mergeGeometries([block(1, 1.1, 5, 0, 0.55), block(2.2, 0.14, 5.6, 0, 2.95), block(0.1, 2.9, 0.1, -0.7, 1.45, 2.4), block(0.1, 2.9, 0.1, -0.7, 1.45, -2.4)]),
    new THREE.MeshStandardMaterial({ roughness: 0.45 }), places, TEAMS)
  repeat(mergeGeometries([-1.8, -0.6, 0.6, 1.8].map((z) => block(0.06, 0.55, 1, 0.3, 1.6, z))),
    new THREE.MeshStandardMaterial({ color: '#0c1118', emissive: '#4aa3ff', emissiveIntensity: 0.7 }), places, undefined, false)

  const lane = stretches((s) => s.lane > PITS.lane + 0.5)
  for (const some of lane) build([sheet(some, side, [PITS.lane, -0.2], [(s) => s.lane, -0.19])], kit.tarmac, false)
  const paint = new THREE.MeshStandardMaterial({ color: '#e4e4de', roughness: 0.8, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 })
  build([17.4, 21.2].map((x) => sheet(list, side, [x, -0.18], [x + 0.16, -0.18])), paint, false)

  // Garages below, guests behind glass above, and a flat roof over both.
  build([sheet(list, side, [doors, -0.25], [doors, 4.65], 48)], kit.garages)
  build([sheet(list, side, [doors - 1.3, 4.65], [doors - 1.3, 5.5], 64, rand())], kit.boards)
  build([sheet(list, side, [doors + 0.8, 5.5], [doors + 0.8, 9], 16)], kit.glass)
  build([
    sheet(list, side, [doors, 4.65], [doors - 1.3, 4.65]), sheet(list, side, [doors - 1.3, 5.5], [doors + 0.8, 5.5]),
    sheet(list, side, [doors - 2, 9], [back + 0.5, 9]), sheet(list, side, [doors - 2, 9], [doors - 2, 9.5]), sheet(list, side, [doors - 2, 9.5], [back + 0.5, 9.5]),
    sheet(list, side, [back, -3], [back, 9.5]),
    ...[list[0], list.at(-1)!].map((i) => cap(i, side, [[doors, -3], [doors, 9.2], [back, 9.2], [back, -3]])),
  ], kit.white)
  const flags = stretch(from, to, samplesIn(14))
  repeat(block(0.08, 5, 0.08, 0, 2.5, 0), kit.steel, flags.map((i) => spot(i, -(doors - 1), 9.5)), undefined, false)
  repeat(block(0.03, 1.2, 1.9, 0, 4.3, 1), new THREE.MeshStandardMaterial({ roughness: 0.8 }), flags.map((i) => spot(i, -(doors - 1), 9.5, rand() * 0.5)), TEAMS, false)

  // Behind, the teams' trucks are lined up with their guest suites across the way.
  const parked = stretch(from + samplesIn(6), to - samplesIn(6), samplesIn(5.5)).filter((_, k) => k % 8 < 6)
  const trucks = parked.map((i) => spot(i, -(back + 13), -0.2))
  repeat(mergeGeometries([block(13, 3, 2.6, 1, 2.6), block(2.3, 2.9, 2.5, -7, 1.9)]), new THREE.MeshStandardMaterial({ roughness: 0.4 }), trucks, parked.map((_, k) => TEAMS[Math.floor(k / 3) % TEAMS.length]))
  repeat(mergeGeometries([block(12, 0.7, 2, 1, 0.75), block(1.2, 1, 2.7, -4.6, 0.5), block(1.2, 1, 2.7, 4.5, 0.5), block(1.1, 1, 2.7, -7.2, 0.5)]), kit.dark, trucks, undefined, false)
  const suites = stretch(from + samplesIn(14), to - samplesIn(14), samplesIn(22)).map((i) => spot(i, -(back + 29), -0.2))
  repeat(block(8, 5.6, 15, 0, 2.8), kit.glass, suites)
  repeat(mergeGeometries([block(9, 0.9, 16, 0, 3), block(9.6, 0.5, 16.6, 0, 5.8)]), new THREE.MeshStandardMaterial({ roughness: 0.5 }), suites, TEAMS)

  // Race control looks down on the last corner from a tower at the end.
  const tower = [spot(from - samplesIn(9), -(doors + 8), -1)]
  repeat(mergeGeometries([block(8, 23, 8, 0, 11.5), block(14, 0.6, 14, 0, 23), block(14, 0.6, 14, 0, 27.6), block(0.3, 7, 0.3, 0, 31)]), kit.white, tower)
  repeat(block(12.6, 4.2, 12.6, 0, 25.4), kit.glass, tower)
}

/** A banner across the track with a picture on both faces. */
function crossing({ repeat }: Builder, kit: Kit, anisotropy: number, i: number, left: number, right: number, rise: number, tall: number, deep: number, text: string) {
  const width = left + right
  const face = canvasTexture(2048, Math.round((2048 * tall) / width), anisotropy, (c) => {
    const h = c.canvas.height
    c.fillStyle = '#101319'; c.fillRect(0, 0, 2048, h)
    c.fillStyle = '#d8232a'; c.fillRect(0, h - h * 0.12, 2048, h * 0.12)
    c.fillStyle = '#ffffff'; c.textAlign = 'center'; c.textBaseline = 'middle'
    c.font = `italic 900 ${Math.round(h * 0.56)}px ${FONT}`
    c.fillText(text, 1024, h * 0.47, 1900)
  })
  const sign = new THREE.MeshStandardMaterial({ map: face, roughness: 0.5 })
  repeat(block(width, tall, deep), [kit.dark, kit.dark, kit.dark, kit.dark, sign, sign], [spot(i, (left - right) / 2, rise + tall / 2)])
}

/** Five pairs of red lights over the grid. Returns how to light the first `count` of them. */
function buildLights(b: Builder, kit: Kit, scene: THREE.Object3D, anisotropy: number) {
  const i = samplesIn(16), out = BARRIER + 0.25
  b.repeat(block(0.5, 8.4, 0.5, 0, 4.2), kit.dark, [spot(i, out, -0.3), spot(i, -out, -0.3)])
  crossing(b, kit, anisotropy, i, out, out, 6.9, 1.5, 0.5, 'EIFEL GRAND PRIX')
  const lamps = Array.from({ length: 5 }, (_, k) => {
    // The lamps face back down the grid, filling up from the drivers' left.
    const at = spot(i, (2 - k) * 1.25, 6)
    b.repeat(block(0.95, 1.7, 0.3), kit.dark, [at], undefined, false)
    const material = new THREE.MeshBasicMaterial({ color: '#2a0606' })
    const pair = mergeGeometries([0.4, -0.4].map((y) => new THREE.CircleGeometry(0.31, 20).rotateY(Math.PI).translate(0, y, -0.17)))
    const mesh = new THREE.Mesh(pair, material)
    mesh.applyMatrix4(at)
    scene.add(mesh)
    return material
  })
  let lit = 0
  return (count: number) => {
    if (count === lit) return
    lit = count
    lamps.forEach((lamp, k) => lamp.color.set(k < count ? '#ff0000' : '#2a0606').multiplyScalar(k < count ? 1.4 : 1))
  }
}

/** Boxes painted on the grid, one for each car. */
function paintGrid({ repeat }: Builder) {
  const g = mergeGeometries([[2.7, 0.2, 0, 2.75], [0.16, 1.5, 1.27, 2.1], [0.16, 1.5, -1.27, 2.1]].map(([w, d, x, z]) => new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2).translate(x, 0.02, z)))
  const spots = Array.from({ length: 20 }, (_, slot) => {
    const { x, z, heading } = gridSpot(slot), at = new THREE.Vector3(), turn = new THREE.Quaternion()
    placeOnTrack(x, z, heading, at, turn)
    return new THREE.Matrix4().compose(at, turn, ONE)
  })
  repeat(g, new THREE.MeshStandardMaterial({ color: '#e9e9e4', roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }), spots, undefined, false)
}

/** Boards counting down the metres to each corner that follows a fast stretch. */
function buildBrakingBoards({ repeat }: Builder, anisotropy: number) {
  const sharp = (i: number) => Math.abs(sampleAt(i).curvature) > 1 / 60
  const corners = samples.flatMap((s, i) => {
    if (!sharp(i)) return []
    for (let m = 2; m < 150; m += 4) if (Math.abs(sampleAt(i - samplesIn(m)).curvature) > 1 / (m < 30 ? 60 : 140)) return []
    return [{ i, side: s.curvature > 0 ? -1 : 1 }]
  })
  for (const metres of [150, 100, 50]) {
    const face = canvasTexture(128, 160, anisotropy, (c) => {
      c.fillStyle = '#f6f6f2'; c.fillRect(0, 0, 128, 160)
      c.fillStyle = '#111317'; c.textAlign = 'center'; c.textBaseline = 'middle'
      c.font = `900 66px ${FONT}`
      c.fillText(String(metres), 64, 62, 112)
      for (let k = 0; k < metres / 50; k++) c.fillRect(14, 104 + k * 17, 100, 10)
    })
    const plain = new THREE.MeshStandardMaterial({ color: '#33373c', roughness: 0.6 }), front = new THREE.MeshStandardMaterial({ map: face, roughness: 0.5 })
    repeat(block(1.3, 1.6, 0.1), [plain, plain, plain, plain, plain, front], corners.map(({ i, side }) => {
      const at = i - samplesIn(metres)
      return spot(at, side * (wallAt(sampleAt(at), side as Side) + 0.7), 2.75, side * 0.18)
    }))
  }
}

/** Everything that runs along the edge of the track: gravel, barriers, boards, fences and marshals' posts. */
function buildEdges({ build, repeat }: Builder, kit: Kit, anisotropy: number, venue: Venue) {
  const [from, to] = venue.pits.map(samplesIn)
  const byPits = (i: number, margin = 0) => within(i, from - margin, to + margin, sampleCount)
  const blocks = canvasTexture(512, 64, anisotropy, (c) => {
    ['#c9202a', '#eceeee', '#c9202a', '#9aa1a8'].forEach((color, k) => {
      c.fillStyle = color; c.fillRect(k * 128, 0, 128, 64)
      c.fillStyle = 'rgba(0,0,0,.35)'; c.fillRect(k * 128, 0, 4, 64)
      c.fillStyle = 'rgba(0,0,0,.18)'; c.fillRect(k * 128, 20, 128, 3); c.fillRect(k * 128, 42, 128, 3)
    })
  })
  const soft = new THREE.MeshStandardMaterial({ map: blocks, roughness: 0.7, side: THREE.DoubleSide })
  const mesh = canvasTexture(128, 128, anisotropy, (c) => {
    c.strokeStyle = 'rgba(190,196,200,.8)'; c.lineWidth = 2
    for (let k = 0; k <= 128; k += 16) { c.beginPath(); c.moveTo(k, 0); c.lineTo(k, 128); c.moveTo(0, k); c.lineTo(128, k); c.stroke() }
    c.fillStyle = 'rgba(165,172,177,.95)'; c.fillRect(0, 0, 128, 5); c.fillRect(0, 62, 128, 4)
  })
  const netting = new THREE.MeshStandardMaterial({ map: mesh, transparent: true, depthWrite: false, roughness: 0.6, side: THREE.DoubleSide })
  const posts: THREE.Matrix4[] = [], huts: THREE.Matrix4[] = [], panels: THREE.Matrix4[] = []

  for (const side of [1, -1] as const) {
    const wall = (more: number) => (s: Sample) => wallAt(s, side) + more
    for (const list of stretches((s) => isGravel(s, side))) {
      build([sheet(list, side, [(s) => gravelFrom(wallAt(s, side)), -0.235], [wall(1.5), -0.225])], kit.gravel, false)
      build([sheet(list, side, [wall(0.02), -0.25], [wall(0.02), 1.05], 12), sheet(list, side, [wall(0.02), 1.05], [wall(1), 1.05], 12), sheet(list, side, [wall(1), 1.05], [wall(1), -0.25], 12)], soft)
    }

    // Sponsors' boards, with gaps.
    for (const list of stretches((_, i) => !(side < 0 && byPits(i, 4)) && i % 44 < 32, 2)) {
      build([sheet(list, side, [wall(1.15), 0.75], [wall(1.15), 1.75], 64)], kit.boards, false)
      build([sheet(list, side, [wall(1.2), 0.1], [wall(1.2), 1.76])], kit.dark)
    }

    // High fences wherever there is somebody to protect.
    const pitWall = (i: number) => side < 0 && byPits(i)
    const fenced = (s: Sample, i: number) => pitWall(i) || isGravel(s, side) || (side > 0 && byPits(i))
      || seating.some((t) => t.side === side && within(i, t.from - samplesIn(12), t.to + samplesIn(12), sampleCount))
    for (const list of stretches(fenced)) {
      const low = pitWall(list[1]), at = low ? 0.25 : 1.4, foot = low ? 1.1 : 0, head = low ? 3 : 3.7
      build([sheet(list, side, [wall(at), foot], [wall(at), head], 3), ...(low ? [] : [sheet(list, side, [wall(at), head], [wall(at - 0.7), head + 0.7], 3)])], netting, false)
      for (let n = 0; n < list.length; n += 2) posts.push(spot(list[n], side * (wallAt(sampleAt(list[n]), side) + at + 0.08), head / 2))
    }

    const gap = samplesIn(340)
    for (let i = side > 0 ? samplesIn(230) : samplesIn(400); i < sampleCount - gap / 2; i += gap) {
      if (byPits(i, 40)) continue
      const out = wallAt(sampleAt(i), side)
      panels.push(spot(i, side * (out + 1.05), 2.6, side * 0.35))
      if (!seating.some((t) => t.side === side && within(i, t.from - 6, t.to + 6, sampleCount))) huts.push(spot(i, side * (out + 4), -0.3))
    }
  }
  repeat(block(0.1, 3.9, 0.1), kit.steel, posts, undefined, false)
  repeat(block(2.2, 2.5, 2.6, 0, 1.25), kit.white, huts)
  repeat(block(2.7, 0.18, 3.1, 0, 2.6), new THREE.MeshStandardMaterial({ color: '#f26a1b', roughness: 0.6 }), huts)
  // Light panels showing that the track is clear.
  const clear = canvasTexture(64, 64, 1, (c) => {
    c.fillStyle = '#050805'; c.fillRect(0, 0, 64, 64)
    c.fillStyle = '#23e065'
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { c.beginPath(); c.arc(4 + x * 8, 4 + y * 8, 2.6, 0, 6.3); c.fill() }
  })
  const glow = new THREE.MeshBasicMaterial({ map: clear, color: new THREE.Color(1.3, 1.3, 1.3) })
  repeat(block(1.2, 1.2, 0.14), [kit.dark, kit.dark, kit.dark, kit.dark, kit.dark, glow], panels, undefined, false)
}

/** Dress the loaded track as a Grand Prix venue. Returns how to light the first few of its five start lights. */
export function buildCircuit(scene: THREE.Object3D, theme: Theme, anisotropy: number) {
  const venue = theme.venue!, kit = materials(anisotropy), b = builder(scene), rand = seeded(11)
  buildEdges(b, kit, anisotropy, venue)
  seating.forEach((seat, i) => buildStand(b, kit, seat, i, rand))
  buildPits(b, kit, venue, rand)
  buildBrakingBoards(b, anisotropy)
  paintGrid(b)
  const bridge = samplesIn(venue.bridge)
  crossing(b, kit, anisotropy, bridge, 18, PITS.doors - 1, 6.2, 2.6, 3, 'KESTRO OIL     VOLTRA     GRIPPA TYRES')
  b.repeat(block(1.2, 9, 3, 0, 4.5), kit.concrete, [spot(bridge, 17.4, -0.6)])
  b.finish()
  return buildLights(b, kit, scene, anisotropy)
}
