import * as THREE from 'three'

const PUFFS = 260
const MARKS = 1600

/** Soft tyre smoke and fading skid marks, drawn from fixed pools so nothing allocates mid-race. */
export class Effects {
  private readonly puffPos = new Float32Array(PUFFS * 3)
  private readonly puffVel = new Float32Array(PUFFS * 3)
  /** x: age from 0 to 1, y: size */
  private readonly puffLife = new Float32Array(PUFFS * 2).fill(1)
  private readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>
  private nextPuff = 0
  private readonly markPos = new Float32Array(MARKS * 12)
  private readonly marks: THREE.Mesh<THREE.BufferGeometry>
  private nextMark = 0
  private readonly trails = new Map<string, { x: number; y: number; z: number }>()

  constructor(scene: THREE.Scene) {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(this.puffPos, 3).setUsage(THREE.DynamicDrawUsage))
    g.setAttribute('life', new THREE.BufferAttribute(this.puffLife, 2).setUsage(THREE.DynamicDrawUsage))
    this.points = new THREE.Points(g, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { scale: { value: 800 } },
      vertexShader: /* glsl */ `
        uniform float scale;
        attribute vec2 life;
        varying float vAge;
        void main() {
          vAge = life.x;
          vec4 p = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * p;
          gl_PointSize = life.x >= 1.0 ? 0.0 : life.y * (0.5 + 1.9 * sqrt(life.x)) * scale / max(1.0, -p.z);
        }`,
      fragmentShader: /* glsl */ `
        varying float vAge;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.0, d) * (1.0 - vAge) * (1.0 - vAge) * 0.34;
          gl_FragColor = vec4(vec3(0.93, 0.95, 0.97), a);
          #include <colorspace_fragment>
        }`,
    }))
    this.points.frustumCulled = false
    this.points.renderOrder = 2

    const mg = new THREE.BufferGeometry()
    mg.setAttribute('position', new THREE.BufferAttribute(this.markPos, 3).setUsage(THREE.DynamicDrawUsage))
    const index = new Uint32Array(MARKS * 6)
    for (let i = 0; i < MARKS; i++) index.set([0, 1, 2, 2, 1, 3].map((k) => k + i * 4), i * 6)
    mg.setIndex(new THREE.BufferAttribute(index, 1))
    this.marks = new THREE.Mesh(mg, new THREE.MeshBasicMaterial({
      color: '#15161a', transparent: true, opacity: 0.4, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    }))
    this.marks.frustumCulled = false
    this.marks.renderOrder = 1
    scene.add(this.marks, this.points)
  }

  /** Call every frame for each rear wheel; `active` says whether that tyre is sliding. */
  wheel(key: string, at: THREE.Vector3, active: boolean) {
    const last = this.trails.get(key)
    if (!active) { if (last) this.trails.delete(key); return }
    if (!last) { this.trails.set(key, { x: at.x, y: at.y, z: at.z }); return }
    const dx = at.x - last.x, dz = at.z - last.z, d = Math.hypot(dx, dz)
    if (d < 0.35) return
    if (d < 14) { // anything longer is a reset, not a slide
      const nx = (-dz / d) * 0.13, nz = (dx / d) * 0.13
      this.markPos.set([
        last.x + nx, last.y, last.z + nz, last.x - nx, last.y, last.z - nz,
        at.x + nx, at.y, at.z + nz, at.x - nx, at.y, at.z - nz,
      ], this.nextMark * 12)
      this.nextMark = (this.nextMark + 1) % MARKS
      this.marks.geometry.attributes.position.needsUpdate = true
      this.puff(at)
    }
    last.x = at.x; last.y = at.y; last.z = at.z
  }

  private puff(at: THREE.Vector3) {
    const i = this.nextPuff
    this.nextPuff = (i + 1) % PUFFS
    const j = () => Math.random() - 0.5
    this.puffPos.set([at.x + j() * 0.3, at.y + 0.2, at.z + j() * 0.3], i * 3)
    this.puffVel.set([j() * 1.4, 0.7 + Math.random() * 0.7, j() * 1.4], i * 3)
    this.puffLife.set([0, 0.8 + Math.random() * 0.6], i * 2)
  }

  forget(prefix: string) {
    for (const key of this.trails.keys()) if (key.startsWith(prefix)) this.trails.delete(key)
  }

  /** Wipe all smoke and skid marks, for a change of map. */
  clear() {
    this.trails.clear()
    this.puffLife.fill(1)
    this.markPos.fill(0)
    this.marks.geometry.attributes.position.needsUpdate = true
  }

  update(dt: number, pixelHeight: number, fov: number) {
    for (let i = 0; i < PUFFS; i++) {
      if (this.puffLife[i * 2] >= 1) continue
      this.puffLife[i * 2] = Math.min(1, this.puffLife[i * 2] + dt / 1.1)
      for (let k = 0; k < 3; k++) this.puffPos[i * 3 + k] += this.puffVel[i * 3 + k] * dt
    }
    this.points.material.uniforms.scale.value = pixelHeight / (2 * Math.tan((fov * Math.PI) / 360))
    this.points.geometry.attributes.position.needsUpdate = true
    this.points.geometry.attributes.life.needsUpdate = true
  }
}
