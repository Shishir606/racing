import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { Theme } from './maps.ts'
import { BARRIER, SAMPLES, sampleAt, trackLength } from './track.ts'

export type Terrain = (x: number, z: number) => { height: number; distance: number }
interface Spot { x: number; y: number; z: number; size: number; turn: number }

/** Small seeded generator so every player sees the same scenery. */
export function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function canvasTexture(w: number, h: number, anisotropy: number, draw: (c: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  draw(canvas.getContext('2d')!)
  const t = new THREE.CanvasTexture(canvas)
  t.colorSpace = THREE.SRGBColorSpace
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.anisotropy = anisotropy
  return t
}

const UP = new THREE.Vector3(0, 1, 0)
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
    scene.add(mesh)
  }
}

/** Trees in groves, leaving open ground between them. */
function groves(terrain: Terrain, rand: () => number, count: number, clearance: number, threshold: number) {
  const spots: Spot[] = []
  for (let tries = 0; spots.length < count && tries < 9000; tries++) {
    const x = (rand() - 0.5) * 760, z = (rand() - 0.5) * 760
    const grove = Math.sin(x * 0.028 + 2) * Math.cos(z * 0.031) + (rand() - 0.5) * 0.9
    if (grove < threshold) continue
    const { height, distance } = terrain(x, z)
    if (distance < clearance) continue
    spots.push({ x, y: height, z, size: 0.8 + rand() * 0.75, turn: rand() * 6.28 })
  }
  return spots
}

const matte = (color = '#ffffff') => new THREE.MeshStandardMaterial({ color, roughness: 0.88 })

function meadow(scene: THREE.Object3D, terrain: Terrain, rand: () => number) {
  const spots = groves(terrain, rand, 620, 21, 0.12)
  const isTall = (s: Spot) => Math.sin(s.x * 0.02 + s.z * 0.017) > 0.1
  const round = spots.filter((s) => !isTall(s)), tall = spots.filter(isTall)
  place(scene, spots, new THREE.CylinderGeometry(0.22, 0.34, 3, 8, 1, true).translate(0, 1.5, 0), matte('#8a6a50'))
  place(scene, round, new THREE.SphereGeometry(2.3, 20, 12).scale(1, 0.92, 1).translate(0, 4.4, 0), matte(), ['#79b356', '#4f9152'])
  place(scene, round, new THREE.SphereGeometry(1.5, 16, 10).translate(1.3, 3.5, 0.5), matte(), ['#79b356', '#4f9152'])
  // A rounded cypress profile spun around its axis.
  const profile = Array.from({ length: 13 }, (_, i) => {
    const t = i / 12
    return new THREE.Vector2(Math.max(0.0001, 1.75 * Math.sin(Math.PI * t ** 0.62) ** 0.8), 1.4 + t * 7.6)
  })
  place(scene, tall, new THREE.LatheGeometry(profile, 18), matte(), ['#4f9160', '#35714f'])
}

function painted(g: THREE.BufferGeometry, shade: (y: number, ny: number) => THREE.Color) {
  const p = g.attributes.position, n = g.attributes.normal, colors = new Float32Array(p.count * 3)
  for (let i = 0; i < p.count; i++) shade(p.getY(i), n.getY(i)).toArray(colors, i * 3)
  return g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
}

/** A flat-topped rock tower with worn ledges and bands of colour. */
function butte(rand: () => number, theme: Theme) {
  const rings = 26, sides = 40
  const phase = [rand() * 6, rand() * 6, rand() * 6]
  const profile = Array.from({ length: rings + 1 }, (_, i) => {
    const t = i / rings, ledge = 0.05 * Math.sin(t * 34 + phase[0])
    const skirt = 0.62 * (1 - t) ** 5
    return new THREE.Vector2(0.62 - 0.16 * t + skirt + ledge * (1 - t * 0.5), t)
  })
  profile.push(new THREE.Vector2(0.3, 1.015), new THREE.Vector2(0.0001, 1.02))
  const g = new THREE.LatheGeometry(profile, sides)
  const p = g.attributes.position
  for (let i = 0; i < p.count; i++) {
    const a = Math.atan2(p.getZ(i), p.getX(i))
    const k = 1 + 0.17 * Math.sin(a * 2 + phase[1]) + 0.1 * Math.sin(a * 5 + phase[2]) + 0.045 * Math.sin(a * 11 + phase[0])
    p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k)
  }
  g.computeVertexNormals()
  const [low, high] = theme.cliff!.map((c) => new THREE.Color(c)), top = new THREE.Color(theme.ground[0]), out = new THREE.Color()
  return painted(g, (y, ny) => (y > 0.99 && ny > 0.5 ? out.copy(top)
    : out.lerpColors(low, high, 0.5 + 0.32 * Math.sin(y * 24 + phase[0]) + 0.18 * Math.sin(y * 57 + phase[1]))))
}

