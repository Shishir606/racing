import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import carUrl from './assets/car.glb?url'
import { HANDHELD } from './device.ts'

export const CAR_COLORS = ['#e8413a', '#2f7bf0', '#f6b321', '#22b07d', '#8a5cf0', '#f47a30', '#eef1f4', '#2a2f3a']
/** Real paint is deeper than the flat colours used in the menus. */
const PAINTS = ['#b5100f', '#0b3fae', '#e09a08', '#0a6b48', '#4b22a8', '#d9480c', '#dfe2e4', '#15181d']
/** Where the rear wheels touch the road. */
export const REAR_WHEEL = { x: 0.88, z: -1.21 }

// ---------- The model ----------
// Based on "FREE 1975 Porsche 911 (930) Turbo" by Lionsharp Studios (CC BY 4.0), prepared by tools/buildCar.ts.
const BODY = ['paint', 'trim', 'chrome', 'interior', 'plate', 'lamps', 'glass'] as const
type Shared = 'trim' | 'chrome' | 'interior' | 'glass' | 'rim' | 'tyre'
interface Kit {
  /** Each part twice: the detailed version, and a light one for cars further away. */
  part(name: string): { full: THREE.BufferGeometry; light: THREE.BufferGeometry; at: THREE.Vector3; scale: number }
  shared: Record<Shared, THREE.Material>
  shade: THREE.Texture
  lamps: { map: THREE.Texture; normalMap: THREE.Texture }
}

