import * as THREE from 'three'
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js'
import { ARCH_RADIUS, AXLES, WHEEL_RADIUS, cabin, carPaint, lowerBody } from './carBody.ts'

export const CAR_COLORS = ['#e8413a', '#2f7bf0', '#f6b321', '#22b07d', '#8a5cf0', '#f47a30', '#eef1f4', '#2a2f3a']
/** Real paint is deeper than the flat colours used in the menus. */
const PAINTS = ['#b5100f', '#0b3fae', '#e09a08', '#0a6b48', '#4b22a8', '#d9480c', '#dfe2e4', '#15181d']
const CALIPERS = ['#e0a80c', '#d8dbde', '#1a1c20', '#e0a80c', '#d8dbde', '#1a1c20', '#c01616', '#c01616']
const RIM = 0.262

/** A solid from a flat outline, lying in the wheel's plane and facing outward along +x. */
function plate(points: [number, number][], depth: number, bevel: number) {
  const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)))
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: 6 })
  return toCreasedNormals(g.rotateY(Math.PI / 2), 0.5)
}
const spin = (points: [number, number][], segments = 64) =>
  new THREE.LatheGeometry(points.map(([r, x]) => new THREE.Vector2(r, x)), segments).rotateZ(-Math.PI / 2)
const merge = (parts: THREE.BufferGeometry[]) => mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)))

/** Five pairs of slim forged spokes, dished in towards the hub. */
function rim() {
  const parts: THREE.BufferGeometry[] = [
    // Outer lip and barrel.
    spin([[RIM - 0.03, -0.115], [RIM - 0.022, 0.07], [RIM - 0.012, 0.1], [RIM, 0.113], [RIM + 0.008, 0.108], [RIM + 0.006, 0.09]]),
    spin([[0.0001, 0.078], [0.03, 0.078], [0.036, 0.072], [0.038, 0.05], [0.066, 0.046], [0.072, 0.02]], 40),
  ]
  for (let i = 0; i < 5; i++) for (const lean of [1, -1]) {
    const spoke = plate([[-0.011, 0.045], [0.011, 0.045], [0.0085, RIM - 0.015], [-0.0085, RIM - 0.015]], 0.02, 0.004)
    const p = spoke.attributes.position
    for (let k = 0; k < p.count; k++) {
      const r = p.getY(k), out = Math.max(0, r - 0.045) / (RIM - 0.06)
      p.setX(k, p.getX(k) + 0.03 + 0.045 * out ** 1.6)
      p.setZ(k, p.getZ(k) + lean * (0.01 + 0.036 * out))
    }
    spoke.computeVertexNormals()
    parts.push(spoke.rotateX((i / 5) * Math.PI * 2))
  }
  for (let i = 0; i < 5; i++) {
    parts.push(new THREE.CylinderGeometry(0.007, 0.007, 0.014, 6).rotateZ(Math.PI / 2).translate(0.052, 0.052, 0).rotateX(((i + 0.5) / 5) * Math.PI * 2))
  }
  return merge(parts.map((g) => { g.deleteAttribute('uv'); return g }))
}

/** Rounded shoulders, a raised sidewall band and grooved tread. */
function tyre() {
  const tread: [number, number][] = []
  for (let i = 0; i <= 28; i++) {
    const x = -0.105 + (0.21 * i) / 28, groove = [5, 11, 17, 23].includes(i)
    tread.push([WHEEL_RADIUS - (groove ? 0.009 : 0) - 0.006 * (x / 0.105) ** 4, x])
  }
  return toCreasedNormals(spin([
    [RIM - 0.004, -0.112], [0.285, -0.127], [0.32, -0.132], [0.346, -0.126], [0.36, -0.116], ...tread,
    [0.36, 0.116], [0.346, 0.126], [0.325, 0.132], [0.322, 0.1345], [0.296, 0.1335], [0.293, 0.13], [0.28, 0.125], [RIM - 0.004, 0.112],
  ], 72), 0.5)
}

function brakeDisc() {
  const parts = [spin([[0.085, -0.012], [0.205, -0.012], [0.207, 0], [0.205, 0.012], [0.085, 0.012]], 56)]
  return parts[0]
}
/** An arc of metal gripping the front of the disc. */
function caliper() {
  const points: [number, number][] = []
  for (let i = 0; i <= 10; i++) { const a = -0.42 + (0.84 * i) / 10; points.push([Math.cos(a) * 0.222, Math.sin(a) * 0.222]) }
  for (let i = 10; i >= 0; i--) { const a = -0.36 + (0.72 * i) / 10; points.push([Math.cos(a) * 0.135, Math.sin(a) * 0.135]) }
  return plate(points, 0.055, 0.008)
}

