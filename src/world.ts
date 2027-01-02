import * as THREE from 'three'
import { HANDHELD } from './device.ts'
import { buildCircuit } from './circuit.ts'
import type { Theme } from './maps.ts'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { buildScenery, buildSnowfall, canvasTexture, type GroundColor, type Terrain } from './scenery.ts'
import { detail, noiseTexture } from './surfaces.ts'
import {
  BARRIER, EDGE, ROAD_HALF, SHOULDER, SHOULDER_DROP, sampleAt, sampleCount, samples, trackLength, type Sample,
} from './track.ts'
import { isGravel } from './venue.ts'

/** Metres between points of the land, and the size of the pieces it is drawn in. */
const CELL = 5, PIECE = 44

const smooth = THREE.MathUtils.smoothstep

function terrainFor(theme: Theme): Terrain {
  // On long tracks, sort the road into squares so each lookup only visits what is nearby. It has no say beyond 95 m.
  const reach = sampleCount > 720 ? 100 : Infinity
  const areas = Map.groupBy(samples.filter((_, i) => i % 2 === 0), (s) => Math.floor(s.x / reach) * 1000 + Math.floor(s.z / reach))
  return (x, z) => {
    let nearest = Infinity, near = samples[0], sum = 0, weights = 0
    const column = Math.floor(x / reach), row = Math.floor(z / reach)
    for (let c = column - 1; c <= column + 1; c++) for (let r = row - 1; r <= row + 1; r++) {
      for (const s of areas.get(c * 1000 + r) ?? []) {
        const d2 = (s.x - x) ** 2 + (s.z - z) ** 2
        if (d2 >= reach ** 2) continue
        if (d2 < nearest) { nearest = d2; near = s }
        const w = ((1 - d2 / reach ** 2) / (d2 + 60)) ** 2
        sum += s.y * w; weights += w
      }
    }
    if (!weights) {
      // Out here only the land matters, and roughly how far off the track is.
      for (let i = 0; i < sampleCount; i += 12) nearest = Math.min(nearest, (samples[i].x - x) ** 2 + (samples[i].z - z) ** 2)
      return { height: theme.land(x, z), distance: Math.max(reach, Math.sqrt(nearest)) }
    }
    const away = Math.sqrt(nearest), side = (x - near.x) * near.tz - (z - near.z) * near.tx > 0 ? 0 : 1
    // The level ground beside a venue counts as if it weren't there.
    const d = away < BARRIER ? away : Math.max(BARRIER, away - near.level[side])
    const road = THREE.MathUtils.lerp(near.y, sum / weights, smooth(d, 16, 34)) - SHOULDER_DROP
    return { height: THREE.MathUtils.lerp(road, theme.land(x, z), smooth(d, 22, 95)), distance: d, covered: away < Math.max(near.walls[side], side ? near.lane : 0) }
  }
}

function groundColor(theme: Theme): GroundColor {
  const [a, b] = theme.ground.map((c) => new THREE.Color(c)), tint = new THREE.Color()
  return (x, z) => {
    const n = 0.5 + 0.25 * Math.sin(x * 0.045 + Math.sin(z * 0.03) * 2) + 0.25 * Math.cos(z * 0.052 + x * 0.013)
    return tint.lerpColors(a, b, n)
  }
}

interface Rail { lateral: number | ((s: Sample) => number); rise: number }
interface RibbonOptions { tile?: number; colored?: GroundColor; include?: (i: number) => boolean }

