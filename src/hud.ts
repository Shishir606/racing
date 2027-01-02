import type { PlayerInfo } from '../shared/protocol.ts'
import { CAR_COLORS } from './carModel.ts'
import type { Point } from './maps.ts'
import { outline } from './track.ts'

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

/** Lines and dots are sized for a track about 480 m across, and grow with larger ones to look the same. */
function mapScale(points: Point[]) {
  const { width, height } = outline(points, 0)
  return Math.max(1, Math.max(width, height) / 480)
}

/** Draw a track into an SVG as a white line on a dark edge. */
export function drawTrack(svg: SVGSVGElement, points: Point[]) {
  const scale = mapScale(points), { path: d, viewBox } = outline(points, 22 * scale)
  svg.setAttribute('viewBox', viewBox)
  svg.replaceChildren(...([['rgba(20,28,40,.75)', 26], ['#fff', 13]] as const).map(([color, width]) => {
    const path = document.createElementNS(SVG, 'path')
    path.setAttribute('d', d)
    path.setAttribute('fill', 'none')
    path.setAttribute('stroke', color)
    path.setAttribute('stroke-width', String(width * scale))
    path.setAttribute('stroke-linejoin', 'round')
    return path
  }))
}

/** Track outline with one dot per car. */
export class Minimap {
  private readonly svg = el<SVGSVGElement>('map')
  private readonly dots = new Map<number, SVGCircleElement>()
  private scale = 1

  show(points: Point[]) {
    this.dots.clear()
    this.scale = mapScale(points)
    drawTrack(this.svg, points)
  }

  move(id: number, slot: number, x: number, z: number, mine: boolean) {
    let dot = this.dots.get(id)
    if (!dot) {
      dot = document.createElementNS(SVG, 'circle')
      dot.setAttribute('r', String((mine ? 17 : 14) * this.scale))
      dot.setAttribute('fill', CAR_COLORS[slot])
      dot.setAttribute('stroke', mine ? '#fff' : '#1a2230')
      dot.setAttribute('stroke-width', String(5 * this.scale))
      this.dots.set(id, dot)
      this.svg.append(dot)
    }
    dot.setAttribute('transform', `translate(${(-x).toFixed(1)} ${(-z).toFixed(1)})`)
  }

  remove(id: number) { this.dots.get(id)?.remove(); this.dots.delete(id) }
}