/** A wing section swept across the car, curving down at its tips. */
function wing() {
  const g = new THREE.CylinderGeometry(1, 1, 1.56, 40, 24).rotateZ(Math.PI / 2), p = g.attributes.position
  for (let i = 0; i < p.count; i++) {
    const a = Math.atan2(p.getY(i), p.getZ(i)), flat = Math.hypot(p.getY(i), p.getZ(i)), x = p.getX(i)
    const c = (1 - Math.cos(a)) / 2, thick = 0.62 * 0.12 * (1.48 * Math.sqrt(c) - 0.63 * c - 1.76 * c * c + 1.42 * c ** 3 - 0.51 * c ** 4)
    const z = 0.15 - c * 0.3
    p.setXYZ(i, x, flat * Math.sign(Math.sin(a) || 1) * thick * 0.62 + c * c * 0.055 - 0.02 * (x / 0.78) ** 4, z * (flat || 0) + (flat ? 0 : 0))
  }
  g.computeVertexNormals()
  return g
}

const geometry = {
  lower: lowerBody(),
  cabin: cabin(),
  // The inside of each wheel arch, open towards the outside.
  well: aboveSill(merge([
    new THREE.CylinderGeometry(ARCH_RADIUS + 0.004, ARCH_RADIUS + 0.004, 0.24, 64, 1, true).rotateZ(Math.PI / 2).translate(0.12, 0, 0),
    new THREE.CircleGeometry(ARCH_RADIUS + 0.004, 64).rotateY(Math.PI / 2),
  ])),
  tyre: tyre(),
  rim: rim(),
  brake: brakeDisc(),
  bell: spin([[0.0001, 0.02], [0.08, 0.02], [0.09, 0.012], [0.09, -0.012]], 32),
  caliper: caliper(),
  splitter: plateFlat([[-0.8, 0], [0.8, 0], [0.86, -0.28], [0.62, -0.02], [0.3, 0.07], [-0.3, 0.07], [-0.62, -0.02], [-0.86, -0.28]], 0.018),
  wing: wing(),
  endplate: new THREE.BoxGeometry(0.014, 0.13, 0.33),
  strut: new THREE.BoxGeometry(0.022, 0.26, 0.13),
  mirror: mirrorShell(),
  mirrorArm: new THREE.BoxGeometry(0.17, 0.022, 0.05).rotateZ(0.16),
  mirrorGlass: new THREE.CircleGeometry(1, 28).scale(0.092, 0.052, 1).rotateY(Math.PI),
  exhaust: new THREE.LatheGeometry([[0.043, -0.13], [0.048, -0.13], [0.052, 0], [0.049, 0.004], [0.044, 0], [0.041, -0.1]].map(([r, y]) => new THREE.Vector2(r, y)), 32).rotateX(-Math.PI / 2),
  exhaustInner: new THREE.CircleGeometry(0.045, 24).rotateY(Math.PI),
  plate: new THREE.PlaneGeometry(0.46, 0.115).rotateY(Math.PI),
  fin: new THREE.BoxGeometry(0.014, 0.09, 0.32),
  wiper: new THREE.BoxGeometry(0.5, 0.012, 0.018),
  shadow: new THREE.PlaneGeometry(2.9, 5.4).rotateX(-Math.PI / 2),
}

/** A thin sheet lying flat; its outline is given as x and z. */
function plateFlat(points: [number, number][], thickness: number) {
  const shape = new THREE.Shape(points.map(([x, z]) => new THREE.Vector2(x, z)))
  return new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false }).rotateX(Math.PI / 2).scale(1, 1, 1)
}
/** Drop the part of a wheel-arch liner that would hang below the car. */
function aboveSill(g: THREE.BufferGeometry) {
  const p = g.attributes.position, keep: number[] = []
  for (let i = 0; i < p.count; i += 3) if (p.getY(i) + p.getY(i + 1) + p.getY(i + 2) > -0.45) keep.push(i, i + 1, i + 2)
  g.setIndex(keep)
  return g
}
/** Domed at the front and cut flat at the back for the glass. */
function mirrorShell() {
  const g = new THREE.SphereGeometry(1, 32, 20), p = g.attributes.position
  for (let i = 0; i < p.count; i++) {
    const z = p.getZ(i), bulge = Math.sign(p.getX(i)) * Math.abs(p.getX(i)) ** 0.85, tall = Math.sign(p.getY(i)) * Math.abs(p.getY(i)) ** 0.85
    p.setXYZ(i, bulge * 0.105, tall * 0.063, z > 0 ? z * 0.1 : Math.max(-0.35, z) * 0.08)
  }
  g.computeVertexNormals()
  return g
}

