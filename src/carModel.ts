import * as THREE from 'three'
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js'

export const CAR_COLORS = ['#e8413a', '#2f7bf0', '#f6b321', '#22b07d', '#8a5cf0', '#f47a30', '#eef1f4', '#2a2f3a']
const WHEEL_RADIUS = 0.37
const AXLES = [1.36, -1.32]

/** Cross-section along the car: [z, half width, bottom, top] */
type Section = [number, number, number, number]

/** Sweep a rounded-rectangle outline along smoothly interpolated sections. */
function loft(sections: Section[], power: number, rings = 64, around = 48) {
  const spline = [1, 2, 3].map((k) => new THREE.CatmullRomCurve3(
    sections.map((s) => new THREE.Vector3(s[0], s[k], 0)), false, 'centripetal'))
  const position: number[] = [], index: number[] = []
  const p = new THREE.Vector3()
  for (let r = 0; r <= rings; r++) {
    const [w, lo, hi] = spline.map((c) => c.getPoint(r / rings, p).y)
    const z = p.x
    const f = r / rings
    // Pinch both ends closed with a rounded lip.
    const cap = Math.sqrt(1 - Math.max(0, 1 - Math.min(f, 1 - f) / 0.045) ** 2)
    const mid = (lo + hi) / 2, half = ((hi - lo) / 2) * cap
    for (let a = 0; a < around; a++) {
      const t = (a / around) * Math.PI * 2, c = Math.cos(t), s = Math.sin(t)
      const round = (v: number) => Math.sign(v) * Math.abs(v) ** (2 / power)
      position.push(round(c) * w * (0.25 + 0.75 * cap) * (cap ? 1 : 0), mid + round(s) * half, z)
      if (r < rings) {
        const i = r * around + a, j = r * around + ((a + 1) % around)
        index.push(i, j, i + around, j, j + around, i + around)
      }
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
  g.setIndex(index)
  g.computeVertexNormals()
  return g
}

/** Solid wheel arch, long and low so it flows into the body. Extends outward along +x from the origin. */
function arch() {
  const shape = new THREE.Shape()
  shape.absellipse(0, 0, 0.74, 0.5, 0, Math.PI, false)
  shape.lineTo(-0.42, 0)
  shape.absarc(0, 0, 0.42, Math.PI, 0, true)
  shape.closePath()
  const solid = new THREE.ExtrudeGeometry(shape, { depth: 0.44, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.05, bevelSegments: 5, bevelOffset: -0.02, curveSegments: 36 })
    .rotateY(Math.PI / 2)
  return toCreasedNormals(solid, 0.7)
}

const geometry = {
  body: loft([
    [-2.16, 0.86, 0.36, 0.93], [-1.95, 0.84, 0.3, 0.96], [-1.7, 0.75, 0.26, 0.97], [-0.95, 0.75, 0.22, 0.93], [-0.62, 0.9, 0.2, 0.89],
    [0, 0.92, 0.2, 0.84], [0.66, 0.9, 0.2, 0.82], [1, 0.75, 0.21, 0.79], [1.7, 0.75, 0.24, 0.69], [2.2, 0.76, 0.28, 0.5],
  ], 4.2),
  glass: loft([
    [-1.75, 0.62, 0.7, 0.92], [-1.1, 0.72, 0.7, 1.18], [-0.45, 0.75, 0.7, 1.33], [0.1, 0.74, 0.7, 1.3], [0.7, 0.72, 0.68, 1.03], [1.2, 0.66, 0.6, 0.8],
  ], 3),
  roof: loft([[-1.2, 0.5, 1.1, 1.16], [-0.8, 0.58, 1.16, 1.29], [-0.4, 0.6, 1.22, 1.36], [0, 0.58, 1.2, 1.345], [0.3, 0.5, 1.15, 1.24]], 3, 32),
  fender: arch(),
  well: new THREE.CylinderGeometry(0.425, 0.425, 0.5, 40).rotateZ(Math.PI / 2),
  tyre: new THREE.LatheGeometry([
    [0.23, -0.13], [0.32, -0.14], [0.36, -0.11], [WHEEL_RADIUS, -0.06], [WHEEL_RADIUS, 0.06], [0.36, 0.11], [0.32, 0.14], [0.23, 0.13],
  ].map(([x, y]) => new THREE.Vector2(x, y)), 44).rotateZ(-Math.PI / 2),
  disc: new THREE.CylinderGeometry(0.235, 0.235, 0.16, 36).rotateZ(Math.PI / 2),
  spoke: new THREE.BoxGeometry(0.035, 0.23, 0.05).translate(0, 0.115, 0),
  lip: new THREE.TorusGeometry(0.235, 0.018, 10, 44).rotateY(Math.PI / 2),
  hub: new THREE.CylinderGeometry(0.06, 0.06, 0.06, 20).rotateZ(Math.PI / 2),
  splitter: new THREE.BoxGeometry(1.5, 0.05, 0.4),
  skirt: new THREE.BoxGeometry(0.1, 0.09, 1.9),
  wing: loft([[-0.2, 0.86, -0.02, 0.02], [0, 0.88, -0.035, 0.035], [0.2, 0.86, -0.02, 0.02]], 5, 24),
  strut: new THREE.BoxGeometry(0.05, 0.24, 0.16),
  panel: loft([[-0.05, 0.78, -0.13, 0.13], [0, 0.78, -0.13, 0.13], [0.05, 0.78, -0.13, 0.13]], 6, 16),
  headlight: new THREE.CapsuleGeometry(0.04, 0.34, 6, 14).rotateZ(Math.PI / 2),
  taillight: new THREE.CapsuleGeometry(0.04, 1.2, 6, 14).rotateZ(Math.PI / 2),
  mirror: new THREE.SphereGeometry(0.12, 20, 14).scale(1.15, 0.72, 0.8),
  mirrorArm: new THREE.BoxGeometry(0.2, 0.03, 0.05),
  exhaust: new THREE.CylinderGeometry(0.058, 0.058, 0.22, 20, 1, true).rotateX(Math.PI / 2),
  exhaustInner: new THREE.CircleGeometry(0.055, 20).rotateY(Math.PI),
  plate: new THREE.PlaneGeometry(0.5, 0.13).rotateY(Math.PI),
  fin: new THREE.BoxGeometry(0.025, 0.1, 0.4),
  intake: new THREE.CapsuleGeometry(0.075, 0.5, 6, 14).rotateZ(Math.PI / 2),
  brake: new THREE.CylinderGeometry(0.17, 0.17, 0.03, 32).rotateZ(Math.PI / 2),
  shadow: new THREE.PlaneGeometry(2.9, 5.4).rotateX(-Math.PI / 2),
}

const material = {
  glass: new THREE.MeshPhysicalMaterial({ color: '#0a0d11', roughness: 0.04, metalness: 0.2, clearcoat: 1, clearcoatRoughness: 0.01, envMapIntensity: 1.6 }),
  trim: new THREE.MeshStandardMaterial({ color: '#17191e', roughness: 0.6 }),
  tyre: new THREE.MeshStandardMaterial({ color: '#1b1c20', roughness: 0.85 }),
  disc: new THREE.MeshStandardMaterial({ color: '#30343b', roughness: 0.5, metalness: 0.6 }),
  rim: new THREE.MeshStandardMaterial({ color: '#b9bdc2', roughness: 0.22, metalness: 1 }),
  chrome: new THREE.MeshStandardMaterial({ color: '#c9ccd0', roughness: 0.16, metalness: 1, side: THREE.DoubleSide }),
  black: new THREE.MeshBasicMaterial({ color: '#020203' }),
  brake: new THREE.MeshStandardMaterial({ color: '#6d6f72', roughness: 0.3, metalness: 1 }),
  headlight: new THREE.MeshStandardMaterial({ color: '#fff', emissive: '#f2f8ff', emissiveIntensity: 3 }),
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
  private readonly paint: THREE.MeshPhysicalMaterial
  private readonly tail = new THREE.MeshStandardMaterial({ color: '#5a0808', emissive: '#ff0a06', emissiveIntensity: 1.2 })
  private label?: THREE.Sprite
  private roll = 0
  private pitch = 0

  constructor(slot: number, name?: string) {
    this.paint = new THREE.MeshPhysicalMaterial({
      color: CAR_COLORS[slot % CAR_COLORS.length], roughness: 0.38, metalness: 0.55, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.25,
    })
    const add = (g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Object3D = this.shell) => {
      const mesh = new THREE.Mesh(g, m)
      mesh.position.set(x, y, z)
      mesh.castShadow = mesh.receiveShadow = true
      parent.add(mesh)
      return mesh
    }
    add(geometry.body, this.paint)
    add(geometry.glass, material.glass)
    add(geometry.roof, this.paint)
    add(geometry.splitter, material.trim, 0, 0.24, 2)
    add(geometry.splitter, material.trim, 0, 0.3, -1.98)
    add(geometry.panel, material.trim, 0, 0.71, -2.125)
    add(geometry.wing, this.paint, 0, 1.2, -1.95)
    add(geometry.taillight, this.tail, 0, 0.75, -2.17)
    add(geometry.plate, plateMaterial(slot), 0, 0.5, -2.19)
    for (const x of [-0.5, -0.25, 0, 0.25, 0.5]) add(geometry.fin, material.trim, x, 0.3, -2)
    add(geometry.intake, material.black, 0, 0.36, 2.13)
    for (const side of [1, -1]) {
      add(geometry.mirrorArm, material.trim, side * 0.82, 0.93, 0.52)
      add(geometry.mirror, this.paint, side * 0.96, 0.97, 0.5)
      add(geometry.exhaust, material.chrome, side * 0.52, 0.41, -2.11)
      add(geometry.exhaustInner, material.black, side * 0.52, 0.41, -2.205)
      add(geometry.skirt, material.trim, side * 0.9, 0.22, 0)
      add(geometry.strut, material.trim, side * 0.55, 1.06, -1.93)
      const lamp = add(geometry.headlight, material.headlight, side * 0.42, 0.555, 2.08)
      lamp.rotation.y = side * 0.16
      for (const z of AXLES) {
        add(geometry.fender, this.paint, side > 0 ? 0.47 : -0.91, WHEEL_RADIUS + 0.03, z)
        add(geometry.well, material.trim, side * 0.52, WHEEL_RADIUS + 0.03, z)
        const steerer = new THREE.Group(), spinner = new THREE.Group()
        steerer.position.set(side * 0.85, WHEEL_RADIUS, z)
        steerer.add(spinner)
        this.root.add(steerer)
        add(geometry.tyre, material.tyre, 0, 0, 0, spinner)
        add(geometry.disc, material.disc, 0, 0, 0, spinner)
        add(geometry.brake, material.brake, side * 0.075, 0, 0, spinner)
        add(geometry.hub, material.rim, side * 0.1, 0, 0, spinner)
        add(geometry.lip, material.rim, side * 0.12, 0, 0, spinner)
        for (let k = 0; k < 10; k++) add(geometry.spoke, material.rim, side * 0.09, 0, 0, spinner).rotation.x = (k / 10) * Math.PI * 2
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
    for (const s of this.spinners) s.rotation.x = (s.rotation.x + (forwardSpeed / WHEEL_RADIUS) * dt) % (Math.PI * 2)
    // Counter-steer the front wheels in a slide.
    for (const s of this.steerers) s.rotation.y = steer * (0.42 - 0.75 * slide)
    this.tail.emissiveIntensity += ((acceleration < -12 && forwardSpeed > 0 ? 8 : 1.2) - this.tail.emissiveIntensity) * ease
  }

  /** Fade the name tag, then hide the car, as it passes by the camera. */
  clearView(cameraDistance: number) {
    this.root.visible = cameraDistance > 3.4
    if (this.label) this.label.material.opacity = THREE.MathUtils.smoothstep(cameraDistance, 7, 11)
  }

  dispose() {
    this.root.removeFromParent()
    this.paint.dispose()
    this.tail.dispose()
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
