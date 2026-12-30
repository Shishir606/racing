import * as THREE from 'three'
import type { Theme } from './maps.ts'
import { buildScenery, buildSnowfall, canvasTexture, seeded, type Terrain } from './scenery.ts'
import {
  BARRIER, EDGE, ROAD_HALF, SAMPLES, SHOULDER, SHOULDER_DROP, sampleAt, samples, trackLength,
} from './track.ts'

const WORLD_SIZE = 1100

const smooth = THREE.MathUtils.smoothstep

const terrainFor = (theme: Theme): Terrain => (x, z) => {
  let nearest = Infinity, near = 0, sum = 0, weights = 0
  for (let i = 0; i < SAMPLES; i += 2) {
    const s = samples[i], d2 = (s.x - x) ** 2 + (s.z - z) ** 2
    if (d2 < nearest) { nearest = d2; near = s.y }
    const w = 1 / (d2 + 60) ** 2
    sum += s.y * w; weights += w
  }
  const d = Math.sqrt(nearest)
  const road = THREE.MathUtils.lerp(near, sum / weights, smooth(d, 16, 34)) - SHOULDER_DROP
  return { height: THREE.MathUtils.lerp(road, theme.land(x, z), smooth(d, 22, 95)), distance: d }
}

type GroundColor = (x: number, z: number) => THREE.Color

function groundColor(theme: Theme): GroundColor {
  const [a, b] = theme.ground.map((c) => new THREE.Color(c)), tint = new THREE.Color()
  return (x, z) => {
    const n = 0.5 + 0.25 * Math.sin(x * 0.045 + Math.sin(z * 0.03) * 2) + 0.25 * Math.cos(z * 0.052 + x * 0.013)
    return tint.lerpColors(a, b, n)
  }
}

interface Rail { lateral: number; rise: number }
interface RibbonOptions { tile?: number; colored?: GroundColor; include?: (i: number) => boolean }

