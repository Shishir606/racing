import { MathUtils } from 'three'
import type { MapId } from '../shared/protocol.ts'

/** Centre line control point: x, height, z. The first is the start line; leave 60 m of straight before it. */
export type Point = [number, number, number]

export interface Theme {
  /** Direction towards the sun or moon; normalised when used. */
  sun: Point
  sunColor: string
  sunIntensity: number
  /** Halo painted around the sun in the sky. */
  glow: string
  sky: { horizon: string; middle: string; zenith: string; stars: number }
  /** Bounce light: from above, from below, strength. */
  ambient: [string, string, number]
  /** Ground colour seen in reflections. */
  reflected: string
  fog: [near: number, far: number]
  /** Two shades blended in patches, and optional bands of rock wherever the land is steep. */
  ground: [string, string]
  cliff?: [string, string]
  /** Height of the land away from the track. */
  land(x: number, z: number): number
  asphalt: string
  kerb: string
  accent: string
  /** Makes the barrier trim glow. */
  accentGlow: number
  clouds?: { color: string; emissive: string }
  scenery: 'groves' | 'desert' | 'pines' | 'city'
  snowfall?: boolean
}

export interface GameMap { name: string; blurb: string; points: Point[]; theme: Theme }

const smooth = MathUtils.smoothstep
const roll = (x: number, z: number) =>
  Math.sin(x * 0.017 + 1.3) * Math.cos(z * 0.014 - 0.6) * 5 + Math.sin(x * 0.031 - z * 0.023) * 2.5

/** Points for a street circuit: straight streets joined by corners of the given radius. */
function streets(start: Point, corners: [x: number, y: number, z: number, radius: number][]): Point[] {
  const points = [start]
  corners.forEach(([x, y, z, r], i) => {
    const before = corners.at(i - 1)!, after = corners[(i + 1) % corners.length]
    const toward = (to: Point | typeof before) => {
      const dx = to[0] - x, dz = to[2] - z, d = Math.hypot(dx, dz)
      return [dx / d, dz / d]
    }
    const a = toward(before), b = toward(after)
    // Seven points around a quarter circle that touches both streets.
    for (let k = 0; k <= 6; k++) {
      const t = (k / 6) * (Math.PI / 2), u = r * (1 - Math.sin(t)), v = r * (1 - Math.cos(t))
      points.push([x + a[0] * u + b[0] * v, y, z + a[1] * u + b[1] * v])
    }
  })
  return points
}

