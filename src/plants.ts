import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { seeded } from './random.ts'

/** Collects flat cards into one geometry. Each card is lit with the normal it is given. */
class Cards {
  private readonly position: number[] = []
  private readonly normal: number[] = []
  private readonly color: number[] = []
  private readonly uv: number[] = []
  private readonly index: number[] = []

  /** `base` is the middle of the card's bottom edge. */
  add(base: THREE.Vector3, across: THREE.Vector3, up: THREE.Vector3, normal: THREE.Vector3, shade: THREE.Color, topShade = shade) {
    const i = this.position.length / 3
    for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const k = u - 0.5
      this.position.push(base.x + across.x * k + up.x * v, base.y + across.y * k + up.y * v, base.z + across.z * k + up.z * v)
      this.normal.push(normal.x, normal.y, normal.z)
      this.color.push(...(v ? topShade : shade).toArray())
      this.uv.push(u, v)
    }
    this.index.push(i, i + 1, i + 2, i + 2, i + 1, i + 3)
  }

  build() {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    g.setIndex(this.index)
    return g
  }
}

/** Drop the drawing once the graphics card has its own copy. Every map draws its textures afresh. */
export function freeOnceLoaded(t: THREE.CanvasTexture<HTMLCanvasElement>) {
  t.onUpdate = () => { t.image.width = t.image.height = 0 }
}

function picture(w: number, h: number, draw: (c: CanvasRenderingContext2D, rand: () => number) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  draw(canvas.getContext('2d')!, seeded(w + h))
  const t = new THREE.CanvasTexture(canvas)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  freeOnceLoaded(t)
  return t
}
const grey = (v: number) => `rgb(${Math.round(v * 255)},${Math.round(v * 255)},${Math.round(v * 235)})`

/** A spray of leaves; pale so each tree can tint it. */
export const leafTexture = () => picture(512, 512, (c, rand) => {
  for (let i = 0; i < 330; i++) {
    const a = rand() * 6.28, r = Math.sqrt(rand()) * 215
    c.save()
    c.translate(256 + Math.cos(a) * r, 256 + Math.sin(a) * r)
    c.rotate(rand() * 6.28)
    const l = 20 + rand() * 18, w = l * 0.42
    c.fillStyle = grey(0.42 + rand() * 0.55)
    c.beginPath()
    c.moveTo(-l, 0)
    c.quadraticCurveTo(0, -w * 1.5, l, 0)
    c.quadraticCurveTo(0, w * 1.5, -l, 0)
    c.fill()
    c.strokeStyle = 'rgba(0,0,0,.16)'
    c.lineWidth = 1.5
    c.beginPath(); c.moveTo(-l, 0); c.lineTo(l, 0); c.stroke()
    c.restore()
  }
})

/** A fir branch pointing up the picture, thick with needles. */
export const firTexture = () => picture(256, 512, (c, rand) => {
  c.lineCap = 'round'
  const needles = (x: number, y: number, angle: number, length: number) => {
    for (let t = 0; t < length; t += 3.2) {
      const px = x + Math.sin(angle) * t, py = y - Math.cos(angle) * t
      for (const side of [1, -1]) {
        const a = angle + side * (0.6 + rand() * 0.5), l = 15 + rand() * 10
        c.strokeStyle = grey(0.38 + rand() * 0.6)
        c.lineWidth = 3.4
        c.beginPath(); c.moveTo(px, py); c.lineTo(px + Math.sin(a) * l, py - Math.cos(a) * l); c.stroke()
      }
    }
  }
  for (let y = 490; y > 60; y -= 27) for (const side of [1, -1]) {
    needles(128, y, side * (0.95 + rand() * 0.2), 98 * Math.min(1, (y - 20) / 270) * (0.8 + rand() * 0.25))
  }
  needles(128, 508, 0, 480)
})