/** A strip following the track between two offsets; `left` must be the larger lateral for it to face up. */
function ribbon(left: Rail, right: Rail, { tile = 14, colored, include }: RibbonOptions = {}) {
  const position: number[] = [], uv: number[] = [], color: number[] = [], index: number[] = []
  const repeats = Math.round(trackLength / tile)
  for (let i = 0; i <= sampleCount; i++) {
    const s = sampleAt(i)
    for (const [k, rail] of [left, right].entries()) {
      const lateral = typeof rail.lateral === 'number' ? rail.lateral : rail.lateral(s)
      const x = s.x + s.tz * lateral, z = s.z - s.tx * lateral
      position.push(x, s.y + rail.rise, z)
      uv.push(k, (i / sampleCount) * repeats)
      if (colored) color.push(...colored(x, z).toArray())
    }
    if (i < sampleCount && (!include || include(i))) {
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

function buildSky({ sky: colors, glow, clouds }: Theme, sun: THREE.Vector3) {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      sun: { value: sun }, horizon: { value: new THREE.Color(colors.horizon) },
      zenith: { value: new THREE.Color(colors.zenith) }, middle: { value: new THREE.Color(colors.middle) },
      glow: { value: new THREE.Color(glow) }, stars: { value: colors.stars },
      noiseMap: { value: noiseTexture() }, cover: { value: clouds.cover }, time: { value: 0 },
      lit: { value: new THREE.Color(clouds.lit) }, shade: { value: new THREE.Color(clouds.shade) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 sun, horizon, middle, zenith, glow, lit, shade;
      uniform float stars, cover, time;
      uniform sampler2D noiseMap;
      varying vec3 vDir;
      #include <common>
      #include <dithering_pars_fragment>
      float cloud(vec2 p) {
        vec2 drift = vec2(time * 0.0011, time * 0.0004);
        float big = texture2D(noiseMap, p * 0.055 + drift).a, mid = texture2D(noiseMap, p * 0.17 + drift * 1.6).r;
        float fine = texture2D(noiseMap, p * 0.6 + drift * 2.0).r;
        return big * 0.62 + mid * 0.27 + fine * 0.11;
      }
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
        // Clouds on a flat layer overhead, shaded by comparing thickness a little way towards the sun.
        vec2 p = d.xz / (h + 0.09);
        float edge = mix(0.72, 0.36, cover), here = cloud(p);
        float body = smoothstep(edge, edge + 0.13, here) * smoothstep(0.015, 0.16, h);
        float towards = cloud(p + normalize(sun.xz) * 0.55);
        float light = clamp(0.72 + (here - towards) * 3.2 - smoothstep(edge + 0.08, edge + 0.32, here) * 0.45, 0.0, 1.0);
        vec3 puff = mix(shade, lit, light) + glow * pow(s, 9.0) * 0.45 * (1.0 - body * 0.6);
        c = mix(c, mix(puff, horizon, 0.45 * (1.0 - smoothstep(0.02, 0.3, h))), body * 0.94);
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
  const [across, along] = (['x', 'z'] as const).map((k) =>
    PIECE * Math.ceil((2 * Math.max(550, 300 + Math.max(...samples.map((s) => Math.abs(s[k]))))) / CELL / PIECE))
  const g = new THREE.PlaneGeometry(across * CELL, along * CELL, across, along).rotateX(-Math.PI / 2)
  const p = g.attributes.position
  for (let i = 0; i < p.count; i++) {
    const { height, covered } = terrain(p.getX(i), p.getZ(i))
    // Kept well below gravel and tarmac, which are laid on top.
    p.setY(i, height - (theme.venue && covered ? 0.35 : 0.03))
  }
  g.computeVertexNormals()
  const colors = new Float32Array(p.count * 3)
  for (let i = 0; i < p.count; i++) ground(p.getX(i), p.getZ(i)).toArray(colors, i * 3)
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  g.deleteAttribute('uv')

  // Pieces share the points above and differ only in which triangles they draw, so those out of view can be skipped.
  const faces = g.index!.array, pieces: THREE.BufferGeometry[] = []
  for (let row = 0; row < along; row += PIECE) for (let column = 0; column < across; column += PIECE) {
    const index: number[] = [], box = new THREE.Box3(), corner = new THREE.Vector3()
    for (let r = row; r < row + PIECE; r++) for (const i of faces.subarray((r * across + column) * 6, (r * across + column + PIECE) * 6)) {
      index.push(i)
      box.expandByPoint(corner.fromBufferAttribute(p, i))
    }
    const piece = new THREE.BufferGeometry()
    for (const name of ['position', 'normal', 'color']) piece.setAttribute(name, g.attributes[name])
    piece.setIndex(index)
    piece.boundingBox = box
    piece.boundingSphere = box.getBoundingSphere(new THREE.Sphere())
    pieces.push(piece)
  }
  return pieces
}

/** Cross-section of a steel crash barrier: a W-shaped beam facing the road. Measured from where the barriers stand. */
const BEAM = [[0.06, 0.4], [0, 0.45], [0, 0.52], [0.07, 0.59], [0.07, 0.65], [0, 0.72], [0, 0.79], [0.06, 0.84], [0.12, 0.85]]
  .map(([out, rise]) => ({ out, rise }))

function buildRoad(scene: THREE.Object3D, theme: Theme, anisotropy: number, grass: THREE.Material, colored: GroundColor) {
  const asphalt = canvasTexture(1024, 1024, anisotropy, (c) => {
    c.fillStyle = theme.asphalt
    c.fillRect(0, 0, 1024, 1024)
    c.fillStyle = '#dcdcd6'
    c.fillRect(22, 0, 14, 1024)
    c.fillRect(1024 - 36, 0, 14, 1024)
    c.fillStyle = '#c9c9c2'
    if (!theme.venue) c.fillRect(507, 256, 10, 400)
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
    detail(new THREE.MeshStandardMaterial({ map: asphalt }), theme.wet ? 'wetRoad' : 'road'))

  // Striped kerbs through corners, plain concrete on the straights.
  const cornering = samples.map((_, i) => {
    for (let k = -8; k <= 8; k++) if (Math.abs(sampleAt(i + k).curvature) > 0.014) return true
    return false
  })
  const kerbMaterial = detail(new THREE.MeshStandardMaterial({ map: kerb, roughness: 0.7 }), 'stone')
  const concrete = detail(new THREE.MeshStandardMaterial({ color: '#a09e98', roughness: 0.9 }), 'stone')
  const rail = new THREE.MeshStandardMaterial({ color: '#b4b8bb', roughness: 0.42, metalness: 0.75, side: THREE.DoubleSide })
  const accent = new THREE.MeshStandardMaterial({ color: theme.accent, emissive: theme.accent, emissiveIntensity: theme.accentGlow, roughness: 0.4, side: THREE.DoubleSide })
  for (const side of [1, -1]) {
    const strip = (inner: Rail, outer: Rail, o?: RibbonOptions) => {
      const mirror = ({ lateral, rise }: Rail): Rail => ({ rise, lateral: typeof lateral === 'number' ? lateral * side : (s) => lateral(s) * side })
      const a = mirror(inner), b = mirror(outer)
      return side > 0 ? ribbon(b, a, o) : ribbon(a, b, o)
    }
    const k = side > 0 ? 0 : 1, wall = (out: number) => (s: Sample) => s.walls[k] + out
    // Set-back barriers and the pit wall are built with the rest of the venue.
    const railed = (i: number) => !isGravel(sampleAt(i), side as 1 | -1) && !(k && sampleAt(i).lane > BARRIER + 8)
    const inner = { lateral: ROAD_HALF, rise: 0 }, outer = { lateral: EDGE, rise: 0 }
    add(strip(inner, outer, { tile: 4, include: (i) => cornering[i] }), kerbMaterial)
    add(strip(inner, outer, { include: (i) => !cornering[i] }), concrete)
    add(strip(outer, { lateral: SHOULDER, rise: -SHOULDER_DROP }, { colored }), grass)
    add(strip({ lateral: SHOULDER, rise: -SHOULDER_DROP }, { lateral: wall(1.5), rise: -SHOULDER_DROP - 0.01 }, { colored }), grass)
    add(mergeGeometries(BEAM.slice(1).map((edge, i) => strip({ lateral: wall(BEAM[i].out), rise: BEAM[i].rise }, { lateral: wall(edge.out), rise: edge.rise }, { include: railed }))), rail, true)
    if (theme.accentGlow) add(strip({ lateral: wall(0.02), rise: 0.88 }, { lateral: wall(0.1), rise: 0.88 }), accent)
  }

  const every = 6
  const posts = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.12, 1.2, 0.16), new THREE.MeshStandardMaterial({ color: '#8f9497', roughness: 0.5, metalness: 0.6 }),
    (sampleCount / every) * 2)
  const m = new THREE.Matrix4()
  for (let i = 0; i < sampleCount / every; i++) {
    const s = sampleAt(i * every)
    for (const side of [1, -1]) {
      const l = side * (s.walls[side > 0 ? 0 : 1] + 0.16)
      posts.setMatrixAt(i * 2 + (side > 0 ? 0 : 1), m.makeTranslation(s.x + s.tz * l, s.y + 0.2, s.z - s.tx * l))
    }
  }
  posts.castShadow = true
  scene.add(posts)
  if (!theme.venue) buildChevrons(scene, anisotropy)
}

/** Warning boards behind the barrier on the outside of sharper corners, pointing the way round. */
function buildChevrons(scene: THREE.Object3D, anisotropy: number) {
  const boards = samples.flatMap((s, i) => (i % 5 === 0 && Math.abs(s.curvature) > 0.02 ? [{ s, side: s.curvature > 0 ? -1 : 1 }] : []))
  if (!boards.length) return
  const arrow = canvasTexture(256, 256, anisotropy, (c) => {
    c.fillStyle = '#b3201c'; c.fillRect(0, 0, 256, 256)
    c.fillStyle = '#e9e7e1'
    c.beginPath()
    for (const [x, y] of [[60, 28], [128, 28], [204, 128], [128, 228], [60, 228], [136, 128]]) c.lineTo(x, y)
    c.fill()
  })
  const face = new THREE.MeshStandardMaterial({ map: arrow, roughness: 0.4 }), steel = new THREE.MeshStandardMaterial({ color: '#777c80', roughness: 0.5, metalness: 0.6 })
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1.25, 1.25, 0.06), [steel, steel, steel, steel, face, steel], boards.length)
  const legs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.1, 1.7, 0.08).translate(0, -1, -0.06), steel, boards.length)
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), flip = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI)
  boards.forEach(({ s, side }, i) => {
    const l = side * (BARRIER + 0.9), at = new THREE.Vector3(s.x + s.tz * l, s.y + 1.55, s.z - s.tx * l)
    // Face partly back towards oncoming cars.
    const inward = new THREE.Vector3(-s.tz * side - s.tx * 0.9, 0, s.tx * side - s.tz * 0.9)
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(inward.x, inward.z))
    legs.setMatrixAt(i, m.compose(at, q, new THREE.Vector3(1, 1, 1)))
    // The drawn arrow points to the reader's right.
    if (side < 0) q.multiply(flip)
    mesh.setMatrixAt(i, m.compose(at, q, new THREE.Vector3(1, 1, 1)))
  })
  mesh.castShadow = legs.castShadow = true
  scene.add(mesh, legs)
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
  scene.add(group)
  if (theme.venue) return // it has its own gantry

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
}

