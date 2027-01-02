import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { test } from 'node:test'
import { COUNTDOWN_MS, DROP_GRACE_MS, RULES, Race } from '../server/race.ts'
import type { MapId } from '../shared/protocol.ts'
import { LapCounter } from '../src/lap.ts'
import { MAPS } from '../src/maps.ts'
import { STEP, TOP_SPEED, spawn, stepCar } from '../src/physics.ts'
import { ENGINE_LOOPS, loopLength } from '../src/engineLoops.ts'
import { Gearbox } from '../src/sound.ts'
import { BARRIER, sampleCount, loadTrack, locate, sampleAt, samples, trackLength, wrapAngle } from '../src/track.ts'

const player = (id: number) => ({ id, name: `P${id}`, slot: id, key: `k${id}` })
function started(count = 2) {
  const race = new Race()
  race.start(Array.from({ length: count }, (_, i) => player(i)), 0)
  return race
}
const GO = COUNTDOWN_MS
const { finishWindowMs: FINISH_WINDOW_MS, maxRaceMs: MAX_RACE_MS } = RULES.hills
const finish = (r: Race, id: number, time: number) => r.finish(`k${id}`, r.startAt, time, 27_000, GO + time)

test('ends once everyone has finished', () => {
  const r = started()
  assert.ok(finish(r, 1, 80_000))
  assert.equal(r.phase, 'racing')
  assert.ok(finish(r, 0, 85_000))
  assert.equal(r.phase, 'results')
})

test('cuts off stragglers after the finish window', () => {
  const r = started()
  finish(r, 0, 80_000)
  const cutOff = GO + 80_000 + FINISH_WINDOW_MS
  assert.equal(r.deadline(GO + 80_000), cutOff)
  assert.equal(r.settle(cutOff - 1), false)
  assert.equal(r.settle(cutOff), true)
  assert.equal(r.phase, 'results')
  assert.equal(r.entrants[1].time, undefined)
})

test('rejects impossible, stale, duplicate and malformed finishes', () => {
  const r = started()
  assert.equal(r.finish('k0', r.startAt, 5000, 1700, GO + 5000), false, 'too fast')
  assert.equal(r.finish('k0', r.startAt, 80_000, 27_000, GO + 60_000), false, 'longer than elapsed')
  assert.equal(r.finish('k0', r.startAt - 1, 80_000, 27_000, GO + 80_000), false, 'another race')
  assert.equal(r.finish('nobody', r.startAt, 80_000, 27_000, GO + 80_000), false, 'not racing')
  assert.equal(r.finish('k0', r.startAt, undefined as never, null as never, GO + 80_000), false, 'malformed')
  assert.ok(finish(r, 0, 80_000))
  assert.equal(finish(r, 0, 81_000), false, 'twice')
})

test('waits briefly for a dropped racer, who can come back and finish', () => {
  const r = started()
  r.leave('k1', 50_000)
  finish(r, 0, 50_000)
  assert.equal(r.phase, 'racing')
  r.rejoin('k1', { ...player(9), slot: 1 })
  assert.equal(r.settle(50_000 + DROP_GRACE_MS + 10_000), false)
  assert.ok(finish(r, 1, 70_000))
  assert.equal(r.entrants[1].id, 9)
  assert.equal(r.phase, 'results')
})

test('stops waiting for a racer who left for good', () => {
  const r = started()
  finish(r, 0, 60_000)
  r.leave('k1', GO + 61_000)
  assert.equal(r.settle(GO + 61_000 + DROP_GRACE_MS), true)
  assert.equal(r.phase, 'results')
})

test('returns to practice when nobody finishes', () => {
  const r = started(1)
  assert.equal(r.settle(GO + MAX_RACE_MS), true)
  assert.equal(r.phase, 'lobby')
  assert.ok(r.start([player(0)], 1e6), 'can start again')
})

test('cannot start a race during a race', () => {
  assert.equal(started().start([player(0)], 100), false)
})