export const grassTexture = () => picture(256, 128, (c, rand) => {
  for (let i = 0; i < 80; i++) {
    const x = 12 + rand() * 232, h = 45 + rand() * 76, lean = (rand() - 0.5) * 46, w = 2.4 + rand() * 2.6
    const shade = c.createLinearGradient(0, 128, 0, 128 - h), tone = 0.62 + rand() * 0.38
    shade.addColorStop(0, grey(tone * 0.5)); shade.addColorStop(1, grey(tone))
    c.fillStyle = shade
    c.beginPath()
    c.moveTo(x - w, 128)
    c.quadraticCurveTo(x - w * 0.5, 128 - h * 0.6, x + lean, 128 - h)
    c.quadraticCurveTo(x + w * 1.2, 128 - h * 0.5, x + w, 128)
    c.fill()
  }
})

const UP = new THREE.Vector3(0, 1, 0)
const limb = (from: THREE.Vector3, to: THREE.Vector3, r0: number, r1: number) => {
  const d = to.clone().sub(from)
  return new THREE.CylinderGeometry(r1, r0, d.length(), 8, 1, true).translate(0, d.length() / 2, 0)
    .applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, d.normalize())).translate(from.x, from.y, from.z)
}

export interface Plant { wood: THREE.BufferGeometry; leaves: THREE.BufferGeometry; core?: THREE.BufferGeometry }

/** A broad tree: forked trunk and several clumps of foliage. */
export function broadleaf(seed: number): Plant {
  const rand = seeded(seed), cards = new Cards()
  const fork = new THREE.Vector3((rand() - 0.5) * 0.3, 2.1, (rand() - 0.5) * 0.3)
  const wood = [limb(new THREE.Vector3(), fork, 0.34, 0.23)], cores: THREE.BufferGeometry[] = []
  const middle = new THREE.Vector3(0, 4.3, 0)
  const clumps = 7
  for (let i = 0; i < clumps; i++) {
    const a = (i / (clumps - 1)) * 6.28 + rand() * 0.6, top = i === clumps - 1
    const reach = top ? 0.2 : 1.35 + rand() * 0.6
    const at = new THREE.Vector3(Math.cos(a) * reach, top ? 5.6 : 3.5 + rand() * 1.4, Math.sin(a) * reach)
    const size = 1.15 + rand() * 0.45
    wood.push(limb(fork, at, 0.14, 0.05))
    cores.push(new THREE.IcosahedronGeometry(size * 0.72, 1).translate(at.x, at.y, at.z))
    for (let k = 0; k < 30; k++) {
      const y = 1 - (2 * (k + 0.5)) / 30, t = k * 2.4 + rand(), r = Math.sqrt(1 - y * y)
      const out = new THREE.Vector3(Math.cos(t) * r, y, Math.sin(t) * r)
      const spot = at.clone().addScaledVector(out, size * (0.72 + rand() * 0.3))
      const normal = spot.clone().sub(middle).normalize().addScaledVector(out, 0.7).addScaledVector(UP, 0.35).normalize()
      // Tilt each card roughly along the surface, with plenty of disorder.
      const facing = out.clone().add(new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).multiplyScalar(1.5)).normalize()
      const across = new THREE.Vector3().crossVectors(facing, Math.abs(facing.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : UP).normalize()
      const up = new THREE.Vector3().crossVectors(across, facing).negate()
      const width = 1.25 + rand() * 0.5
      // Leaves underneath and deep inside get less light.
      const light = THREE.MathUtils.clamp(0.5 + 0.24 * (spot.y - 3) + 0.14 * out.y, 0.45, 1.5)
      cards.add(spot.addScaledVector(up, -width / 2), across.multiplyScalar(width), up.multiplyScalar(width), normal, new THREE.Color().setScalar(light))
    }
  }
  return { wood: mergeGeometries(wood), leaves: cards.build(), core: mergeGeometries(cores) }
}