function desert(scene: THREE.Object3D, terrain: Terrain, rand: () => number, theme: Theme) {
  const stone = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 })
  const towers: { x: number; z: number; r: number }[] = []
  for (let tries = 0; towers.length < 26 && tries < 3000; tries++) {
    const x = (rand() - 0.5) * 660, z = (rand() - 0.5) * 660, r = 13 + rand() * 24
    const { height, distance } = terrain(x, z)
    // The foot spreads to about one and a half times the radius.
    if (distance < 20 + r * 1.65 || Math.hypot(x, z) > 335 || towers.some((t) => Math.hypot(t.x - x, t.z - z) < (t.r + r) * 1.3)) continue
    towers.push({ x, z, r })
    const mesh = new THREE.Mesh(butte(rand, theme), stone)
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
  // Saguaro: a trunk with two raised arms.
  const limb = (r: number, h: number, x: number, y: number) => new THREE.CapsuleGeometry(r, h, 6, 12).translate(x, y, 0)
  const elbow = (x: number, y: number) => new THREE.CapsuleGeometry(0.24, 0.9, 6, 10).rotateZ(Math.PI / 2).translate(x, y, 0)
  const cactus = mergeGeometries([limb(0.4, 4.6, 0, 2.5), elbow(0.7, 2.3), limb(0.24, 1.5, 1.2, 3.2), elbow(-0.65, 3), limb(0.24, 1, -1.1, 3.6)])
  place(scene, scatter(240, 17, () => 0.7 + rand() * 0.7), cactus, matte(), ['#5f8a4c', '#47733f'])
  const boulder = new THREE.IcosahedronGeometry(1, 1).scale(1.3, 0.8, 1)
  const rock = matte()
  rock.flatShading = true
  place(scene, scatter(260, 16, () => 0.5 + rand() ** 3 * 3), boulder, rock, ['#b9623a', '#d58d5d'])
  place(scene, scatter(340, 16, () => 0.5 + rand() * 0.6), new THREE.IcosahedronGeometry(0.8, 1).scale(1, 0.75, 1).translate(0, 0.4, 0), matte(), ['#a39a55', '#7f8a4a'])
}

function pines(scene: THREE.Object3D, terrain: Terrain, rand: () => number) {
  const spots = groves(terrain, rand, 820, 17, -0.25).filter((s) => s.y < 85)
  place(scene, spots, new THREE.CylinderGeometry(0.2, 0.32, 2, 8, 1, true).translate(0, 0.9, 0), matte('#6b5443'))
  const green = new THREE.Color('#2f6650'), dark = new THREE.Color('#24523f'), snow = new THREE.Color('#f3f8fc'), out = new THREE.Color()
  const tier = (r: number, h: number, y: number) => {
    // Snow settles on the upper part of each tier.
    const g = new THREE.ConeGeometry(r, h, 14, 5).translate(0, y + h / 2, 0)
    return painted(g, (v, ny) => (ny < -0.5 ? out.copy(dark) : out.lerpColors(green, snow, THREE.MathUtils.smoothstep((v - y) / h, 0.15, 0.45))))
  }
  const tree = mergeGeometries([tier(2.3, 3.4, 1.4), tier(1.8, 3, 3.5), tier(1.25, 2.8, 5.4)])
  const needles = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 })
  place(scene, spots, tree, needles)

  const rocks: Spot[] = []
  for (let tries = 0; rocks.length < 150 && tries < 3000; tries++) {
    const x = (rand() - 0.5) * 640, z = (rand() - 0.5) * 640, { height, distance } = terrain(x, z)
    if (distance > 17) rocks.push({ x, y: height, z, size: 0.6 + rand() ** 3 * 3, turn: rand() * 6.28 })
  }
  const grey = matte()
  grey.flatShading = true
  place(scene, rocks, new THREE.IcosahedronGeometry(1, 1).scale(1.3, 0.85, 1), grey, ['#77818c', '#98a2ac'])
  place(scene, rocks, new THREE.IcosahedronGeometry(1, 2).scale(1.12, 0.4, 0.86).translate(0, 0.58, 0), matte('#f3f7fb'))
}

