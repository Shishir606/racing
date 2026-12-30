import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COUNTDOWN_MS, DROP_GRACE_MS, FINISH_WINDOW_MS, MAX_RACE_MS, Race } from '../server/race.ts'
import { LapCounter } from '../src/lap.ts'

const player = (id: number) => ({ id, name: `P${id}`, slot: id, key: `k${id}` })
function started(count = 2) {
  const race = new Race()
  race.start(Array.from({ length: count }, (_, i) => player(i)), 0)
  return race
}
const GO = COUNTDOWN_MS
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
