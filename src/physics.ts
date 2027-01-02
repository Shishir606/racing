import { EDGE, gridSpot, locate, wrapAngle } from './track.ts'

export interface Controls { throttle: number; brake: number; steer: number; drift: boolean }

export interface CarBody {
  x: number; z: number; heading: number
  vx: number; vz: number
  steer: number
  /** 0 is full grip, 1 is fully sliding. */
  slide: number
}

export const STEP = 1 / 120
export const TOP_SPEED = 60
const ACCEL = 24
const BRAKE = 46
const REVERSE_SPEED = 12
export const CAR_HALF_WIDTH = 1.1

/**
 * How firmly the drift button, which works like a handbrake, holds the rear wheels: 0 to 1. It lets go at low speed,
 * so a driver with the gas down never grinds to a halt.
 */
export const handbrake = (input: Controls, forward: number) => (input.drift ? Math.min(1, Math.max(0, (forward - 6) / 6)) : 0)

const damp = (rate: number) => 1 - Math.exp(-rate * STEP)

export function spawn(slot: number): CarBody {
  return { ...gridSpot(slot), vx: 0, vz: 0, steer: 0, slide: 0 }
}

/** Advance one car by one fixed step. Heading 0 faces +z and positive steer turns left. */
export function stepCar(car: CarBody, input: Controls) {
  let fx = Math.sin(car.heading), fz = Math.cos(car.heading)
  let forward = car.vx * fx + car.vz * fz
  const speed = Math.hypot(car.vx, car.vz)

  // Ease toward the target so keyboard steering is never jerky.
  car.steer += (input.steer - car.steer) * damp(input.steer === 0 ? 11 : 7.5)

  const sliding = input.drift && forward > 12 && Math.abs(car.steer) > 0.15
  car.slide += ((sliding ? 1 : 0) - car.slide) * damp(sliding ? 9 : 3.6)

  // Turn-in builds quickly at low speed, then tightens up as speed rises.
  const agility = Math.min(1, Math.abs(forward) / 9) * (2.4 / (1 + (speed / 31) ** 2))
  car.heading = wrapAngle(car.heading + car.steer * agility * (1 + 0.75 * car.slide) * Math.sign(forward || 1) * STEP)

  fx = Math.sin(car.heading); fz = Math.cos(car.heading)
  forward = car.vx * fx + car.vz * fz
  let side = car.vx * fz - car.vz * fx
  const before = Math.hypot(forward, side)

  side *= Math.exp(-(9 - 6.9 * car.slide) * STEP)
  // Tyres redirect momentum rather than destroying it, so corners flow.
  if (forward > 0) {
    const kept = Math.sqrt(Math.max(0, before * before - side * side))
    forward += (kept - forward) * (0.82 - 0.1 * car.slide)
  }

  const hit = locate(car.x, car.z)
  const offRoad = Math.abs(hit.lateral) > EDGE + 0.6
  const top = offRoad ? TOP_SPEED * 0.5 : TOP_SPEED

  // Locked rear wheels drag the car down, more so at speed, and can't pass on the engine's power.
  const locked = handbrake(input, forward)
  forward -= (3 + 0.18 * forward) * locked * STEP

  if (input.throttle > 0) {
    if (forward < 0) forward += BRAKE * STEP
    else if (forward < top) forward += ACCEL * input.throttle * (1 - locked) * (1 - (forward / top) ** 2) * STEP
  }
  if (input.brake > 0) {
    if (forward > 0.5) forward = Math.max(0, forward - BRAKE * input.brake * STEP)
    else forward = Math.max(-REVERSE_SPEED, forward - 14 * STEP)
  }
  if (!input.throttle && !input.brake) forward *= Math.exp(-0.45 * (1 - locked) * STEP)
  if (forward > top) forward -= (forward - top) * damp(2.2)

  car.vx = fx * forward + fz * side
  car.vz = fz * forward - fx * side
  car.x += car.vx * STEP
  car.z += car.vz * STEP
  collideWithBarrier(car)
}

function collideWithBarrier(car: CarBody) {
  const hit = locate(car.x, car.z)
  const limit = hit.wall - CAR_HALF_WIDTH
  const over = Math.abs(hit.lateral) - limit
  if (over <= 0) return
  const sign = Math.sign(hit.lateral)
  car.x -= hit.tz * sign * over
  car.z += hit.tx * sign * over
  // Points outward, into the barrier, which may run at an angle to the road.
  const tilt = Math.hypot(1, hit.flare)
  const nx = (hit.tz * sign - hit.tx * hit.flare) / tilt, nz = (-hit.tx * sign - hit.tz * hit.flare) / tilt
  const into = car.vx * nx + car.vz * nz
  if (into <= 0) return
  car.vx -= nx * into * 1.25
  car.vz -= nz * into * 1.25
  const scrub = Math.exp(-into * 0.012)
  car.vx *= scrub
  car.vz *= scrub
  // Nudge the nose along the barrier so a car never gets stuck facing it.
  const along = Math.sin(car.heading) * hit.tx + Math.cos(car.heading) * hit.tz >= 0 ? 0 : Math.PI
  const target = Math.atan2(hit.tx, hit.tz) + along
  car.heading = wrapAngle(car.heading + wrapAngle(target - car.heading) * Math.min(0.12, into * 0.01))
}