const NEON = ['#22d3ee', '#f0428f', '#a56bff', '#ffb238', '#37e39a']

function city(scene: THREE.Object3D, terrain: Terrain, rand: () => number, anisotropy: number) {
  // One tile holds 16 by 16 windows, each 3 m wide and 4 m tall.
  const cells = 16, px = 32
  const windows = canvasTexture(cells * px, cells * px, anisotropy, (c) => {
    c.fillStyle = '#000'
    c.fillRect(0, 0, cells * px, cells * px)
    for (let y = 0; y < cells; y++) for (let x = 0; x < cells; x++) {
      const lit = rand()
      c.fillStyle = lit > 0.62 ? ['#ffd9a0', '#ffe9c9', '#bfe0ff', '#ffc37a'][Math.floor(rand() * 4)] : '#141a33'
      c.globalAlpha = lit > 0.62 ? 0.55 + rand() * 0.45 : 1
      c.fillRect(x * px + 7, y * px + 6, px - 14, px - 13)
      c.globalAlpha = 1
    }
  })
  const walls: { x: number; z: number; g: THREE.BufferGeometry }[] = []
  const trims: { x: number; z: number; g: THREE.BufferGeometry }[] = []
  const shade = new THREE.Color(), WALLS = ['#5a5f7e', '#4b4f6e', '#6a5f80', '#48566f']
  const LOT = 34
  for (let gx = -9; gx <= 9; gx++) for (let gz = -9; gz <= 9; gz++) {
    const x = gx * LOT + (rand() - 0.5) * 4, z = gz * LOT + (rand() - 0.5) * 4
    const w = 15 + rand() * 11, d = 15 + rand() * 11
    const { height, distance } = terrain(x, z)
    if (distance < BARRIER + 5 + Math.hypot(w, d) / 2 || rand() < 0.06) continue
    const far = Math.max(Math.abs(gx), Math.abs(gz)) / 9
    const tall = 4 * Math.round((14 + rand() ** 2 * 46 + far * 34) / 4)
    const g = new THREE.BoxGeometry(w, tall + 6, d).translate(x, height - 6 + (tall + 6) / 2, z)
    // Keep windows the same size on every building, starting from a random part of the texture.
    const uv = g.attributes.uv, n = g.attributes.normal, u0 = Math.floor(rand() * cells), v0 = Math.floor(rand() * cells)
    for (let i = 0; i < uv.count; i++) {
      if (Math.abs(n.getY(i)) > 0.5) { uv.setXY(i, 0, 0); continue }
      const across = Math.round((Math.abs(n.getX(i)) > 0.5 ? d : w) / 3)
      uv.setXY(i, (u0 + uv.getX(i) * across) / cells, (v0 + uv.getY(i) * ((tall + 6) / 4)) / cells)
    }
    shade.set(WALLS[Math.floor(rand() * WALLS.length)])
    walls.push({ x, z, g: painted(g, () => shade) })
    if (rand() < 0.62) {
      const neon = new THREE.Color(NEON[Math.floor(rand() * NEON.length)])
      const top = height + tall
      const strip = (sw: number, sh: number, sd: number, ox: number, y: number, oz: number) =>
        trims.push({ x, z, g: painted(new THREE.BoxGeometry(sw, sh, sd).translate(x + ox, y, z + oz), () => neon) })
      if (rand() < 0.6) strip(w + 0.5, 0.7, d + 0.5, 0, top - 0.6, 0)
      else for (const sx of [1, -1]) for (const sz of [1, -1]) strip(0.5, tall, 0.5, (sx * w) / 2, height + tall / 2, (sz * d) / 2)
    }
  }
  const wall = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, emissive: '#ffffff', emissiveMap: windows, emissiveIntensity: 1.1 })
  const glow = new THREE.MeshBasicMaterial({ vertexColors: true })
  for (const [list, material] of [[walls, wall], [trims, glow]] as const) for (const area of byArea(list)) {
    const mesh = new THREE.Mesh(mergeGeometries(area.map((b) => b.g)), material)
    mesh.castShadow = mesh.receiveShadow = material === wall
    scene.add(mesh)
  }

  // Street lamps on alternate sides, each with a soft pool of light on the road.
  const count = Math.round(trackLength / 26)
  const post = mergeGeometries([
    new THREE.CylinderGeometry(0.1, 0.16, 8.6, 8).translate(0, 3.9, 0),
    new THREE.BoxGeometry(4.4, 0.14, 0.2).translate(-2.1, 8.15, 0),
  ])
  const posts = new THREE.InstancedMesh(post, matte('#6b7088'), count)
  const heads = new THREE.InstancedMesh(new THREE.BoxGeometry(1.7, 0.14, 0.5).translate(-3.8, 8.03, 0), new THREE.MeshBasicMaterial({ color: '#ffe6bd' }), count)
  const spot = canvasTexture(128, 128, 1, (c) => {
    const fade = c.createRadialGradient(64, 64, 0, 64, 64, 64)
    fade.addColorStop(0, 'rgba(255,214,150,.42)')
    fade.addColorStop(0.45, 'rgba(255,205,140,.17)')
    fade.addColorStop(1, 'rgba(255,200,130,0)')
    c.fillStyle = fade
    c.fillRect(0, 0, 128, 128)
  })
  const pools = new THREE.InstancedMesh(new THREE.PlaneGeometry(17, 21).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: spot, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5 }), count)
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), tilt = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1)
  for (let i = 0; i < count; i++) {
    const s = sampleAt(Math.round((i + 0.5) * (SAMPLES / count))), side = i % 2 ? -1 : 1
    const at = (l: number, y: number) => new THREE.Vector3(s.x + s.tz * l, s.y + y, s.z - s.tx * l)
    // The arm points along local -x, which must face the road.
    q.setFromAxisAngle(UP, Math.atan2(s.tx, s.tz) + (side > 0 ? 0 : Math.PI))
    m.compose(at(side * (BARRIER + 0.7), 0), q, one)
    posts.setMatrixAt(i, m)
    heads.setMatrixAt(i, m)
    tilt.setFromUnitVectors(UP, new THREE.Vector3(-s.slope * s.tx, 1, -s.slope * s.tz).normalize())
    pools.setMatrixAt(i, m.compose(at(side * 3, 0.05), tilt.multiply(q), one))
  }
  posts.castShadow = true
  pools.renderOrder = 1
  scene.add(posts, heads, pools)
}

