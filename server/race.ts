import { MAP_IDS, type MapId, type PlayerInfo, type RaceEntrant, type RaceInfo } from '../shared/protocol.ts'

/** Long enough for everyone to hear about the start and see 3, 2, 1. */
export const COUNTDOWN_MS = 4000
/** A dropped racer can rejoin within this time before the race stops waiting for them. */
export const DROP_GRACE_MS = 8000

interface Rules {
  laps: number
  /** Faster than the car can physically lap; rejects nonsense times. */
  minLapMs: number
  /** Once somebody finishes, the rest have this long to cross the line. */
  finishWindowMs: number
  maxRaceMs: number
}
const SHORT: Rules = { laps: 3, minLapMs: 15_000, finishWindowMs: 30_000, maxRaceMs: 5 * 60_000 }
export const RULES: Record<MapId, Rules> = {
  hills: SHORT, canyon: SHORT, peak: SHORT, city: SHORT,
  eifel: { laps: 2, minLapMs: 80_000, finishWindowMs: 60_000, maxRaceMs: 10 * 60_000 },
}

interface Entrant extends RaceEntrant { key: string; goneAt?: number }

/** One room's race. Holds no timers: callers pass the time in and call `settle` at `deadline`. */
export class Race {
  phase: RaceInfo['phase'] = 'lobby'
  map: MapId = MAP_IDS[0]
  startAt = 0
  finishBy?: number
  entrants: Entrant[] = []

  private get rules() { return RULES[this.map] }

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
    const { laps, minLapMs, finishWindowMs } = this.rules
    if (!(time >= laps * minLapMs && time <= now - this.startAt + 500 && best >= minLapMs && best <= time)) return false
    entrant.time = time
    entrant.best = best
    this.finishBy ??= now + finishWindowMs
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
    if (waiting && now < (this.finishBy ?? Infinity) && now < this.startAt + this.rules.maxRaceMs) return false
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
    return Math.min(this.startAt + this.rules.maxRaceMs, this.finishBy ?? Infinity, ...drops)
  }

  info(hostId: number): RaceInfo {
    return {
      phase: this.phase, map: this.map, hostId, startAt: this.startAt, finishBy: this.finishBy, laps: this.rules.laps,
      entrants: this.entrants.map(({ id, name, slot, time, best }) => ({ id, name, slot, time, best })),
    }
  }
}