const material = {
  trim: new THREE.MeshStandardMaterial({ color: '#0d0e10', roughness: 0.55 }),
  carbon: new THREE.MeshPhysicalMaterial({ color: '#101114', roughness: 0.45, clearcoat: 1, clearcoatRoughness: 0.08 }),
  well: new THREE.MeshStandardMaterial({ color: '#060607', roughness: 1, side: THREE.DoubleSide, envMapIntensity: 0.2 }),
  tyre: new THREE.MeshStandardMaterial({ color: '#141416', roughness: 0.88 }),
  rim: new THREE.MeshStandardMaterial({ color: '#8b8f94', roughness: 0.28, metalness: 1, side: THREE.DoubleSide }),
  bell: new THREE.MeshStandardMaterial({ color: '#2a2b2e', roughness: 0.5, metalness: 0.7 }),
  brake: new THREE.MeshStandardMaterial({ color: '#77797c', roughness: 0.32, metalness: 1 }),
  chrome: new THREE.MeshStandardMaterial({ color: '#b9bbbe', roughness: 0.18, metalness: 1, side: THREE.DoubleSide }),
  mirror: new THREE.MeshStandardMaterial({ color: '#d5dade', roughness: 0.03, metalness: 1 }),
  black: new THREE.MeshBasicMaterial({ color: '#020203' }),
}

let contact: THREE.MeshBasicMaterial | undefined
function contactShadow() {
  if (contact) return contact
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  const c = canvas.getContext('2d')!
  const g = c.createRadialGradient(64, 64, 12, 64, 64, 64)
  g.addColorStop(0, 'rgba(0,0,0,.6)'); g.addColorStop(0.55, 'rgba(0,0,0,.36)'); g.addColorStop(1, 'rgba(0,0,0,0)')
  c.fillStyle = g
  c.fillRect(0, 0, 128, 128)
  return (contact = new THREE.MeshBasicMaterial({
    map: new THREE.CanvasTexture(canvas), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
  }))
}

export class CarModel {
  readonly root = new THREE.Group()
  private readonly shell = new THREE.Group()
  private readonly spinners: THREE.Group[] = []
  private readonly steerers: THREE.Group[] = []
  private readonly own: THREE.Material[]
  private readonly brake: { value: number }
  private label?: THREE.Sprite
  private roll = 0
  private pitch = 0

  constructor(slot: number, name?: string) {
    const color = PAINTS[slot % PAINTS.length]
    const { material: paint, brake } = carPaint(color, 'lower')
    const { material: cabinPaint } = carPaint(color, 'cabin', brake)
    const plain = new THREE.MeshPhysicalMaterial({ color, roughness: 0.36, metalness: 0.5, clearcoat: 1, clearcoatRoughness: 0.025, envMapIntensity: 1.25 })
    const caliper = new THREE.MeshStandardMaterial({ color: CALIPERS[slot % CALIPERS.length], roughness: 0.4 })
    this.brake = brake
    this.own = [paint, cabinPaint, plain, caliper]
    const add = (g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Object3D = this.shell) => {
      const mesh = new THREE.Mesh(g, m)
      mesh.position.set(x, y, z)
      mesh.castShadow = mesh.receiveShadow = true
      parent.add(mesh)
      return mesh
    }
    add(geometry.lower, paint)
    add(geometry.cabin, cabinPaint)
    add(geometry.splitter, material.trim, 0, 0.2, 2.17)
    add(geometry.wing, material.carbon, 0, 1.2, -1.93)
    add(geometry.plate, plateMaterial(slot), 0, 0.545, -2.215)
    for (const x of [-0.42, -0.21, 0, 0.21, 0.42]) add(geometry.fin, material.trim, x, 0.3, -1.96)
    for (const x of [-0.36, 0.3]) add(geometry.wiper, material.trim, x, 0.905, 1).rotation.set(0.45, 0.1, x > 0 ? -0.02 : 0.02)
    for (const side of [1, -1]) {
      add(geometry.endplate, material.carbon, side * 0.78, 1.19, -1.94)
      add(geometry.strut, material.trim, side * 0.46, 1.06, -1.9).rotation.x = -0.18
      add(geometry.mirrorArm, material.trim, side * 0.87, 0.94, 0.6).rotation.z = side > 0 ? 0 : -0.32
      add(geometry.mirror, plain, side * 0.99, 0.985, 0.6)
      add(geometry.mirrorGlass, material.mirror, side * 0.99, 0.985, 0.57)
      for (const x of [0.4, 0.52]) {
        add(geometry.exhaust, material.chrome, side * x, 0.385, -2.185)
        add(geometry.exhaustInner, material.black, side * x, 0.385, -2.11)
      }
      for (const z of AXLES) {
        const well = add(geometry.well, material.well, side * 0.72, WHEEL_RADIUS + 0.02, z)
        if (side < 0) well.rotation.y = Math.PI
        const steerer = new THREE.Group(), spinner = new THREE.Group()
        steerer.position.set(side * 0.845, WHEEL_RADIUS, z)
        // Wheels are modelled facing left; turn them round for the other side.
        const facing = new THREE.Group()
        if (side < 0) facing.rotation.y = Math.PI
        steerer.add(facing)
        facing.add(spinner)
        this.root.add(steerer)
        add(geometry.tyre, material.tyre, 0, 0, 0, spinner)
        add(geometry.rim, material.rim, 0, 0, 0, spinner)
        add(geometry.brake, material.brake, -0.015, 0, 0, spinner)
        add(geometry.bell, material.bell, 0, 0, 0, spinner)
        add(geometry.caliper, caliper, -0.045, 0, 0, facing).rotation.x = z > 0 === side > 0 ? Math.PI : 0
        this.spinners.push(spinner)
        if (z > 0) this.steerers.push(steerer)
      }
    }
    const blob = new THREE.Mesh(geometry.shadow, contactShadow())
    blob.position.y = 0.025
    this.root.add(this.shell, blob)
    if (name) this.root.add((this.label = nameTag(name)))
  }