function buildClouds(scene: THREE.Object3D, rand: () => number, colors: { color: string; emissive: string }) {
  const puffs: [number, number, number, number][] = []
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2 + rand() * 0.3, r = 480 + rand() * 260, y = 150 + rand() * 90
    const size = 16 + rand() * 16
    for (let k = -2; k <= 2; k++) {
      puffs.push([Math.cos(a) * r - Math.sin(a) * k * size * 0.85, y + rand() * size * 0.2, Math.sin(a) * r + Math.cos(a) * k * size * 0.85, size * (1 - Math.abs(k) * 0.24)])
    }
  }
  const clouds = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 28, 18),
    new THREE.MeshStandardMaterial({ ...colors, roughness: 1, emissiveIntensity: 0.6, envMapIntensity: 0.3, fog: false }), puffs.length)
  const m = new THREE.Matrix4(), q = new THREE.Quaternion()
  puffs.forEach(([x, y, z, s], i) => clouds.setMatrixAt(i, m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(s, s * 0.55, s))))
  scene.add(clouds)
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

export function buildScenery(scene: THREE.Object3D, theme: Theme, terrain: Terrain, anisotropy: number) {
  const rand = seeded(42)
  if (theme.scenery === 'groves') meadow(scene, terrain, rand)
  else if (theme.scenery === 'desert') desert(scene, terrain, rand, theme)
  else if (theme.scenery === 'pines') pines(scene, terrain, rand)
  else city(scene, terrain, rand, anisotropy)
  if (theme.clouds) buildClouds(scene, rand, theme.clouds)
}
