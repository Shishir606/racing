import * as THREE from 'three'
import {
  BARRIER, EDGE, ROAD_HALF, SAMPLES, SHOULDER, SHOULDER_DROP, sampleAt, samples, trackLength,
} from './track.ts'

export const SUN_DIRECTION = new THREE.Vector3(-0.55, 0.62, -0.42).normalize()
const HORIZON = new THREE.Color('#d5e8f0')
const GRASS_A = new THREE.Color('#7fb55f')
const GRASS_B = new THREE.Color('#5f9d58')
const WORLD_SIZE = 1100

/** Small seeded generator so every player sees the same scenery. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const smooth = THREE.MathUtils.smoothstep

function hills(x: number, z: number) {
  const roll = Math.sin(x * 0.017 + 1.3) * Math.cos(z * 0.014 - 0.6) * 5 + Math.sin(x * 0.031 - z * 0.023) * 2.5
  const r = Math.hypot(x, z)
  const rim = smooth(r, 270, 520) * (38 + 26 * Math.sin(Math.atan2(z, x) * 5 + 1) + 14 * Math.sin(Math.atan2(z, x) * 11))
  return 5 + roll + rim
}

function terrainAt(x: number, z: number) {
  let nearest = Infinity, near = 0, sum = 0, weights = 0
  for (let i = 0; i < SAMPLES; i += 2) {
    const s = samples[i], d2 = (s.x - x) ** 2 + (s.z - z) ** 2
    if (d2 < nearest) { nearest = d2; near = s.y }
    const w = 1 / (d2 + 60) ** 2
    sum += s.y * w; weights += w
  }
  const d = Math.sqrt(nearest)
  const road = THREE.MathUtils.lerp(near, sum / weights, smooth(d, 16, 34)) - SHOULDER_DROP
  return { height: THREE.MathUtils.lerp(road, hills(x, z), smooth(d, 22, 95)), distance: d }
}

const tint = new THREE.Color()
function grassColor(x: number, z: number) {
  const n = 0.5 + 0.25 * Math.sin(x * 0.045 + Math.sin(z * 0.03) * 2) + 0.25 * Math.cos(z * 0.052 + x * 0.013)
  return tint.lerpColors(GRASS_A, GRASS_B, n)
}

interface Rail { lateral: number; rise: number }
interface RibbonOptions { tile?: number; colored?: boolean; include?: (i: number) => boolean }

/** A strip following the track between two offsets; `left` must be the larger lateral for it to face up. */
function ribbon(left: Rail, right: Rail, { tile = 14, colored = false, include }: RibbonOptions = {}) {
  const position: number[] = [], uv: number[] = [], color: number[] = [], index: number[] = []
  const repeats = Math.round(trackLength / tile)
  for (let i = 0; i <= SAMPLES; i++) {
    const s = sampleAt(i)
    for (const [k, rail] of [left, right].entries()) {
      const x = s.x + s.tz * rail.lateral, z = s.z - s.tx * rail.lateral
      position.push(x, s.y + rail.rise, z)
      uv.push(k, (i / SAMPLES) * repeats)
      if (colored) color.push(...grassColor(x, z).toArray())
    }
    if (i < SAMPLES && (!include || include(i))) {
      const a = i * 2
      index.push(a + 1, a + 3, a, a, a + 3, a + 2)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  if (colored) g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3))
  g.setIndex(index)
  g.computeVertexNormals()
  return g
}

