import { SOCKET_PATH, type CarState, type ClientMessage, type PlayerInfo, type RaceInfo, type ServerMessage } from '../shared/protocol.ts'
import { wrapAngle } from './track.ts'

export interface RoomEvents {
  welcome(code: string, you: PlayerInfo, others: PlayerInfo[], race: RaceInfo): void
  joined(player: PlayerInfo): void
  race(race: RaceInfo): void
  left(id: number): void
  state(id: number, s: CarState): void
  error(message: string): void
  connection(online: boolean): void
}

const SEND_INTERVAL = 50
const PARKED_INTERVAL = 500
const RETRY_MS = 1500

export class Connection {
  private socket?: WebSocket
  private code?: string
  private name = ''
  private lastSent = 0
  /** Identifies this tab to the server so a dropped connection can reclaim its race. */
  private readonly key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
  /** Recent round trips; the quickest gives the best estimate of the server's clock. */
  private readonly trips: { rtt: number; offset: number }[] = []
  private clockOffset = 0
  private pingTimer = 0
  private readonly events: RoomEvents

  private lastHeard = 0

  constructor(events: RoomEvents) {
    this.events = events
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.wake() })
  }

  /** Phones freeze background pages, which often kills the connection without saying so. */
  private wake() {
    const { socket, code } = this
    if (!code || socket?.readyState === WebSocket.CONNECTING) return
    const rejoin = () => {
      this.events.connection(false)
      this.open({ type: 'join', name: this.name, code, key: this.key })
    }
    if (socket?.readyState !== WebSocket.OPEN) return rejoin()
    this.trips.length = 0 // the page's clock may have stopped while it was frozen
    this.syncClock(0)
    const asked = performance.now()
    setTimeout(() => { if (socket === this.socket && this.lastHeard < asked) rejoin() }, 2500)
  }

  enter(name: string, code?: string) {
    this.name = name
    this.code = undefined
    this.open(code ? { type: 'join', name, code, key: this.key } : { type: 'create', name, key: this.key })
  }

  private open(hello: ClientMessage) {
    this.socket?.close()
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${SOCKET_PATH}`)
    this.socket = socket
    socket.onopen = () => socket.send(JSON.stringify(hello))
    socket.onmessage = (e) => { if (socket === this.socket) this.receive(JSON.parse(e.data)) }
    socket.onclose = () => {
      if (socket !== this.socket) return
      clearTimeout(this.pingTimer)
      if (!this.code) return this.events.error('Could not reach the game server.')
      this.events.connection(false)
      const code = this.code
      setTimeout(() => { if (socket === this.socket) this.open({ type: 'join', name: this.name, code, key: this.key }) }, RETRY_MS)
    }
  }

  private receive(msg: ServerMessage) {
    this.lastHeard = performance.now()
    if (msg.type === 'welcome') {
      this.code = msg.code
      this.events.connection(true)
      this.trips.length = 0
      this.clockOffset = msg.now - performance.now()
      this.syncClock(0)
      this.events.welcome(msg.code, msg.you, msg.players, msg.race)
    } else if (msg.type === 'race') this.events.race(msg.race)
    else if (msg.type === 'pong') {
      const now = performance.now(), rtt = now - msg.t
      this.trips.push({ rtt, offset: msg.now + rtt / 2 - now })
      if (this.trips.length > 10) this.trips.shift()
      this.clockOffset = this.trips.reduce((a, b) => (b.rtt < a.rtt ? b : a)).offset
    } else if (msg.type === 'joined') this.events.joined(msg.player)
    else if (msg.type === 'left') this.events.left(msg.id)
    else if (msg.type === 'state') this.events.state(msg.id, msg.s)
    else {
      this.code = undefined
      const socket = this.socket
      this.socket = undefined
      socket?.close()
      this.events.error(msg.message)
    }
  }

  /** A burst of pings on joining, then an occasional one to follow clock drift. */
  private syncClock(sent: number) {
    clearTimeout(this.pingTimer)
    this.post({ type: 'ping', t: performance.now() })
    this.pingTimer = window.setTimeout(() => this.syncClock(sent + 1), sent < 6 ? 150 : 5000)
  }

  /** Convert a server clock time to this page's `performance.now()` clock. */
  toLocal(serverTime: number) { return serverTime - this.clockOffset }

  post(msg: ClientMessage) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(msg))
  }

  send(now: number, parked: boolean, state: () => CarState) {
    if (now - this.lastSent < (parked ? PARKED_INTERVAL : SEND_INTERVAL) || !this.code || this.socket?.readyState !== WebSocket.OPEN) return
    // Hold a steady cadence instead of drifting with the frame rate.
    this.lastSent = now - this.lastSent > SEND_INTERVAL * 2 ? now : this.lastSent + SEND_INTERVAL
    this.post({ type: 'state', s: state() })
  }
}

export interface RemotePose { x: number; z: number; heading: number; vx: number; vz: number; steer: number; drifting: boolean; distance: number }

/** How far behind live other cars are drawn, so a late packet never causes a stutter. */
const DELAY = 110
const MAX_EXTRAPOLATE = 0.18

/** Buffers another player's snapshots and plays them back smoothly on their own timeline. */
export class RemoteTimeline {
  private readonly buffer: CarState[] = []
  /** Smallest seen (arrival - sent) gap: clock difference plus the best-case network delay. */
  private offset = Infinity
  /** The offset playback actually uses; it eases toward `offset` so cars never jump. */
  private playing = Infinity
  private lastSample = 0

  push(s: CarState, now: number) {
    const last = this.buffer.at(-1)
    if (last && s[0] <= last[0]) return
    const gap = now - s[0]
    // Track the fastest packets, relaxing slowly in case the route gets slower.
    this.offset = gap < this.offset ? gap : this.offset + Math.min(2, (gap - this.offset) * 0.02)
    this.buffer.push(s)
    if (this.buffer.length > 40) this.buffer.shift()
  }

  sample(now: number): RemotePose | undefined {
    const b = this.buffer
    if (!b.length) return
    const drift = this.offset - this.playing
    const limit = (now - this.lastSample) * 0.05 // play at most 5% fast or slow while catching up
    this.lastSample = now
    if (!(Math.abs(drift) < 400)) this.playing = this.offset
    else this.playing += Math.max(-limit, Math.min(limit, drift))
    const t = now - this.playing - DELAY
    let i = b.length - 1
    while (i > 0 && b[i][0] > t) i--
    const a = b[i], n = b[i + 1]
    if (!n || t <= a[0]) {
      const ahead = Math.min(MAX_EXTRAPOLATE, Math.max(0, (t - a[0]) / 1000))
      return pose(a, a[1] + a[4] * ahead, a[2] + a[5] * ahead, a[3])
    }
    const span = (n[0] - a[0]) / 1000, f = (t - a[0]) / (n[0] - a[0])
    // A respawn or a long gap: jump rather than sweeping the car across the map.
    if (Math.hypot(n[1] - a[1], n[2] - a[2]) > 12 + 90 * span || span > 1) return f < 0.5 ? pose(a, a[1], a[2], a[3]) : pose(n, n[1], n[2], n[3])
    // Hermite curve through both positions, matching both velocities.
    const f2 = f * f, f3 = f2 * f
    const curve = (p0: number, v0: number, p1: number, v1: number) =>
      (2 * f3 - 3 * f2 + 1) * p0 + (f3 - 2 * f2 + f) * span * v0 + (3 * f2 - 2 * f3) * p1 + (f3 - f2) * span * v1
    const mix = (k: number) => a[k] + (n[k] - a[k]) * f
    return {
      x: curve(a[1], a[4], n[1], n[4]), z: curve(a[2], a[5], n[2], n[5]),
      heading: a[3] + wrapAngle(n[3] - a[3]) * f,
      vx: mix(4), vz: mix(5), steer: mix(6), drifting: a[7] === 1, distance: mix(8),
    }
  }
}

function pose(s: CarState, x: number, z: number, heading: number): RemotePose {
  return { x, z, heading, vx: s[4], vz: s[5], steer: s[6], drifting: s[7] === 1, distance: s[8] }
}
