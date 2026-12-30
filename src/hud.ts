import type { PlayerInfo } from '../shared/protocol.ts'
import { CAR_COLORS } from './carModel.ts'
import { samples } from './track.ts'

export const el = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T
const SVG = 'http://www.w3.org/2000/svg'

export function formatTime(seconds: number) {
  const hundredths = Math.floor(seconds * 100)
  const m = Math.floor(hundredths / 6000), s = Math.floor(hundredths / 100) % 60
  return `${m}:${String(s).padStart(2, '0')}.${String(hundredths % 100).padStart(2, '0')}`
}

/** Write text only when it changes, to avoid needless layout work each frame. */
export function setText(node: Element, text: string) {
  if (node.textContent !== text) node.textContent = text
}

export function renderPlayers(players: PlayerInfo[], myId: number) {
  el('players').replaceChildren(...players.map((p) => {
    const li = document.createElement('li'), dot = document.createElement('i')
    dot.style.background = CAR_COLORS[p.slot]
    li.append(dot, p.id === myId ? `${p.name} (you)` : p.name)
    return li
  }))
}

/** Track outline with one dot per car. Mirrored in x so it matches the view from above. */
export class Minimap {
  private readonly svg = el<SVGSVGElement>('map')
  private readonly dots = new Map<number, SVGCircleElement>()

  constructor() {
    const xs = samples.map((s) => -s.x), zs = samples.map((s) => -s.z), pad = 22
    const x = Math.min(...xs) - pad, y = Math.min(...zs) - pad
    this.svg.setAttribute('viewBox', `${x} ${y} ${Math.max(...xs) + pad - x} ${Math.max(...zs) + pad - y}`)
    const d = 'M' + samples.map((s) => `${(-s.x).toFixed(1)} ${(-s.z).toFixed(1)}`).join('L') + 'Z'
    for (const [color, width] of [['rgba(20,28,40,.75)', 26], ['#fff', 13]] as const) {
      const path = document.createElementNS(SVG, 'path')
      path.setAttribute('d', d)
      path.setAttribute('fill', 'none')
      path.setAttribute('stroke', color)
      path.setAttribute('stroke-width', String(width))
      path.setAttribute('stroke-linejoin', 'round')
      this.svg.append(path)
    }
  }

  move(id: number, slot: number, x: number, z: number, mine: boolean) {
    let dot = this.dots.get(id)
    if (!dot) {
      dot = document.createElementNS(SVG, 'circle')
      dot.setAttribute('r', mine ? '17' : '14')
      dot.setAttribute('fill', CAR_COLORS[slot])
      dot.setAttribute('stroke', mine ? '#fff' : '#1a2230')
      dot.setAttribute('stroke-width', '5')
      this.dots.set(id, dot)
      this.svg.append(dot)
    }
    dot.setAttribute('transform', `translate(${(-x).toFixed(1)} ${(-z).toFixed(1)})`)
  }

  remove(id: number) { this.dots.get(id)?.remove(); this.dots.delete(id) }
}