/** Free everything a finished-with map put on the graphics card. */
function release(group: THREE.Object3D) {
  group.traverse((o) => {
    if (o instanceof THREE.InstancedMesh || o instanceof THREE.DirectionalLight) o.dispose()
    if (!(o instanceof THREE.Mesh || o instanceof THREE.Points)) return
    o.geometry.dispose()
    for (const m of [o.material].flat()) {
      for (const value of Object.values(m)) if (value instanceof THREE.Texture) value.dispose()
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
  release(mirror)
  world.add(sky)

  const sun = new THREE.DirectionalLight(theme.sunColor, theme.sunIntensity)
  sun.castShadow = true
  const shadowSize = HANDHELD ? 2048 : 4096
  sun.shadow.mapSize.set(shadowSize, shadowSize)
  // Three.js would pair the depths with a full-colour picture nobody looks at. A smaller format for each saves 80 MB.
  sun.shadow.map = new THREE.WebGLRenderTarget(shadowSize, shadowSize, { format: THREE.RedFormat })
  const depths = sun.shadow.map.depthTexture = new THREE.DepthTexture(shadowSize, shadowSize, THREE.UnsignedShortType)
  depths.compareFunction = THREE.LessEqualCompare
  depths.minFilter = depths.magFilter = THREE.LinearFilter
  const reach = 95
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 420 })
  sun.shadow.camera.updateProjectionMatrix()
  sun.shadow.bias = -0.0005
  sun.shadow.normalBias = 0.09
  sun.shadow.radius = 2
  // Tinted bounce light keeps shadows from turning sky blue.
  world.add(sun, sun.target, new THREE.HemisphereLight(...theme.ambient))

  const anisotropy = Math.min(HANDHELD ? 4 : 16, renderer.capabilities.getMaxAnisotropy())
  const grass = detail(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }), theme.surface, theme.cliff && { low: theme.cliff[0], high: theme.cliff[1] })
  const terrain = terrainFor(theme), ground = groundColor(theme)
  for (const piece of buildTerrain(theme, terrain, ground)) {
    const land = new THREE.Mesh(piece, grass)
    land.receiveShadow = true
    world.add(land)
  }
  buildRoad(world, theme, anisotropy, grass, ground)
  buildStart(world, theme, anisotropy)
  const startLights = theme.venue && buildCircuit(world, theme, anisotropy)
  const lamps = buildScenery(world, theme, terrain, ground, anisotropy)
  const snow = theme.snowfall ? buildSnowfall(world) : undefined
  scene.add(world)

  // At night, the nearest street lamps and the player's headlights really light the scene.
  const near = lamps.length ? Array.from({ length: 3 }, () => new THREE.PointLight('#ffd09a', 90, 25, 2)) : []
  const beam = lamps.length ? new THREE.SpotLight('#e6eeff', 0, 75, 0.5, 0.7, 1.4) : undefined
  if (near.length) world.add(...near)
  if (beam) world.add(beam, beam.target)

  // Moving the shadow map in whole texels stops shadow edges from shimmering.
  const texel = (reach * 2) / shadowSize
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), sunward).normalize()
  const up = new THREE.Vector3().crossVectors(sunward, right)
  const snapped = new THREE.Vector3()
  function follow(focus: THREE.Vector3, eye: THREE.Vector3, car?: THREE.Object3D) {
    const snap = (v: number) => Math.round(v / texel) * texel
    snapped.copy(right).multiplyScalar(snap(focus.dot(right)))
      .addScaledVector(up, snap(focus.dot(up)))
      .addScaledVector(sunward, focus.dot(sunward))
    sun.target.position.copy(snapped)
    sun.position.copy(snapped).addScaledVector(sunward, 200)
    sky.position.copy(eye)
    sky.material.uniforms.time.value = performance.now() / 1000
    snow?.(eye)
    if (!beam) return
    const around = car?.position ?? focus
    const closest = [...lamps].sort((a, b) => a.distanceToSquared(around) - b.distanceToSquared(around))
    near.forEach((light, i) => light.position.copy(closest[i]))
    beam.intensity = car ? 260 : 0
    if (car) {
      beam.position.set(0, 0.75, 2.3).applyQuaternion(car.quaternion).add(car.position)
      beam.target.position.set(0, -0.4, 20).applyQuaternion(car.quaternion).add(car.position)
    }
  }

  // Take a second look around from the first straight, clear of the start gantry, so cars and wet roads mirror the real surroundings.
  const start = sampleAt(26), here = new THREE.Vector3(start.x, start.y + 3, start.z)
  follow(here, here)
  scene.remove(world)
  probe.clear()
  probe.add(world)
  probe.environment = environment.texture
  probe.environmentIntensity = 0.55
  probe.fog = scene.fog
  const surroundings = pmrem.fromScene(probe, 0, 0.5, 2600, { position: here })
  probe.remove(world)
  scene.add(world)
  scene.environment = surroundings.texture
  scene.environmentIntensity = 0.7
  environment.dispose()
  pmrem.dispose()

  function dispose() {
    scene.remove(world)
    release(world)
    surroundings.dispose()
  }
  return { follow, dispose, terrain, startLights }
}
