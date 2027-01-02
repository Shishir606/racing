import { CatmullRomCurve3, Quaternion, Vector3 } from 'three'
import { MAPS, type Point } from './maps.ts'

export const ROAD_HALF = 7
export const KERB = 1
export const EDGE = ROAD_HALF + KERB
export const SHOULDER = 10
export const SHOULDER_DROP = 0.25
export const BARRIER = 12.5

export interface Sample {
  x: number; y: number; z: number
  /** Horizontal unit direction of travel. */
  tx: number; tz: number
  slope: number
  curvature: number
}

export interface TrackHit {
  /** Lap progress, 0 to 1. */
  progress: number
  /** Signed offset from the centre line; positive is left. */
  lateral: number
  distance: number
  y: number; slope: number; tx: number; tz: number
}

/** The track being driven. Replaced by `loadTrack`, so read these fresh rather than keeping copies. */
export let trackLength = 0
/** How many samples make a lap. Long tracks get more, so that they stay about 2 m apart. */
export let sampleCount = 0
export let samples: Sample[] = []

function centreLine(points: Point[]) {
  const curve = new CatmullRomCurve3(points.map((p) => new Vector3(...p)), true, 'centripetal')
  curve.arcLengthDivisions = Math.max(4000, points.length * 24)
  curve.updateArcLengths()
  return curve
}

export function loadTrack(points: Point[]) {
  const curve = centreLine(points)
  trackLength = curve.getLength()
  sampleCount = trackLength < 2200 ? 720 : Math.round(trackLength / 2.1 / 12) * 12
  const raw = curve.getSpacedPoints(sampleCount).slice(0, sampleCount)
  const at = (i: number) => raw[(i + sampleCount) % sampleCount]
  samples = raw.map((p, i) => {
    const a = at(i - 1), b = at(i + 1)
    const flat = Math.hypot(b.x - a.x, b.z - a.z)
    const h0 = Math.atan2(p.x - a.x, p.z - a.z), h1 = Math.atan2(b.x - p.x, b.z - p.z)
    return {
      x: p.x, y: p.y, z: p.z,
      tx: (b.x - a.x) / flat, tz: (b.z - a.z) / flat,
      slope: (b.y - a.y) / flat,
      curvature: wrapAngle(h1 - h0) / (flat / 2),
    }
  })
}
loadTrack(MAPS.hills.points)

/** SVG path and view box for a track seen from above, mirrored so it matches the view while driving. */
export function outline(points: Point[], pad: number) {
  const line = centreLine(points).getSpacedPoints(Math.max(180, points.length * 2)).map((p) => [-p.x, -p.z])
  const xs = line.map((p) => p[0]), ys = line.map((p) => p[1])
  const x = Math.min(...xs) - pad, y = Math.min(...ys) - pad
  const width = Math.max(...xs) + pad - x, height = Math.max(...ys) + pad - y
  return {
    width, height,
    path: 'M' + line.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('L') + 'Z',
    viewBox: `${x} ${y} ${width} ${height}`,
  }
}
export const sampleAt = (i: number) => samples[((i % sampleCount) + sampleCount) % sampleCount]

export function wrapAngle(a: number) {
  return Math.atan2(Math.sin(a), Math.cos(a))
}

/** Closest point on the centre line, interpolated between samples so nothing steps. */
export function locate(x: number, z: number): TrackHit {
  let best = 0, bestD = Infinity
  for (let i = 0; i < sampleCount; i++) {
    const s = samples[i], d = (s.x - x) ** 2 + (s.z - z) ** 2
    if (d < bestD) { bestD = d; best = i }
  }
  const s = samples[best]
  const ahead = (x - s.x) * s.tx + (z - s.z) * s.tz >= 0
  const i = ahead ? best : best - 1
  const a = sampleAt(i), b = sampleAt(i + 1)
  const ex = b.x - a.x, ez = b.z - a.z
  const f = Math.min(1, Math.max(0, ((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez)))
  const mix = (p: number, q: number) => p + (q - p) * f
  let tx = mix(a.tx, b.tx), tz = mix(a.tz, b.tz)
  const len = Math.hypot(tx, tz)
  tx /= len; tz /= len
  const dx = x - mix(a.x, b.x), dz = z - mix(a.z, b.z)
  const distance = Math.hypot(dx, dz)
  return {
    progress: ((i + f + sampleCount) % sampleCount) / sampleCount,
    lateral: dx * tz - dz * tx, distance,
    y: mix(a.y, b.y), slope: mix(a.slope, b.slope), tx, tz,
  }
}

/** How far the verge sits below the tarmac at a given offset. */
export function vergeDrop(lateral: number) {
  const f = Math.min(1, Math.max(0, (Math.abs(lateral) - EDGE) / (SHOULDER - EDGE)))
  return f * SHOULDER_DROP
}

const UP = new Vector3(0, 1, 0)
const normal = new Vector3(), yaw = new Quaternion()

/** Rest a car on the track surface, tilted to match the slope. */
export function placeOnTrack(x: number, z: number, heading: number, position: Vector3, rotation: Quaternion) {
  const hit = locate(x, z)
  position.set(x, hit.y - vergeDrop(hit.lateral), z)
  normal.set(-hit.slope * hit.tx, 1, -hit.slope * hit.tz).normalize()
  rotation.setFromUnitVectors(UP, normal).multiply(yaw.setFromAxisAngle(UP, heading))
  return hit
}

/** Two-wide staggered starting grid behind the line. */
export function gridSpot(slot: number) {
  const s = sampleAt(-Math.round(((10 + slot * 6) / trackLength) * sampleCount))
  const side = slot % 2 ? -3 : 3
  return { x: s.x + s.tz * side, z: s.z - s.tx * side, heading: Math.atan2(s.tx, s.tz) }
}