test('counts laps, ignores reversing over the line, and orders cars by distance', () => {
  const lap = new LapCounter()
  assert.ok(Math.abs(lap.distance(0.98) - -0.02) < 1e-9, 'on the grid')
  assert.equal(lap.update(0.98, 0), false)
  assert.equal(lap.update(0.001, 1000), true)
  assert.ok(Math.abs(lap.distance(0.99) - -0.01) < 1e-9, 'rolled back over the line')
  assert.equal(lap.update(0.99, 1500), false)
  assert.equal(lap.update(0.001, 2000), false, 'no free lap')
  let laps = 0, last = -1
  for (let d = 0; d < 2.001; d += 0.001) {
    if (lap.update(d % 1, 2000 + d * 1000)) laps++
    const distance = lap.distance(d % 1)
    assert.ok(distance > last, `distance keeps rising at ${d}`)
    last = distance
  }
  assert.equal(laps, 2)
  assert.equal(lap.count, 3)
  assert.ok(Math.abs(lap.best - 1000) < 5)
})

test('changes map between races only, and only to a real one', () => {
  const r = started()
  assert.equal(r.choose('city'), false, 'mid-race')
  r.settle(GO + MAX_RACE_MS)
  assert.equal(r.choose('nowhere'), false)
  assert.equal(r.choose(undefined), false)
  assert.ok(r.choose('city'))
  assert.equal(r.info(0).map, 'city')
  assert.equal(r.choose('city'), false, 'already there')
})

for (const [id, map] of Object.entries(MAPS)) {
  test(`${map.name} (${id}) is a sound, drivable track`, () => {
    loadTrack(map.points, map.theme.venue)
    const rules = RULES[id as MapId]
    const gap = Math.ceil((90 / trackLength) * sampleCount)
    samples.forEach((s, i) => {
      const inside = s.walls[s.curvature > 0 ? 0 : 1]
      assert.ok(1 / Math.abs(s.curvature) > inside + 2, `barriers would fold over at ${s.x}, ${s.z}`)
      const next = sampleAt(i + 1)
      for (const k of [0, 1] as const) {
        assert.ok(s.walls[k] >= BARRIER - 1e-6, 'barriers never come closer than usual')
        assert.ok(Math.abs(next.walls[k] - s.walls[k]) < 0.45 * (trackLength / sampleCount), `the barrier juts out at ${s.x}, ${s.z}`)
      }
      for (let j = i + gap; j < Math.min(sampleCount, i + sampleCount - gap); j++) {
        assert.ok(Math.hypot(s.x - samples[j].x, s.z - samples[j].z) > BARRIER * 3.5, `track too close to itself at ${s.x}, ${s.z}`)
      }
    })
    for (let slot = 0; slot < 8; slot++) assert.ok(Math.abs(locate(spawn(slot).x, spawn(slot).z).lateral) < 4, 'grid is on the road')

    // A simple driver: aim down the road and slow for what is coming.
    const car = spawn(0), lap = new LapCounter()
    let time = 0
    for (; lap.count < 2 && time < 200; time += STEP) {
      const { progress } = locate(car.x, car.z), here = progress * sampleCount, metre = sampleCount / trackLength
      const speed = Math.hypot(car.vx, car.vz)
      const aim = sampleAt(Math.round(here + (9 + speed * 0.35) * metre))
      const turn = wrapAngle(Math.atan2(aim.x - car.x, aim.z - car.z) - car.heading)
      let limit = Infinity
      for (let d = 0; d < 70; d += 4) {
        const bend = Math.abs(sampleAt(Math.round(here + d * metre)).curvature)
        limit = Math.min(limit, Math.sqrt((0.75 / Math.max(bend, 1e-4)) ** 2 + 2 * 30 * d))
      }
      stepCar(car, { throttle: speed < limit ? 1 : 0, brake: speed > limit + 2 ? 1 : 0, steer: Math.max(-1, Math.min(1, turn * 3)), drift: false })
      lap.update(locate(car.x, car.z).progress, time * 1000)
    }
    assert.ok(lap.best > rules.minLapMs, `lap took ${lap.best} ms`)
    assert.ok(lap.best * rules.laps < rules.maxRaceMs * 0.7, `${rules.laps} laps of ${lap.best} ms leave slower drivers no time`)
  })
}