/** A tall conifer of drooping branches, optionally laden with snow. */
export function conifer(seed: number, snowy: boolean): Plant {
  const rand = seeded(seed), cards = new Cards(), height = 9.2, rings = 19
  const green = new THREE.Color(snowy ? '#7fa08c' : '#a9c98c'), snow = new THREE.Color(1.75, 1.8, 1.9)
  for (let i = 0; i < rings; i++) {
    const t = i / (rings - 1), y = 1 + t * (height - 1.7), length = 2.5 * (1 - t) ** 0.85 + 0.42
    const count = Math.round(9 - t * 4)
    for (let k = 0; k < count; k++) {
      const a = (k / count) * 6.28 + i * 1.1 + (rand() - 0.5) * 0.4, l = length * (0.82 + rand() * 0.32)
      const drop = 0.42 - t * 0.75 + (rand() - 0.5) * 0.15
      const out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), along = out.clone().setY(-drop).normalize().multiplyScalar(l)
      const across = new THREE.Vector3(-out.z, (rand() - 0.5) * 0.5, out.x).normalize().multiplyScalar(l * 0.78 + 0.3)
      const normal = out.clone().multiplyScalar(0.8).add(UP).normalize()
      const base = new THREE.Vector3(0, y, 0)
      cards.add(base, across, along, normal, green.clone().multiplyScalar(0.55), green)
      if (snowy) cards.add(base.clone().addScaledVector(along, 0.22).setY(base.y + along.y * 0.22 + 0.07), across.clone().multiplyScalar(0.82), along.clone().multiplyScalar(0.72), normal, snow)
    }
  }
  const tip = new THREE.Vector3(0, height - 1.1, 0)
  for (const a of [0, 1.57]) cards.add(tip, new THREE.Vector3(Math.cos(a) * 0.5, 0, Math.sin(a) * 0.5), new THREE.Vector3(0, 1.3, 0), UP, snowy ? snow : green)
  return {
    wood: limb(new THREE.Vector3(), new THREE.Vector3(0, height - 0.6, 0), 0.24, 0.03),
    leaves: cards.build(),
    core: new THREE.ConeGeometry(0.62, height - 2, 9, 1, true).translate(0, 1.5 + (height - 2) / 2, 0),
  }
}

/** Three crossed cards of grass, lit like the ground they stand on. */
export function tuft() {
  const cards = new Cards(), low = new THREE.Color().setScalar(0.62), high = new THREE.Color().setScalar(1.12)
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI
    cards.add(new THREE.Vector3(0, -0.04, 0), new THREE.Vector3(Math.cos(a) * 1.15, 0, Math.sin(a) * 1.15), new THREE.Vector3(0, 0.5, 0), UP, low, high)
  }
  return cards.build()
}

/** A saguaro with ribs running up its trunk and arms. */
export function cactus() {
  const ribbed = (r: number, h: number) => {
    const g = new THREE.CapsuleGeometry(r, h, 6, 44, 6), p = g.attributes.position
    for (let i = 0; i < p.count; i++) {
      const k = 0.94 + 0.1 * Math.abs(Math.cos(Math.atan2(p.getZ(i), p.getX(i)) * 5.5))
      p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k)
    }
    g.computeVertexNormals()
    return g
  }
  const arm = (side: number, y: number, h: number) => [
    ribbed(0.22, 0.75).rotateZ(Math.PI / 2).translate(side * 0.68, y, 0),
    ribbed(0.23, h).translate(side * 1.12, y + h / 2 + 0.02, 0),
  ]
  return mergeGeometries([ribbed(0.4, 4.8).translate(0, 2.5, 0), ...arm(1, 2.2, 1.7), ...arm(-1, 2.9, 1.1)])
}

/** A weathered boulder. */
export function boulder(seed: number) {
  const rand = seeded(seed), g = new THREE.IcosahedronGeometry(1, 5), p = g.attributes.position, v = new THREE.Vector3()
  // Slice flat faces off a sphere, as if it had split along cracks.
  const cuts = Array.from({ length: 13 }, () => ({ n: new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize(), d: 0.66 + rand() * 0.22 }))
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i)
    for (const { n, d } of cuts) { const over = v.dot(n) - d; if (over > 0) v.addScaledVector(n, -over * 0.93) }
    p.setXYZ(i, v.x * 1.35, v.y * 0.95, v.z * 1.1)
  }
  g.computeVertexNormals()
  return g
}
