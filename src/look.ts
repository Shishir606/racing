import { el } from './hud.ts'

/** Where the camera sits when nobody has moved it: metres from the car, and radians above it. */
export const REST = { distance: 6.8, lift: 0.238 }
const NEAREST = 3.9, FARTHEST = 10, LOWEST = -0.1, HIGHEST = 1.4

/** Look around the car: drag to circle it, scroll or pinch to move closer. */
export class LookControls {
  /** Radians round from behind the car. */
  orbit = 0
  lift = REST.lift
  distance = REST.distance
  private allowed = false
  private readonly surface = el('view')
  private readonly pointers = new Map<number, { x: number; y: number }>()

  constructor() {
    const { surface, pointers } = this
    surface.addEventListener('pointerdown', (e) => {
      if (!this.allowed || e.button !== 0) return
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      surface.setPointerCapture(e.pointerId)
      this.paint()
    })
    surface.addEventListener('pointermove', (e) => {
      const point = pointers.get(e.pointerId)
      if (!point) return
      const spread = this.spread()
      // Two fingers share the turning, so a pinch doesn't also spin the view.
      const turn = Math.PI * 1.6 / Math.min(surface.clientWidth, surface.clientHeight) / pointers.size
      this.orbit -= (e.clientX - point.x) * turn
      this.lift = clamp(this.lift + (e.clientY - point.y) * turn, LOWEST, HIGHEST)
      point.x = e.clientX
      point.y = e.clientY
      if (spread) this.zoom(spread / Math.max(1, this.spread()))
    })
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      surface.addEventListener(type, (e) => { if (pointers.delete(e.pointerId)) this.paint() })
    }
    surface.addEventListener('wheel', (e) => {
      if (!this.allowed) return
      e.preventDefault() // a trackpad pinch would otherwise zoom the whole page
      const pixels = e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1)
      this.zoom(Math.exp(clamp(pixels, -120, 120) * (e.ctrlKey ? 0.01 : 0.0015)))
    }, { passive: false })
  }

  get moved() { return this.orbit !== 0 || this.lift !== REST.lift || this.distance !== REST.distance }

  /** While not allowed, the camera stays where the race needs it. */
  allow(on: boolean) {
    if (on === this.allowed) return
    this.allowed = on
    if (!on) this.reset()
    this.paint()
  }

  reset() {
    this.pointers.clear()
    this.orbit = 0
    this.lift = REST.lift
    this.distance = REST.distance
    this.paint()
  }

  private zoom(by: number) { this.distance = clamp(this.distance * by, NEAREST, FARTHEST) }

  /** How far apart two fingers are, or 0 with fewer. */
  private spread() {
    const [a, b] = this.pointers.values()
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
  }

  private paint() {
    this.surface.style.cursor = !this.allowed ? '' : this.pointers.size ? 'grabbing' : 'grab'
  }
}

const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v))