  /** Purely cosmetic motion: wheels, body lean and brake lights. */
  animate(dt: number, forwardSpeed: number, steer: number, slide: number, acceleration: number) {
    const ease = 1 - Math.exp(-9 * dt)
    const load = Math.min(1, Math.abs(forwardSpeed) / 30)
    this.roll += (steer * load * (0.06 + 0.04 * slide) - this.roll) * ease
    this.pitch += (THREE.MathUtils.clamp(-acceleration * 0.0014, -0.035, 0.05) - this.pitch) * ease
    this.shell.rotation.set(this.pitch, 0, this.roll)
    const turn = (forwardSpeed / WHEEL_RADIUS) * dt
    // Wheels on the right are turned round, so they spin the other way about their own axle.
    this.spinners.forEach((s, i) => { s.rotation.x = (s.rotation.x + (i < 2 ? turn : -turn)) % (Math.PI * 2) })
    // Counter-steer the front wheels in a slide.
    for (const s of this.steerers) s.rotation.y = steer * (0.42 - 0.75 * slide)
    this.brake.value += ((acceleration < -12 && forwardSpeed > 0 ? 1 : 0) - this.brake.value) * ease
  }

  /** Fade the name tag, then hide the car, as it passes by the camera. */
  clearView(cameraDistance: number) {
    this.root.visible = cameraDistance > 3.4
    if (this.label) this.label.material.opacity = THREE.MathUtils.smoothstep(cameraDistance, 7, 11)
  }

  dispose() {
    this.root.removeFromParent()
    for (const m of this.own) m.dispose()
    this.label?.material.map?.dispose()
    this.label?.material.dispose()
  }
}

const plates = new Map<number, THREE.MeshStandardMaterial>()
function plateMaterial(slot: number) {
  const known = plates.get(slot)
  if (known) return known
  const canvas = document.createElement('canvas')
  canvas.width = 256; canvas.height = 64
  const c = canvas.getContext('2d')!
  c.fillStyle = '#e8e6dd'; c.fillRect(0, 0, 256, 64)
  c.strokeStyle = c.fillStyle = '#1b1d22'
  c.lineWidth = 4; c.strokeRect(4, 4, 248, 56)
  c.font = '700 42px system-ui, sans-serif'
  c.textAlign = 'center'; c.textBaseline = 'middle'
  c.fillText(`RACE ${slot + 1}`, 128, 35)
  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = THREE.SRGBColorSpace
  const plate = new THREE.MeshStandardMaterial({ map, roughness: 0.5 })
  plates.set(slot, plate)
  return plate
}

function nameTag(name: string) {
  const canvas = document.createElement('canvas')
  canvas.width = 512; canvas.height = 96
  const c = canvas.getContext('2d')!
  c.font = '600 46px system-ui, sans-serif'
  const w = Math.min(500, c.measureText(name).width + 56)
  c.fillStyle = 'rgba(18,24,34,.72)'
  c.beginPath(); c.roundRect(256 - w / 2, 10, w, 76, 38); c.fill()
  c.fillStyle = '#fff'
  c.textAlign = 'center'; c.textBaseline = 'middle'
  c.fillText(name, 256, 50, 460)
  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = THREE.SRGBColorSpace
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthWrite: false, toneMapped: false, fog: false }))
  sprite.scale.set(4.2, 0.79, 1)
  sprite.position.y = 2.35
  return sprite
}