/** A strip following the track between two offsets; `left` must be the larger lateral for it to face up. */
function ribbon(left: Rail, right: Rail, { tile = 14, colored, include }: RibbonOptions = {}) {
  const position: number[] = [], uv: number[] = [], color: number[] = [], index: number[] = []
  const repeats = Math.round(trackLength / tile)
  for (let i = 0; i <= SAMPLES; i++) {
    const s = sampleAt(i)
    for (const [k, rail] of [left, right].entries()) {
      const x = s.x + s.tz * rail.lateral, z = s.z - s.tx * rail.lateral
      position.push(x, s.y + rail.rise, z)
      uv.push(k, (i / SAMPLES) * repeats)
      if (colored) color.push(...colored(x, z).toArray())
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

function buildSky({ sky: colors, glow }: Theme, sun: THREE.Vector3) {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      sun: { value: sun }, horizon: { value: new THREE.Color(colors.horizon) },
      zenith: { value: new THREE.Color(colors.zenith) }, middle: { value: new THREE.Color(colors.middle) },
      glow: { value: new THREE.Color(glow) }, stars: { value: colors.stars },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 sun, horizon, middle, zenith, glow;
      uniform float stars;
      varying vec3 vDir;
      #include <common>
      #include <dithering_pars_fragment>
      void main() {
        vec3 d = normalize(vDir);
        float h = max(d.y, 0.0);
        vec3 c = mix(horizon, middle, smoothstep(0.0, 0.22, h));
        c = mix(c, zenith, smoothstep(0.12, 0.85, h));
        float s = max(dot(d, sun), 0.0);
        if (stars > 0.0) {
          // One possible star per cell of a grid wrapped around the sky.
          vec3 cell = floor(d * 90.0), at = fract(d * 90.0) - 0.5;
          float pick = fract(sin(dot(cell, vec3(127.1, 311.7, 74.7))) * 43758.5453);
          c += stars * step(0.985, pick) * smoothstep(0.3, 0.05, length(at)) * smoothstep(0.08, 0.35, h) * vec3(0.8, 0.85, 1.0);
        }
        c += glow * (pow(s, 14.0) * 0.16 + pow(s, 220.0) * 0.5 + smoothstep(0.9993, 0.9997, s) * 4.0);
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

function buildTerrain(theme: Theme, terrain: Terrain, ground: GroundColor) {
  const g = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, 220, 220).rotateX(-Math.PI / 2)
  const p = g.attributes.position
  for (let i = 0; i < p.count; i++) p.setY(i, terrain(p.getX(i), p.getZ(i)).height - 0.03)
  g.computeVertexNormals()
  const n = g.attributes.normal, colors = new Float32Array(p.count * 3)
  const cliff = theme.cliff?.map((c) => new THREE.Color(c)), rock = new THREE.Color()
  for (let i = 0; i < p.count; i++) {
    const c = ground(p.getX(i), p.getZ(i))
    if (cliff) {
      rock.lerpColors(cliff[0], cliff[1], 0.5 + 0.5 * Math.sin(p.getY(i) * 0.7))
      c.lerp(rock, smooth(1 - n.getY(i), 0.16, 0.32))
    }
    c.toArray(colors, i * 3)
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return g
}

function buildRoad(scene: THREE.Object3D, theme: Theme, anisotropy: number, grass: THREE.Material, colored: GroundColor) {
  const rand = seeded(7)
  const asphalt = canvasTexture(1024, 1024, anisotropy, (c) => {
    c.fillStyle = theme.asphalt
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
    c.fillStyle = theme.kerb; c.fillRect(0, 0, 64, 128)
  })
  const add = (g: THREE.BufferGeometry, m: THREE.Material, cast = false) => {
    const mesh = new THREE.Mesh(g, m)
    mesh.receiveShadow = true
    mesh.castShadow = cast
    scene.add(mesh)
  }
  add(ribbon({ lateral: ROAD_HALF, rise: 0 }, { lateral: -ROAD_HALF, rise: 0 }),
    new THREE.MeshStandardMaterial({ map: asphalt, roughness: 0.86, envMapIntensity: 0.5 }))

  // Striped kerbs through corners, plain concrete on the straights.
  const cornering = samples.map((_, i) => {
    for (let k = -8; k <= 8; k++) if (Math.abs(sampleAt(i + k).curvature) > 0.014) return true
    return false
  })
  const kerbMaterial = new THREE.MeshStandardMaterial({ map: kerb, roughness: 0.6 })
  const concrete = new THREE.MeshStandardMaterial({ color: '#c9ccc9', roughness: 0.85 })
  const rail = new THREE.MeshStandardMaterial({ color: '#f3f5f6', roughness: 0.4, side: THREE.DoubleSide })
  const accent = new THREE.MeshStandardMaterial({ color: theme.accent, emissive: theme.accent, emissiveIntensity: theme.accentGlow, roughness: 0.4, side: THREE.DoubleSide })
  for (const side of [1, -1]) {
    const strip = (inner: Rail, outer: Rail, o?: RibbonOptions) => {
      const a = { ...inner, lateral: inner.lateral * side }, b = { ...outer, lateral: outer.lateral * side }
      return side > 0 ? ribbon(b, a, o) : ribbon(a, b, o)
    }
    const inner = { lateral: ROAD_HALF, rise: 0 }, outer = { lateral: EDGE, rise: 0 }
    add(strip(inner, outer, { tile: 4, include: (i) => cornering[i] }), kerbMaterial)
    add(strip(inner, outer, { include: (i) => !cornering[i] }), concrete)
    add(strip(outer, { lateral: SHOULDER, rise: -SHOULDER_DROP }, { colored }), grass)
    add(strip({ lateral: SHOULDER, rise: -SHOULDER_DROP }, { lateral: BARRIER + 1.5, rise: -SHOULDER_DROP - 0.01 }, { colored }), grass)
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

function buildStart(scene: THREE.Object3D, theme: Theme, anisotropy: number) {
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
  const accent = new THREE.MeshStandardMaterial({ color: theme.accent, emissive: theme.accent, emissiveIntensity: theme.accentGlow, roughness: 0.4 })
  const width = (BARRIER + 1) * 2
  const box = (w: number, h: number, d: number, x: number, y: number, mat: THREE.Material | THREE.Material[]) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat)
    b.position.set(x, y, 0)
    b.castShadow = true
    group.add(b)
  }
  for (const side of [1, -1]) box(0.7, 8, 0.7, (side * width) / 2, 4, white)
  box(width + 0.7, 0.35, 0.9, 0, 8.1, accent)
  const banner = new THREE.MeshStandardMaterial({ map: checks(52, 3), roughness: 0.6 })
  box(width - 0.7, 1.5, 0.3, 0, 7.1, [white, white, white, white, banner, banner])
  scene.add(group)
}

/** Free everything a finished-with map put on the graphics card. */
function release(group: THREE.Object3D) {
  group.traverse((o) => {
    if (o instanceof THREE.InstancedMesh || o instanceof THREE.DirectionalLight) o.dispose()
    if (!(o instanceof THREE.Mesh || o instanceof THREE.Points)) return
    o.geometry.dispose()
    for (const m of [o.material].flat()) {
      m.map?.dispose()
      m.emissiveMap?.dispose()
      m.dispose()
    }
  })
}

/** Build the scenery around the currently loaded track and add it to the scene. */
export function buildWorld(renderer: THREE.WebGLRenderer, scene: THREE.Scene, theme: Theme) {
  const world = new THREE.Group()
  const sunward = new THREE.Vector3(...theme.sun).normalize()
  scene.fog = new THREE.Fog(theme.sky.horizon, ...theme.fog)
  const sky = buildSky(theme, sunward)

  // Light the scene from the sky itself, so paint and glass reflect the real horizon.
  const probe = new THREE.Scene()
  probe.add(sky)
  const mirror = new THREE.Mesh(new THREE.CircleGeometry(1000, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: theme.reflected }))
  mirror.position.y = -30
  probe.add(mirror)
  const pmrem = new THREE.PMREMGenerator(renderer)
  const environment = pmrem.fromScene(probe, 0, 1, 3000)
  scene.environment = environment.texture
  scene.environmentIntensity = 0.55
  pmrem.dispose()
  release(mirror)
  world.add(sky)

  const sun = new THREE.DirectionalLight(theme.sunColor, theme.sunIntensity)
  sun.castShadow = true
  sun.shadow.mapSize.set(4096, 4096)
  const reach = 95
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 420 })
  sun.shadow.bias = -0.0005
  sun.shadow.normalBias = 0.09
  sun.shadow.radius = 2.5
  // Tinted bounce light keeps shadows from turning sky blue.
  world.add(sun, sun.target, new THREE.HemisphereLight(...theme.ambient))

  const anisotropy = renderer.capabilities.getMaxAnisotropy()
  const grass = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 })
  const terrain = terrainFor(theme), ground = groundColor(theme)
  const land = new THREE.Mesh(buildTerrain(theme, terrain, ground), grass)
  land.receiveShadow = true
  world.add(land)
  buildRoad(world, theme, anisotropy, grass, ground)
  buildStart(world, theme, anisotropy)
  buildScenery(world, theme, terrain, anisotropy)
  const snow = theme.snowfall ? buildSnowfall(world) : undefined
  scene.add(world)

  // Moving the shadow map in whole texels stops shadow edges from shimmering.
  const texel = (reach * 2) / 4096
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), sunward).normalize()
  const up = new THREE.Vector3().crossVectors(sunward, right)
  const snapped = new THREE.Vector3()
  function follow(focus: THREE.Vector3, eye: THREE.Vector3) {
    const snap = (v: number) => Math.round(v / texel) * texel
    snapped.copy(right).multiplyScalar(snap(focus.dot(right)))
      .addScaledVector(up, snap(focus.dot(up)))
      .addScaledVector(sunward, focus.dot(sunward))
    sun.target.position.copy(snapped)
    sun.position.copy(snapped).addScaledVector(sunward, 200)
    sky.position.copy(eye)
    snow?.(eye)
  }
  function dispose() {
    scene.remove(world)
    release(world)
    environment.dispose()
  }
  return { follow, dispose }
}