export const MAPS: Record<MapId, GameMap> = {
  hills: {
    name: 'Green Hills',
    blurb: 'Rolling meadows and easy bends',
    points: [
      [-20, 0, -170], [90, 1, -170], [185, 4, -150], [228, 9, -78], [185, 12, -12], [108, 10, 14],
      [80, 7, 72], [122, 7, 130], [112, 10, 200], [30, 14, 222], [-48, 12, 172], [-85, 7, 90],
      [-160, 3, 58], [-218, 1, -5], [-205, 0, -100], [-130, 0, -164],
    ],
    theme: {
      sun: [-0.55, 0.62, -0.42], sunColor: '#fff1dc', sunIntensity: 3, glow: '#ffeecd',
      sky: { horizon: '#d5e8f0', middle: '#8cc4e8', zenith: '#3f8fd2', stars: 0 },
      ambient: ['#fff6ea', '#b9b48f', 0.75], reflected: '#6f8f66', fog: [190, 760],
      ground: ['#7fb55f', '#5f9d58'],
      land(x, z) {
        const a = Math.atan2(z, x)
        return 5 + roll(x, z) + smooth(Math.hypot(x, z), 270, 520) * (38 + 26 * Math.sin(a * 5 + 1) + 14 * Math.sin(a * 11))
      },
      asphalt: '#4a4e57', kerb: '#e2483d', accent: '#2f6fed', accentGlow: 0,
      clouds: { color: '#ffffff', emissive: '#dfeaf3' },
      scenery: 'groves',
    },
  },

  canyon: {
    name: 'Red Canyon',
    blurb: 'Fast, sweeping desert curves',
    points: [
      [-50, 0, -205], [60, 0, -208], [165, 4, -192], [236, 10, -125], [226, 17, -35], [166, 20, 32],
      [168, 15, 108], [205, 8, 175], [150, 3, 232], [55, 4, 214], [0, 11, 152], [-70, 17, 112],
      [-150, 13, 146], [-222, 6, 112], [-236, 2, 25], [-196, 1, -50], [-212, 0, -130], [-150, 0, -196],
    ],
    theme: {
      sun: [0.62, 0.36, 0.5], sunColor: '#ffd2a0', sunIntensity: 3.3, glow: '#ffc27a',
      sky: { horizon: '#f7d3ab', middle: '#e9ad93', zenith: '#6d86b8', stars: 0 },
      ambient: ['#ffe9d2', '#c98a5e', 0.8], reflected: '#b87850', fog: [200, 820],
      ground: ['#dca066', '#c67f4d'], cliff: ['#b4532f', '#dd8a55'],
      land(x, z) {
        const a = Math.atan2(z, x), r = Math.hypot(x, z) + 22 * Math.sin(a * 7) + 12 * Math.sin(a * 17 + 2)
        // Two sheer steps up to a flat rim, like a real canyon wall.
        return 4 + roll(x, z) * 0.7 + smooth(r, 330, 352) * 34 + smooth(r, 385, 408) * 38
      },
      asphalt: '#5b5b63', kerb: '#d9622b', accent: '#e8a23a', accentGlow: 0,
      scenery: 'desert',
    },
  },

  peak: {
    name: 'Frost Peak',
    blurb: 'Tight hairpins up a snowy mountain',
    points: [
      [-40, 0, -212], [80, 0, -214], [180, 3, -202], [226, 9, -152], [186, 15, -106], [90, 20, -102],
      [8, 25, -108], [-30, 27.5, -98], [-48, 30, -68], [-30, 32.5, -38], [8, 35, -28], [100, 40, -26], [186, 45, -22], [228, 50, 28],
      [190, 54, 78], [100, 56, 90], [24, 53, 112], [-30, 47, 170], [-108, 39, 190], [-178, 30, 142],
      [-172, 21, 60], [-212, 13, -10], [-192, 6, -88], [-216, 2, -154], [-150, 0, -208],
    ],
    theme: {
      sun: [-0.5, 0.42, 0.55], sunColor: '#fff3e2', sunIntensity: 2.5, glow: '#fff0d8',
      sky: { horizon: '#e3edf5', middle: '#a9c9e4', zenith: '#5a8dc4', stars: 0 },
      ambient: ['#eef5ff', '#a8bcd0', 0.7], reflected: '#c5d3de', fog: [130, 720],
      ground: ['#f1f5f9', '#dbe6f0'], cliff: ['#78818c', '#89919b'],
      land(x, z) {
        const a = Math.atan2(z, x)
        const summit = 52 * Math.exp(-((x - 90) ** 2 + (z - 70) ** 2) / 26000)
        const range = smooth(Math.hypot(x, z), 280, 500) * (85 + 42 * Math.sin(a * 6 + 2) + 26 * Math.sin(a * 13) + 12 * Math.sin(a * 29))
        return 3 + roll(x, z) + summit + range
      },
      asphalt: '#5a626d', kerb: '#2f7fd0', accent: '#e2483d', accentGlow: 0,
      clouds: { color: '#ffffff', emissive: '#dbe6ef' },
      scenery: 'pines', snowfall: true,
    },
  },

  city: {
    name: 'Neon City',
    blurb: 'Night streets with square corners',
    points: streets([-70, 0, -190], [
      [70, 0, -190, 30], [70, 3, -95, 26], [215, 7, -95, 42], [215, 9, 60, 30], [95, 7, 60, 26],
      [95, 3, 195, 36], [-65, 2, 195, 30], [-65, 6, 70, 26], [-215, 4, 70, 36], [-215, 0, -190, 48],
    ]),
    theme: {
      sun: [-0.45, 0.6, 0.5], sunColor: '#c2d0ff', sunIntensity: 2.4, glow: '#5d6fa8',
      sky: { horizon: '#4a3570', middle: '#1f2050', zenith: '#090c24', stars: 1 },
      ambient: ['#c3c6ee', '#8a7ca0', 2.6], reflected: '#2a2744', fog: [130, 620],
      ground: ['#3a3e4d', '#333746'],
      land: (x, z) => 3 + roll(x, z) * 0.25,
      asphalt: '#555863', kerb: '#d6336c', accent: '#22d3ee', accentGlow: 1.6,
      scenery: 'city',
    },
  },
}
