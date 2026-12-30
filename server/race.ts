import { MAP_IDS, type MapId, type PlayerInfo, type RaceEntrant, type RaceInfo } from '../shared/protocol.ts'

export const RACE_LAPS = 3
/** Long enough for everyone to hear about the start and see 3, 2, 1. */
export const COUNTDOWN_MS = 4000
/** Once somebody finishes, the rest have this long to cross the line. */
export const FINISH_WINDOW_MS = 30_000
export const MAX_RACE_MS = 5 * 60_000
/** A dropped racer can rejoin within this time before the race stops waiting for them. */
export const DROP_GRACE_MS = 8000
/** Faster than the car can physically lap; rejects nonsense times. */
const MIN_LAP_MS = 15_000

interface Entrant extends RaceEntrant { key: string; goneAt?: number }

/** One room's race. Holds no timers: callers pass the time in and call `settle` at `deadline`. */
export class Race {
  phase: RaceInfo['phase'] = 'lobby'
  map: MapId = MAP_IDS[0]
  startAt = 0
  finishBy?: number
  entrants: Entrant[] = []

  start(players: (PlayerInfo & { key: string })[], now: number) {
    if (this.phase === 'racing' || !players.length) return false
    this.phase = 'racing'
    this.startAt = now + COUNTDOWN_MS
    this.finishBy = undefined
    this.entrants = players.map(({ id, name, slot, key }) => ({ id, name, slot, key }))
    return true
  }

  /** Change the map between races. The last results stay up. */
  choose(map: unknown) {
    if (this.phase === 'racing' || map === this.map || !MAP_IDS.includes(map as MapId)) return false
    this.map = map as MapId
    return true
  }

  finish(key: string, startAt: number, time: number, best: number, now: number) {
    const entrant = this.entrants.find((e) => e.key === key)
    if (this.phase !== 'racing' || startAt !== this.startAt || !entrant || entrant.time !== undefined) return false
    if (!(time >= RACE_LAPS * MIN_LAP_MS && time <= now - this.startAt + 500 && best >= MIN_LAP_MS && best <= time)) return false
    entrant.time = time
    entrant.best = best
    this.finishBy ??= now + FINISH_WINDOW_MS
    this.settle(now)
    return true
  }

  leave(key: string, now: number) {
    const entrant = this.entrants.find((e) => e.key === key)
    if (entrant) entrant.goneAt = now
  }

  /** Give a returning racer their place back under their new connection. */
  rejoin(key: string, player: PlayerInfo) {
    const entrant = this.entrants.find((e) => e.key === key)
    if (entrant) Object.assign(entrant, { id: player.id, slot: player.slot, goneAt: undefined })
  }

  /** End the race if nobody is left to wait for. Returns whether it ended. */
  settle(now: number) {
    if (this.phase !== 'racing') return false
    const waiting = this.entrants.some((e) => e.time === undefined && !(e.goneAt !== undefined && now >= e.goneAt + DROP_GRACE_MS))
    if (waiting && now < (this.finishBy ?? Infinity) && now < this.startAt + MAX_RACE_MS) return false
    this.phase = this.entrants.some((e) => e.time !== undefined) ? 'results' : 'lobby'
    return true
  }

  /** When `settle` next needs calling. */
  deadline(now: number) {
    if (this.phase !== 'racing') return
    const drops = this.entrants
      .filter((e) => e.time === undefined && e.goneAt !== undefined)
      .map((e) => e.goneAt! + DROP_GRACE_MS)
      .filter((t) => t > now)
    return Math.min(this.startAt + MAX_RACE_MS, this.finishBy ?? Infinity, ...drops)
  }

  info(hostId: number): RaceInfo {
    return {
      phase: this.phase, map: this.map, hostId, startAt: this.startAt, finishBy: this.finishBy, laps: RACE_LAPS,
      entrants: this.entrants.map(({ id, name, slot, time, best }) => ({ id, name, slot, time, best })),
    }
  }
}
