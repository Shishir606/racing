import { HANDHELD } from './device.ts'
import { el } from './hud.ts'
import type { Controls } from './physics.ts'

type Pedal = 'gas' | 'brake' | 'drift'

/** On-screen steering and pedals. Shown for fingers, hidden again as soon as a keyboard is used. */
export class TouchControls {
  private readonly wheel = el('steer')
  private readonly knob = el('steer-knob')
  private readonly pedals = [...document.querySelectorAll<HTMLElement>('#touch [data-pedal]')]
  /** What each finger is on: the steering pad, a pedal, or nothing after sliding off the pedals. */
  private readonly fingers = new Map<number, 'steer' | Pedal | undefined>()
  private steer = 0

  constructor() {
    this.show(HANDHELD)
    addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') this.show(true) }, true)

    const area = el('touch')
    area.addEventListener('pointerdown', (e) => {
      const onWheel = !!(e.target as Element).closest('#steer')
      // One thumb steers; a second finger landing on the pad must not fight it.
      if (onWheel && this.holding('steer')) return
      this.fingers.set(e.pointerId, onWheel ? 'steer' : this.pedalAt(e))
      this.move(e)
    })
    area.addEventListener('pointermove', (e) => this.move(e))
    for (const type of ['pointerup', 'pointercancel'] as const) {
      addEventListener(type, (e) => { if (this.fingers.delete(e.pointerId)) this.paint() })
    }
    // Stop long presses, text selection and the swipe back to the previous page from interrupting a race.
    area.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false })
    area.addEventListener('contextmenu', (e) => e.preventDefault())
  }

  show(on: boolean) {
    document.documentElement.classList.toggle('touch', on)
    if (!on) this.release()
  }

  release() {
    this.fingers.clear()
    this.paint()
  }

  read(): Controls {
    const brake = this.holding('brake'), drift = this.holding('drift')
    // Drift keeps the power on, so the same thumb can roll up from the accelerator.
    return { throttle: (this.holding('gas') || drift) && !brake ? 1 : 0, brake: brake ? 1 : 0, steer: this.steer, drift }
  }

  private holding(what: 'steer' | Pedal) { return [...this.fingers.values()].includes(what) }

  private move(e: PointerEvent) {
    if (!this.fingers.has(e.pointerId)) return
    if (this.fingers.get(e.pointerId) === 'steer') {
      const box = this.wheel.getBoundingClientRect()
      const x = Math.max(-1, Math.min(1, (e.clientX - box.left - box.width / 2) / (box.width * 0.36)))
      // Ignore a resting thumb near the middle, and be gentler with small corrections.
      const push = Math.max(0, Math.abs(x) - 0.08) / 0.92
      this.steer = -Math.sign(x) * push ** 1.3
    } else this.fingers.set(e.pointerId, this.pedalAt(e))
    this.paint()
  }

  /** The nearest pedal within easy reach, so thumbs can be imprecise and slide between them. */
  private pedalAt({ clientX, clientY }: PointerEvent) {
    let best: Pedal | undefined, nearest = 26
    for (const pedal of this.pedals) {
      const b = pedal.getBoundingClientRect()
      const gap = Math.hypot(clientX - b.left - b.width / 2, clientY - b.top - b.height / 2) - b.width / 2
      if (gap < nearest) { nearest = gap; best = pedal.dataset.pedal as Pedal }
    }
    return best
  }

  private paint() {
    if (!this.holding('steer')) this.steer = 0
    this.knob.style.translate = `${-Math.sign(this.steer) * Math.abs(this.steer) ** (1 / 1.3) * 100}% 0`
    this.wheel.classList.toggle('held', this.holding('steer'))
    for (const pedal of this.pedals) pedal.classList.toggle('held', this.holding(pedal.dataset.pedal as Pedal))
  }
}