async function loadKit(): Promise<Kit> {
  const { scene } = await new GLTFLoader().loadAsync(carUrl)
  const meshes = new Map<string, THREE.Mesh>(), stock = new Map<string, THREE.MeshStandardMaterial>()
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return
    meshes.set(o.name, o)
    stock.set(o.material.name, o.material)
  })
  const { paint, trim, chrome, lamps, glass, rim, tyre } = Object.fromEntries(stock)
  // Shading needs only one channel, so keep a quarter of it in graphics memory.
  const shade = paint.aoMap!
  shade.format = THREE.RedFormat
  const standard = (from: THREE.MeshStandardMaterial | undefined, more: THREE.MeshStandardMaterialParameters) => {
    const textures = from && { map: from.map, normalMap: from.normalMap, roughnessMap: from.roughnessMap, metalnessMap: from.metalnessMap, aoMap: from.aoMap }
    for (const t of Object.values(textures ?? {})) if (t) t.anisotropy = 4
    return new THREE.MeshStandardMaterial({ ...textures, side: THREE.DoubleSide, ...more })
  }
  return {
    part(name) {
      const full = meshes.get(name)!
      return { full: full.geometry, light: meshes.get(`${name}Light`)!.geometry, at: full.position, scale: full.scale.x }
    },
    shade,
    lamps: { map: lamps.map!, normalMap: lamps.normalMap! },
    shared: {
      trim: standard(trim, { color: '#a5a5a5', metalness: 0.4, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -50 }),
      chrome: standard(chrome, { metalness: 1, roughness: 0.7 }),
      interior: new THREE.MeshStandardMaterial({ color: '#0b0c0e', roughness: 0.9, envMapIntensity: 0.4 }),
      glass: standard(glass, { color: '#8b8f92', roughness: 0.04, metalness: 0, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.FrontSide }),
      rim: standard(rim, { color: new THREE.Color(1.9, 1.9, 1.9), metalness: 0.95, roughness: 0.7 }),
      tyre: standard(tyre, { color: '#a0a0a0', roughness: 0.85, metalness: 0 }),
    },
  }
}
/** Starts downloading with the page, so it is normally ready before anyone joins a room. */
const kit = (async () => {
  for (let wait = 1000; ; wait = Math.min(wait * 2, 15000)) {
    try { return await loadKit() } catch (error) { console.warn('The car model did not load; trying again.', error) }
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
})()

/** Lamp glass whose tail lights glow, brighter while braking. */
function lampMaterial({ map, normalMap }: Kit['lamps'], brake: { value: number }) {
  const material = new THREE.MeshStandardMaterial({ map, normalMap, color: new THREE.Color(2.2, 2.2, 2.2), roughness: 0.12, transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true })
  material.customProgramCacheKey = () => 'car-lamps'
  material.onBeforeCompile = (shader) => {
    shader.uniforms.brake = brake
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vAlong;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAlong = position.z;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float brake;\nvarying float vAlong;')
      .replace('#include <emissivemap_fragment>', /* glsl */ `#include <emissivemap_fragment>
        // Only the red panes at the back light up; the wide strip between them just reflects.
        float red = step(vAlong, 0.0) * smoothstep(7.0, 12.0, diffuseColor.r / (diffuseColor.g + 0.002)) * step(vMapUv.y, 0.87);
        totalEmissiveRadiance += vec3(1.0, 0.004, 0.002) * red * (0.1 + brake * 1.5);
        // Headlights: a soft glow filling the lens.
        float lens = step(0.0, vAlong) * smoothstep(0.17, 0.05, distance(vMapUv, vec2(0.61, 0.69)));
        totalEmissiveRadiance += vec3(1.0, 0.95, 0.85) * lens * 0.9;`)
  }
  return material
}

const shadowPlane = new THREE.PlaneGeometry(2.8, 5.5).rotateX(-Math.PI / 2)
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
  /** Left front, left rear, right front, right rear. */
  private readonly spinners: THREE.Group[] = []
  private readonly steerers: THREE.Group[] = []
  private readonly own: THREE.Material[] = []
  private readonly parts: { mesh: THREE.Mesh; full: THREE.BufferGeometry; light: THREE.BufferGeometry }[] = []
  private readonly brake = { value: 0 }
  private readonly label?: THREE.Sprite
  private readonly slot: number
  private detailed: boolean
  private disposed = false
  private roll = 0
  private pitch = 0
  private wheelRadius = 0.33

  constructor(slot: number, name?: string) {
    this.slot = slot
    this.detailed = !name // our own car is always close
    const blob = new THREE.Mesh(shadowPlane, contactShadow())
    blob.position.set(0, 0.025, -0.1)
    this.root.add(this.shell, blob)
    if (name) this.root.add((this.label = nameTag(name)))
    kit.then((k) => { if (!this.disposed) this.build(k) })
  }

  private build(kit: Kit) {
    const paint = new THREE.MeshPhysicalMaterial({
      color: PAINTS[this.slot % PAINTS.length], roughness: 0.34, metalness: 0.55, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.2,
      aoMap: kit.shade, side: THREE.DoubleSide,
    })
    const lamps = lampMaterial(kit.lamps, this.brake)
    this.own.push(paint, lamps)
    const materials = { ...kit.shared, paint, lamps, plate: plateMaterial(this.slot) }
    const add = (name: string, material: THREE.Material, parent: THREE.Object3D) => {
      const { full, light, scale } = kit.part(name)
      const mesh = new THREE.Mesh(this.detailed ? full : light, material)
      mesh.scale.setScalar(scale)
      mesh.receiveShadow = true
      mesh.castShadow = !material.transparent
      parent.add(mesh)
      this.parts.push({ mesh, full, light })
    }
    for (const name of BODY) add(name, materials[name], this.shell)
    for (const side of [1, -1]) for (const axle of ['Front', 'Rear']) {
      const { at } = kit.part(`tyre${axle}`)
      const steerer = new THREE.Group(), facing = new THREE.Group(), spinner = new THREE.Group()
      steerer.position.set(side * at.x, at.y, at.z)
      // The model has the left wheels; turn them round for the other side.
      if (side < 0) facing.rotation.y = Math.PI
      this.root.add(steerer.add(facing.add(spinner)))
      add(`tyre${axle}`, materials.tyre, spinner)
      add(`rim${axle}`, materials.rim, spinner)
      this.spinners.push(spinner)
      if (axle === 'Front') this.steerers.push(steerer)
      this.wheelRadius = at.y
    }
  }
  /** Purely cosmetic motion: wheels, body lean and brake lights. */
  animate(dt: number, forwardSpeed: number, steer: number, slide: number, acceleration: number) {
    const ease = 1 - Math.exp(-9 * dt)
    const load = Math.min(1, Math.abs(forwardSpeed) / 30)
    this.roll += (steer * load * (0.06 + 0.04 * slide) - this.roll) * ease
    this.pitch += (THREE.MathUtils.clamp(-acceleration * 0.0014, -0.035, 0.05) - this.pitch) * ease
    this.shell.rotation.set(this.pitch, 0, this.roll)
    const turn = (forwardSpeed / this.wheelRadius) * dt
    // Wheels on the right are turned round, so they spin the other way about their own axle.
    this.spinners.forEach((s, i) => { s.rotation.x = (s.rotation.x + (i < 2 ? turn : -turn)) % (Math.PI * 2) })
    // Counter-steer the front wheels in a slide.
    for (const s of this.steerers) s.rotation.y = steer * (0.42 - 0.75 * slide)
    this.brake.value += ((acceleration < -12 && forwardSpeed > 0 ? 1 : 0) - this.brake.value) * ease
  }

  /** Fade the name tag, then hide the car, as it passes by the camera. Far away, a light version will do. */
  clearView(cameraDistance: number) {
    this.root.visible = cameraDistance > 3.4
    if (this.label) this.label.material.opacity = THREE.MathUtils.smoothstep(cameraDistance, 7, 11)
    const near = HANDHELD ? 8 : 18
    const detailed = cameraDistance < (this.detailed ? near + 2 : near)
    if (detailed === this.detailed) return
    this.detailed = detailed
    for (const { mesh, full, light } of this.parts) mesh.geometry = detailed ? full : light
  }

  dispose() {
    this.disposed = true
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