function canvasTexture(w: number, h: number, anisotropy: number, draw: (c: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  draw(canvas.getContext('2d')!)
  const t = new THREE.CanvasTexture(canvas)
  t.colorSpace = THREE.SRGBColorSpace
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.anisotropy = anisotropy
  return t
}

function buildSky() {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      sun: { value: SUN_DIRECTION }, horizon: { value: HORIZON },
      zenith: { value: new THREE.Color('#3f8fd2') }, middle: { value: new THREE.Color('#8cc4e8') },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 sun, horizon, middle, zenith;
      varying vec3 vDir;
      #include <common>
      #include <dithering_pars_fragment>
      void main() {
        vec3 d = normalize(vDir);
        float h = max(d.y, 0.0);
        vec3 c = mix(horizon, middle, smoothstep(0.0, 0.22, h));
        c = mix(c, zenith, smoothstep(0.12, 0.85, h));
        float s = max(dot(d, sun), 0.0);
        c += vec3(1.0, 0.86, 0.62) * (pow(s, 14.0) * 0.16 + pow(s, 220.0) * 0.5 + smoothstep(0.9993, 0.9997, s) * 4.0);
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <dithering_fragment>
      }`,
    dithering: true,
  })
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1200, 48, 24), material)
  sky.frustumCulled = false
  sky.renderOrder = -1
  return sky
}

function buildTerrain() {
  const g = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, 220, 220).rotateX(-Math.PI / 2)
  const p = g.attributes.position
  const colors = new Float32Array(p.count * 3)
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i)
    p.setY(i, terrainAt(x, z).height - 0.03)
    grassColor(x, z).toArray(colors, i * 3)
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  g.computeVertexNormals()
  return g
}

function buildRoad(scene: THREE.Scene, anisotropy: number, grass: THREE.Material) {
  const rand = seeded(7)
  const asphalt = canvasTexture(1024, 1024, anisotropy, (c) => {
    c.fillStyle = '#4a4e57'
    c.fillRect(0, 0, 1024, 1024)
    for (let i = 0; i < 9000; i++) {
      c.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,.02)' : 'rgba(0,0,0,.035)'
      c.fillRect(rand() * 1024, rand() * 1024, 2, 2)
    }
    c.fillStyle = '#f4f5f2'
    c.fillRect(22, 0, 14, 1024)
    c.fillRect(1024 - 36, 0, 14, 1024)
    c.fillStyle = 'rgba(244,245,242,.6)'
    c.fillRect(507, 256, 10, 400)
  })
  const kerb = canvasTexture(64, 256, anisotropy, (c) => {
    c.fillStyle = '#f5f3ee'; c.fillRect(0, 0, 64, 256)
    c.fillStyle = '#e2483d'; c.fillRect(0, 0, 64, 128)
  })
  const add = (g: THREE.BufferGeometry, m: THREE.Material, cast = false) => {
    const mesh = new THREE.Mesh(g, m)
    mesh.receiveShadow = true
    mesh.castShadow = cast
    scene.add(mesh)
  }
  add(ribbon({ lateral: ROAD_HALF, rise: 0 }, { lateral: -ROAD_HALF, rise: 0 }),
    new THREE.MeshStandardMaterial({ map: asphalt, roughness: 0.86, envMapIntensity: 0.5 }))

  // Red and white kerbs through corners, plain concrete on the straights.
  const cornering = samples.map((_, i) => {
    for (let k = -8; k <= 8; k++) if (Math.abs(sampleAt(i + k).curvature) > 0.014) return true
    return false
  })
  const kerbMaterial = new THREE.MeshStandardMaterial({ map: kerb, roughness: 0.6 })
  const concrete = new THREE.MeshStandardMaterial({ color: '#c9ccc9', roughness: 0.85 })
  const rail = new THREE.MeshStandardMaterial({ color: '#f3f5f6', roughness: 0.4, side: THREE.DoubleSide })
  const accent = new THREE.MeshStandardMaterial({ color: '#2f6fed', roughness: 0.4, side: THREE.DoubleSide })
  for (const side of [1, -1]) {
    const strip = (inner: Rail, outer: Rail, o?: RibbonOptions) => {
      const a = { ...inner, lateral: inner.lateral * side }, b = { ...outer, lateral: outer.lateral * side }
      return side > 0 ? ribbon(b, a, o) : ribbon(a, b, o)
    }
    const inner = { lateral: ROAD_HALF, rise: 0 }, outer = { lateral: EDGE, rise: 0 }
    add(strip(inner, outer, { tile: 4, include: (i) => cornering[i] }), kerbMaterial)
    add(strip(inner, outer, { include: (i) => !cornering[i] }), concrete)
    add(strip(outer, { lateral: SHOULDER, rise: -SHOULDER_DROP }, { colored: true }), grass)
    add(strip({ lateral: SHOULDER, rise: -SHOULDER_DROP }, { lateral: BARRIER + 1.5, rise: -SHOULDER_DROP - 0.01 }, { colored: true }), grass)
    add(strip({ lateral: BARRIER, rise: 0.3 }, { lateral: BARRIER + 0.02, rise: 0.85 }), rail, true)
    add(strip({ lateral: BARRIER, rise: 0.85 }, { lateral: BARRIER + 0.22, rise: 0.87 }), accent, true)
  }

  const every = 6
  const posts = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.14, 1.2, 0.14), new THREE.MeshStandardMaterial({ color: '#aeb6bc', roughness: 0.5 }),
    (SAMPLES / every) * 2)
  const m = new THREE.Matrix4()
  for (let i = 0; i < SAMPLES / every; i++) {
    const s = sampleAt(i * every)
    for (const side of [1, -1]) {
      const l = side * (BARRIER + 0.12)
      posts.setMatrixAt(i * 2 + (side > 0 ? 0 : 1), m.makeTranslation(s.x + s.tz * l, s.y + 0.2, s.z - s.tx * l))
    }
  }
  posts.castShadow = true
  scene.add(posts)
}

function buildStart(scene: THREE.Scene, anisotropy: number) {
  const checks = (cols: number, rows: number) => canvasTexture(cols * 32, rows * 32, anisotropy, (c) => {
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      c.fillStyle = (x + y) % 2 ? '#1d2129' : '#f7f7f5'
      c.fillRect(x * 32, y * 32, 32, 32)
    }
  })
  const s = sampleAt(0)
  const group = new THREE.Group()
  group.position.set(s.x, s.y, s.z)
  group.rotation.y = Math.atan2(s.tx, s.tz)

  const line = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_HALF * 2, 2).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: checks(28, 4), roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }))
  line.position.y = 0.02
  line.receiveShadow = true
  group.add(line)

  const white = new THREE.MeshStandardMaterial({ color: '#f3f5f6', roughness: 0.35 })
  const blue = new THREE.MeshStandardMaterial({ color: '#2f6fed', roughness: 0.4 })
  const width = (BARRIER + 1) * 2
  const box = (w: number, h: number, d: number, x: number, y: number, mat: THREE.Material | THREE.Material[]) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat)
    b.position.set(x, y, 0)
    b.castShadow = true
    group.add(b)
  }
  for (const side of [1, -1]) box(0.7, 8, 0.7, (side * width) / 2, 4, white)
  box(width + 0.7, 0.35, 0.9, 0, 8.1, blue)
  const banner = new THREE.MeshStandardMaterial({ map: checks(52, 3), roughness: 0.6 })
  box(width - 0.7, 1.5, 0.3, 0, 7.1, [white, white, white, white, banner, banner])
  scene.add(group)
}

function buildScenery(scene: THREE.Scene) {
  const rand = seeded(42)
  const spots: { x: number; y: number; z: number; size: number; turn: number; tall: boolean }[] = []
  for (let tries = 0; spots.length < 620 && tries < 9000; tries++) {
    const x = (rand() - 0.5) * 760, z = (rand() - 0.5) * 760
    // Group trees into groves, leaving open meadow between them.
    const grove = Math.sin(x * 0.028 + 2) * Math.cos(z * 0.031) + (rand() - 0.5) * 0.9
    if (grove < 0.12) continue
    const { height, distance } = terrainAt(x, z)
    if (distance < 21) continue
    spots.push({ x, y: height, z, size: 0.8 + rand() * 0.75, turn: rand() * 6.28, tall: Math.sin(x * 0.02 + z * 0.017) > 0.1 })
  }
  const up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion(), m = new THREE.Matrix4()
  const color = new THREE.Color()
  const place = (all: typeof spots, g: THREE.BufferGeometry, mat: THREE.Material, shades?: [string, string]) => {
    // Batch by area so trees outside the view or the shadow map are skipped.
    const areas = Map.groupBy(all, (t) => `${Math.floor(t.x / 190)},${Math.floor(t.z / 190)}`)
    for (const list of areas.values()) batch(list, g, mat, shades)
  }
  const batch = (list: typeof spots, g: THREE.BufferGeometry, mat: THREE.Material, shades?: [string, string]) => {
    const mesh = new THREE.InstancedMesh(g, mat, list.length)
    list.forEach((t, i) => {
      m.compose(new THREE.Vector3(t.x, t.y - 0.1, t.z), q.setFromAxisAngle(up, t.turn), new THREE.Vector3().setScalar(t.size))
      mesh.setMatrixAt(i, m)
      if (shades) mesh.setColorAt(i, color.set(shades[0]).lerp(new THREE.Color(shades[1]), (t.turn * 7) % 1))
    })
    mesh.castShadow = mesh.receiveShadow = true
    scene.add(mesh)
  }
  const bark = new THREE.MeshStandardMaterial({ color: '#8a6a50', roughness: 0.9 })
  const leaf = () => new THREE.MeshStandardMaterial({ roughness: 0.85 })
  const round = spots.filter((s) => !s.tall), tall = spots.filter((s) => s.tall)
  place(spots, new THREE.CylinderGeometry(0.22, 0.34, 3, 8, 1, true).translate(0, 1.5, 0), bark)
  place(round, new THREE.SphereGeometry(2.3, 20, 12).scale(1, 0.92, 1).translate(0, 4.4, 0), leaf(), ['#79b356', '#4f9152'])
  place(round, new THREE.SphereGeometry(1.5, 16, 10).translate(1.3, 3.5, 0.5), leaf(), ['#79b356', '#4f9152'])
  // A rounded cypress profile spun around its axis.
  const profile = Array.from({ length: 13 }, (_, i) => {
    const t = i / 12
    return new THREE.Vector2(Math.max(0.0001, 1.75 * Math.sin(Math.PI * t ** 0.62) ** 0.8), 1.4 + t * 7.6)
  })
  place(tall, new THREE.LatheGeometry(profile, 18), leaf(), ['#4f9160', '#35714f'])

  const puffs: [number, number, number, number][] = []
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2 + rand() * 0.3, r = 480 + rand() * 260, y = 150 + rand() * 90
    const size = 16 + rand() * 16
    for (let k = -2; k <= 2; k++) {
      puffs.push([Math.cos(a) * r - Math.sin(a) * k * size * 0.85, y + rand() * size * 0.2, Math.sin(a) * r + Math.cos(a) * k * size * 0.85, size * (1 - Math.abs(k) * 0.24)])
    }
  }
  const clouds = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 28, 18),
    new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, emissive: '#dfeaf3', emissiveIntensity: 0.6, envMapIntensity: 0.3, fog: false }), puffs.length)
  puffs.forEach(([x, y, z, s], i) => clouds.setMatrixAt(i, m.compose(new THREE.Vector3(x, y, z), q.identity(), new THREE.Vector3(s, s * 0.55, s))))
  scene.add(clouds)
}

export function buildWorld(renderer: THREE.WebGLRenderer) {
  const scene = new THREE.Scene()
  scene.fog = new THREE.Fog(HORIZON, 190, 760)
  const sky = buildSky()

  // Light the scene from the sky itself, so paint and glass reflect the real horizon.
  const probe = new THREE.Scene()
  probe.add(sky)
  const ground = new THREE.Mesh(new THREE.CircleGeometry(1000, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#6f8f66' }))
  ground.position.y = -30
  probe.add(ground)
  const pmrem = new THREE.PMREMGenerator(renderer)
  scene.environment = pmrem.fromScene(probe, 0, 1, 3000).texture
  scene.environmentIntensity = 0.55
  pmrem.dispose()
  scene.add(sky)

  const sun = new THREE.DirectionalLight('#fff1dc', 3)
  sun.castShadow = true
  sun.shadow.mapSize.set(4096, 4096)
  const reach = 95
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 420 })
  sun.shadow.bias = -0.0005
  sun.shadow.normalBias = 0.09
  sun.shadow.radius = 2.5
  // Warm bounce light keeps shadows neutral instead of sky blue.
  scene.add(sun, sun.target, new THREE.HemisphereLight('#fff6ea', '#b9b48f', 0.75))

  const anisotropy = renderer.capabilities.getMaxAnisotropy()
  const grass = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 })
  const terrain = new THREE.Mesh(buildTerrain(), grass)
  terrain.receiveShadow = true
  scene.add(terrain)
  buildRoad(scene, anisotropy, grass)
  buildStart(scene, anisotropy)
  buildScenery(scene)

  // Moving the shadow map in whole texels stops shadow edges from shimmering.
  const texel = (reach * 2) / 4096
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), SUN_DIRECTION).normalize()
  const up = new THREE.Vector3().crossVectors(SUN_DIRECTION, right)
  const snapped = new THREE.Vector3()
  function follow(focus: THREE.Vector3, eye: THREE.Vector3) {
    const snap = (v: number) => Math.round(v / texel) * texel
    snapped.copy(right).multiplyScalar(snap(focus.dot(right)))
      .addScaledVector(up, snap(focus.dot(up)))
      .addScaledVector(SUN_DIRECTION, focus.dot(SUN_DIRECTION))
    sun.target.position.copy(snapped)
    sun.position.copy(snapped).addScaledVector(SUN_DIRECTION, 200)
    sky.position.copy(eye)
  }
  return { scene, follow }
}
