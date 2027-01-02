import type { Venue } from './maps.ts'
import { BARRIER, EDGE, type Sample } from './track.ts'

/** Left and right of the road. */
export type Sides = [left: number, right: number]

export const STAND = { depth: 12, rows: 13, front: 1.7, rise: 0.46 }
/** From the middle of the road to the near edge of the pit lane, the garage doors, the back of the building and the far edge of the paddock, in metres. */
export const PITS = { lane: 13.2, doors: 26, back: 42, paddock: 78 }
/** Most the barrier is set back at a corner, and how far from it spectators sit, in metres. */
const RUNOFF = 15, STAND_GAP = 6

export interface Seating { from: number; to: number; side: 1 | -1; distance: number }

const wrap = (i: number, n: number) => ((i % n) + n) % n
/** Widen every value to cover its neighbours, then round off the steps. Reaches are in samples. */
function spread(values: number[], behind: number, ahead: number, soft: number) {
  const n = values.length
  const wide = values.map((_, i) => {
    let most = 0
    for (let k = -ahead; k <= behind; k++) most = Math.max(most, values[wrap(i + k, n)])
    return most
  })
  const weights = Array.from({ length: soft * 6 + 1 }, (_, k) => Math.exp(-0.5 * ((k - soft * 3) / soft) ** 2))
  const total = weights.reduce((a, b) => a + b)
  return wide.map((_, i) => weights.reduce((sum, w, k) => sum + w * wide[wrap(i + k - soft * 3, n)], 0) / total)
}

/** Gravel lies between a strip of grass and a barrier that has been set back. */
export const gravelFrom = (wall: number) => Math.max(EDGE + 2.5, wall - (wall - BARRIER - 2) * 3)
export const isGravel = (s: Sample, side: 1 | -1) => s.walls[side > 0 ? 0 : 1] > BARRIER + 3
/** Ground where no grass grows: gravel, the pit lane and the barriers themselves. */
export function isBare(s: Sample, lateral: number) {
  const side = lateral > 0 ? 1 : -1, out = Math.abs(lateral), wall = s.walls[side > 0 ? 0 : 1]
  return (isGravel(s, side) && out > gravelFrom(wall) - 0.2 && out < wall + 1.6) || (side < 0 && out > wall - 0.3 && out < s.lane)
}

/** Whether a place on the lap, in samples, lies in a stretch that may run over the start line. */
export const within = (i: number, from: number, to: number, n: number) => wrap(i - from, n) <= wrap(to - from, n)

/**
 * Set the barriers back where cars run wide, level the ground for what stands beside the track, and seat the spectators.
 * Places on the lap come as fractions of it and leave as sample numbers.
 */
export function layOut(samples: Sample[], length: number, venue: Venue): Seating[] {
  const n = samples.length, metre = n / length
  const [pitsFrom, pitsTo] = venue.pits.map((m) => Math.round(m * metre))
  const inPits = (i: number, margin = 0) => within(i, pitsFrom - margin * metre, pitsTo + margin * metre, n)

  // Nothing may reach past where, going straight out from the road, another piece of track becomes the nearer one.
  const room = samples.map((s, i): Sides => {
    const space: Sides = [200, 200]
    for (let k = Math.round(70 * metre); k < n - 70 * metre; k += 3) {
      const o = samples[wrap(i + k, n)], dx = o.x - s.x, dz = o.z - s.z, aside = dx * s.tz - dz * s.tx, side = aside > 0 ? 0 : 1
      space[side] = Math.min(space[side], (dx * dx + dz * dz) / (2 * Math.abs(aside) + 1e-6))
    }
    // Nor may it pass the centre of the bend.
    if (Math.abs(s.curvature) > 1e-4) {
      const inside = s.curvature > 0 ? 0 : 1
      space[inside] = Math.min(space[inside], 1 / Math.abs(s.curvature) - 3)
    }
    return space
  })
  const tightest = (k: 0 | 1, i: number, reach: number) => {
    let least = Infinity
    for (let d = -reach; d <= reach; d += 2) least = Math.min(least, room[wrap(i + d, n)][k])
    return least
  }

  for (const k of [0, 1] as const) {
    // Cars leave the road on the outside, from where they brake until well past the apex.
    const need = samples.map(({ curvature }) => {
      const t = Math.min(1, Math.max(0, ((k ? curvature : -curvature) - 0.005) / 0.017))
      return RUNOFF * t * t * (3 - 2 * t)
    })
    spread(need, Math.round(45 * metre), Math.round(35 * metre), Math.round(16 * metre)).forEach((extra, i) => {
      const room = tightest(k, i, 8) - 2
      samples[i].walls[k] = k === 1 && inPits(i, 70) ? BARRIER : Math.max(BARRIER, Math.min(BARRIER + extra, room))
    })
    // The limits above can leave steps, which cars would snag on.
    spread(samples.map((s) => s.walls[k] - BARRIER), 0, 0, Math.round(8 * metre)).forEach((extra, i) => {
      samples[i].walls[k] = BARRIER + extra
    })
  }

  // The pit lane peels off gently at both ends.
  spread(samples.map((_, i) => (inPits(i, 25) ? PITS.paddock - PITS.lane : 0)), 0, 0, Math.round(9 * metre)).forEach((width, i) => {
    samples[i].lane = width > 0.2 ? Math.min(PITS.lane + width, room[i][1]) : 0
  })

  const seats: Seating[] = []
  for (const [start, end, side, mapped] of venue.stands) {
    const k = side > 0 ? 0 : 1, from = Math.round(start * n), count = wrap(Math.round(end * n) - from, n)
    const list = Array.from({ length: count + 1 }, (_, i) => wrap(from + i, n))
    const distance = Math.max(Math.min(mapped, 40), STAND_GAP + Math.max(...list.map((i) => samples[i].walls[k])))
    // Keep the longest part that fits.
    let best: [number, number] = [0, 0], begun = 0
    list.forEach((i, at) => {
      if (room[i][k] < distance + STAND.depth) begun = at + 1
      else if (at - begun > best[1] - best[0]) best = [begun, at]
    })
    if ((best[1] - best[0]) / metre > 25) seats.push({ from: list[best[0]], to: list[best[1]], side, distance })
  }

  for (const k of [0, 1] as const) {
    const level = samples.map((s, i) => Math.max(
      s.walls[k] - BARRIER,
      k === 1 && inPits(i, 50) ? PITS.paddock + 3 - BARRIER : 0,
      ...seats.filter((t) => (t.side > 0 ? 0 : 1) === k && within(i, t.from, t.to, n)).map((t) => t.distance + STAND.depth + 2 - BARRIER),
    ))
    const reach = Math.round(12 * metre)
    spread(level, reach, reach, Math.round(6 * metre)).forEach((extra, i) => {
      samples[i].level[k] = Math.max(samples[i].walls[k] - BARRIER, Math.min(extra, room[i][k] - BARRIER))
    })
  }
  return seats
}