test('drifting always slows the car, and turns it more tightly', () => {
  loadTrack(MAPS.hills.points)
  const drive = (speed: number, throttle: number, steer: number, drift: boolean) => {
    const car = spawn(0), { x, z, heading } = car
    car.vx = Math.sin(heading) * speed
    car.vz = Math.cos(heading) * speed
    let turned = 0
    for (let i = 0; i < 1 / STEP; i++) {
      const before = car.heading
      stepCar(car, { throttle, brake: 0, steer, drift })
      turned += wrapAngle(car.heading - before)
      Object.assign(car, { x, z }) // stay on the road, clear of the barriers
    }
    return { speed: Math.hypot(car.vx, car.vz), turned }
  }
  for (const speed of [20, 30, 45, TOP_SPEED]) for (const throttle of [0, 1]) for (const steer of [0, 1]) {
    const drifting = drive(speed, throttle, steer, true)
    assert.ok(drifting.speed < speed * 0.85, `${speed} m/s became ${drifting.speed} with throttle ${throttle} and steer ${steer}`)
    if (steer && throttle) assert.ok(drifting.turned > drive(speed, throttle, steer, false).turned * 1.2)
  }
  assert.ok(drive(0, 1, 0, true).speed > 5, 'can still pull away')
})

test('engine recordings match their description', () => {
  const bytes = statSync(new URL('../src/assets/engine.pcm', import.meta.url)).size
  assert.equal(bytes, 2 * ENGINE_LOOPS.reduce((sum, loop) => sum + loopLength(loop), 0), 'rerun tools/buildEngine.ts')
})

test('engine revs climb through the gears without hunting', () => {
  const box = new Gearbox()
  const drive = (speed: number, throttle: number) => { for (let i = 0; i < 60; i++) box.update(1 / 60, speed, throttle) }
  drive(0, 0)
  const idle = box.rpm
  drive(0, 1)
  assert.ok(box.rpm > idle * 2, 'revs on the grid')
  const gears = [box.gear]
  for (let speed = 0; speed <= TOP_SPEED; speed += 0.1) {
    box.update(1 / 60, speed, 1)
    assert.ok(box.rpm >= idle - 1 && box.rpm <= 7000)
    if (box.gear !== gears.at(-1)) gears.push(box.gear)
  }
  assert.deepEqual(gears, [0, 1, 2, 3])
  // Wavering around a change-up speed must not flick back and forth.
  drive(32, 1)
  const held = box.gear
  for (let i = 0; i < 200; i++) {
    box.update(1 / 60, 30 + Math.sin(i) * 2, 1)
    assert.equal(box.gear, held)
  }
  drive(0, 0)
  assert.equal(box.gear, 0)
})

test('a longer map gets fewer laps, a faster-lap limit to match and more time', () => {
  const r = new Race()
  r.choose('eifel')
  r.start([player(0), player(1)], 0)
  assert.equal(r.info(0).laps, 2)
  assert.equal(r.finish('k0', r.startAt, 150_000, 70_000, GO + 150_000), false, 'faster than the car can go')
  assert.ok(r.finish('k0', r.startAt, 220_000, 105_000, GO + 220_000))
  assert.equal(r.deadline(GO + 220_000), GO + 220_000 + RULES.eifel.finishWindowMs)
})

test('keeps cars inside the barriers, wherever those are set back', () => {
  for (const { points, theme } of Object.values(MAPS)) {
    loadTrack(points, theme.venue)
    for (let i = 0; i < sampleCount; i += 15) {
      for (const turn of [-1.2, -0.5, 0.5, 1.2]) {
        const s = sampleAt(i), heading = Math.atan2(s.tx, s.tz) + turn, speed = TOP_SPEED * 0.8
        const car = { x: s.x, z: s.z, heading, vx: Math.sin(heading) * speed, vz: Math.cos(heading) * speed, steer: 0, slide: 0 }
        for (let time = 0; time < 2; time += STEP) {
          stepCar(car, { throttle: 1, brake: 0, steer: 0, drift: false })
          const { lateral, wall } = locate(car.x, car.z)
          assert.ok(Math.abs(lateral) < wall - 0.8, `went through the barrier near ${s.x}, ${s.z}`)
        }
      }
    }
  }
})
