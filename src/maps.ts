import { MathUtils } from 'three'
import type { MapId } from '../shared/protocol.ts'
import { EIFEL_LAND, EIFEL_POINTS, EIFEL_STANDS } from './eifel.ts'
import type { Surface } from './surfaces.ts'

/** Centre line control point: x, height, z. The first is the start line; leave 60 m of straight before it. */
export type Point = [number, number, number]

/** What turns a track into a Grand Prix venue: run-off areas, pits and spectators. */
export interface Venue {
  /** Grandstands: where on the lap each starts and ends (0 to 1), its side (1 is left), and metres from the middle of the road. */
  stands: [from: number, to: number, side: 1 | -1, distance: number][]
  /** Where the pit building starts and ends, in metres from the start line. It stands on the right. */
  pits: [from: number, to: number]
  /** Where a footbridge crosses, in metres from the start line. */
  bridge: number
}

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
  surface: Surface
  asphalt: string
  /** Wet roads mirror the lights. */
  wet?: boolean
  exposure: number
  kerb: string
  accent: string
  /** Makes the barrier trim glow. */
  accentGlow: number
  /** How much of the sky is cloudy (0 to 1), and the clouds' lit and shaded colours. */
  clouds: { cover: number; lit: string; shade: string }
  scenery: 'groves' | 'woods' | 'desert' | 'pines' | 'city'
  snowfall?: boolean
  venue?: Venue
}

export interface GameMap { name: string; blurb: string; points: Point[]; theme: Theme }

const smooth = MathUtils.smoothstep
const roll = (x: number, z: number) =>
  Math.sin(x * 0.017 + 1.3) * Math.cos(z * 0.014 - 0.6) * 5 + Math.sin(x * 0.031 - z * 0.023) * 2.5

/** Height of the real land around the Eifel circuit, blending smoothly between the surveyed points. */
function eifelLand(x: number, z: number) {
  const columns = EIFEL_LAND[0].length, rows = EIFEL_LAND.length
  const u = x / 100 + (columns - 1) / 2, v = z / 100 + (rows - 1) / 2, c = Math.floor(u), r = Math.floor(v)
  const weights = (f: number) => [(1 - f) ** 3, 3 * f ** 3 - 6 * f ** 2 + 4, -3 * f ** 3 + 3 * f ** 2 + 3 * f + 1, f ** 3].map((w) => w / 6)
  const across = weights(u - c), along = weights(v - r), within = (i: number, n: number) => Math.min(n - 1, Math.max(0, i))
  let height = 0
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) height += EIFEL_LAND[within(r + j - 1, rows)][within(c + i - 1, columns)] * across[i] * along[j]
  return height
}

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
      sky: { horizon: '#c9dbe6', middle: '#7fb0d8', zenith: '#2c6bb0', stars: 0 },
      ambient: ['#fff6ea', '#b9b48f', 0.75], reflected: '#6f8f66', fog: [190, 760],
      ground: ['#6f8443', '#546f35'],
      land(x, z) {
        const a = Math.atan2(z, x)
        return 5 + roll(x, z) + smooth(Math.hypot(x, z), 270, 520) * (38 + 26 * Math.sin(a * 5 + 1) + 14 * Math.sin(a * 11))
      },
      asphalt: '#55565a', kerb: '#e2483d', accent: '#2f6fed', accentGlow: 0,
      clouds: { cover: 0.5, lit: '#ffffff', shade: '#93a5b8' },
      surface: 'grass', exposure: 1,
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
      sky: { horizon: '#f0cda6', middle: '#c9a9a0', zenith: '#5a7bb0', stars: 0 },
      ambient: ['#ffe9d2', '#c98a5e', 0.8], reflected: '#b87850', fog: [200, 820],
      ground: ['#c99a6c', '#b17c52'], cliff: ['#8f4a30', '#cf8a5e'],
      land(x, z) {
        const a = Math.atan2(z, x), r = Math.hypot(x, z) + 22 * Math.sin(a * 7) + 12 * Math.sin(a * 17 + 2)
        // Two sheer steps up to a flat rim, like a real canyon wall.
        return 4 + roll(x, z) * 0.7 + smooth(r, 330, 352) * 34 + smooth(r, 385, 408) * 38
      },
      asphalt: '#615d5b', kerb: '#d9622b', accent: '#e8a23a', accentGlow: 0,
      clouds: { cover: 0.36, lit: '#ffe2c2', shade: '#b98a8c' },
      surface: 'sand', exposure: 0.95,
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
      ground: ['#f1f5f9', '#dbe6f0'], cliff: ['#4d5157', '#8a8c8e'],
      land(x, z) {
        const a = Math.atan2(z, x)
        const summit = 52 * Math.exp(-((x - 90) ** 2 + (z - 70) ** 2) / 26000)
        const range = smooth(Math.hypot(x, z), 280, 500) * (85 + 42 * Math.sin(a * 6 + 2) + 26 * Math.sin(a * 13) + 12 * Math.sin(a * 29))
        return 3 + roll(x, z) + summit + range
      },
      asphalt: '#585c62', kerb: '#2f7fd0', accent: '#e2483d', accentGlow: 0,
      clouds: { cover: 0.62, lit: '#ffffff', shade: '#8fa2b6' },
      surface: 'snow', exposure: 0.85,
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
      sun: [-0.45, 0.6, 0.5], sunColor: '#b9c9f5', sunIntensity: 1.1, glow: '#5d6fa8',
      sky: { horizon: '#3a2f4e', middle: '#171a36', zenith: '#070a1a', stars: 1 },
      ambient: ['#aab4dc', '#77707f', 1.5], reflected: '#2a2744', fog: [130, 620],
      ground: ['#5a5b60', '#4c4e54'],
      land: (x, z) => 3 + roll(x, z) * 0.25,
      asphalt: '#4a4b50', kerb: '#d6336c', accent: '#22d3ee', accentGlow: 1.6,
      clouds: { cover: 0.42, lit: '#5a4a78', shade: '#1c1a38' },
      surface: 'paving', wet: true, exposure: 1.05,
      scenery: 'city',
    },
  },

  eifel: {
    name: 'Eifel Grand Prix',
    blurb: 'A real 5.1 km circuit. Two long laps',
    points: EIFEL_POINTS,
    theme: {
      sun: [-0.35, 0.62, 0.7], sunColor: '#fff0dc', sunIntensity: 2.9, glow: '#fff0d6',
      sky: { horizon: '#d3dde2', middle: '#93b3cb', zenith: '#47749f', stars: 0 },
      ambient: ['#f4f6f4', '#a3a888', 0.8], reflected: '#62795a', fog: [180, 760],
      ground: ['#62783a', '#4a6430'],
      land: eifelLand,
      asphalt: '#4f5154', kerb: '#d8352c', accent: '#f2c230', accentGlow: 0,
      clouds: { cover: 0.66, lit: '#fbfcfd', shade: '#8795a3' },
      surface: 'grass', exposure: 0.98,
      scenery: 'woods',
      venue: { stands: EIFEL_STANDS, pits: [-215, 190], bridge: -193 },
    },
  },
}
