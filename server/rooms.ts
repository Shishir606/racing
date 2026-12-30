import { randomInt } from 'node:crypto'
import type { Server } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import {
  CODE_ALPHABET, CODE_LENGTH, MAX_PLAYERS, SOCKET_PATH,
  type CarState, type MapId, type PlayerInfo, type ServerMessage,
} from '../shared/protocol.ts'
import { Race } from './race.ts'

interface Player extends PlayerInfo { socket: WebSocket; key: string; loaded?: MapId }
interface Room { code: string; players: Map<number, Player>; race: Race; emptyTimer?: NodeJS.Timeout; raceTimer?: NodeJS.Timeout }

/** Empty rooms linger: a phone drops out while its owner is in another app sending the invite. */
const EMPTY_ROOM_MS = 10 * 60_000
const MAX_ROOMS = 500
const HEARTBEAT_MS = 10_000
/** Connections must enter a room promptly, and may not flood. The game sends about 20 messages a second. */
const JOIN_TIMEOUT_MS = 10_000
const MAX_MESSAGES_PER_SECOND = 60
const MAX_CONNECTIONS = 1000

export function attachRooms(server: Server, { rejectOtherUpgrades = false } = {}) {
  const rooms = new Map<string, Room>()
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 })
  const alive = new WeakSet<WebSocket>()
  let nextId = 1

  server.on('upgrade', (req, socket, head) => {
    if (req.url?.split('?')[0] !== SOCKET_PATH) {
      if (rejectOtherUpgrades) socket.destroy() // in development these belong to Vite
      return
    }
    if (wss.clients.size >= MAX_CONNECTIONS) { socket.destroy(); return }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
  })

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) { ws.terminate(); continue }
      alive.delete(ws)
      ws.ping()
    }
  }, HEARTBEAT_MS)
  server.on('close', () => { clearInterval(heartbeat); wss.close() })

  wss.on('connection', (socket) => {
    let room: Room | undefined
    let me: Player | undefined
    alive.add(socket)
    socket.on('pong', () => alive.add(socket))
    socket.on('error', () => socket.terminate())
    const joinTimer = setTimeout(() => { if (!room) socket.terminate() }, JOIN_TIMEOUT_MS)
    let budget = MAX_MESSAGES_PER_SECOND * 2, refilled = performance.now()

    const enter = (target: Room, name: unknown, rawKey: unknown) => {
      const key = typeof rawKey === 'string' && rawKey.length <= 64 ? rawKey : ''
      // The same tab coming back before we noticed its old connection had died.
      const stale = key && [...target.players.values()].find((p) => p.key === key)
      if (stale) { remove(target, stale); stale.socket.terminate() }
      if (target.players.size >= MAX_PLAYERS) {
        return send(socket, { type: 'error', message: 'That room is full.' })
      }
      clearTimeout(target.emptyTimer)
      const used = new Set([...target.players.values()].map((p) => p.slot))
      let slot = (key && target.race.entrants.find((e) => e.key === key)?.slot) || 0
      if (used.has(slot)) slot = 0
      while (used.has(slot)) slot++
      const others = [...target.players.values()].map(info)
      room = target
      me = { id: nextId++, name: cleanName(name), slot, socket, key }
      room.players.set(me.id, me)
      if (key) room.race.rejoin(key, me)
      send(socket, { type: 'welcome', code: room.code, you: info(me), players: others, race: raceInfo(room), now: performance.now() })
      broadcast(room, { type: 'joined', player: info(me) }, me.id)
      raceChanged(room)
    }

    socket.on('message', (data) => {
      const now = performance.now()
      budget = Math.min(MAX_MESSAGES_PER_SECOND * 2, budget + ((now - refilled) / 1000) * MAX_MESSAGES_PER_SECOND)
      refilled = now
      if (--budget < 0) { socket.terminate(); return }
      let msg: any
      try { msg = JSON.parse(data.toString()) } catch { return }
      if (!msg || typeof msg !== 'object') return

      if (room && me) {
        if (msg.type === 'state' && isCarState(msg.s)) {
          // Positions still arriving from the previous map would put the car somewhere random.
          if (me.loaded === room.race.map) broadcast(room, { type: 'state', id: me.id, s: msg.s }, me.id)
        } else if (msg.type === 'ping') {
          send(socket, { type: 'pong', t: Number(msg.t), now: performance.now() })
        } else if (msg.type === 'start') {
          if (me.id === hostId(room) && room.race.start([...room.players.values()], performance.now())) raceChanged(room)
        } else if (msg.type === 'map') {
          if (me.id === hostId(room) && room.race.choose(msg.map)) raceChanged(room)
        } else if (msg.type === 'loaded') {
          me.loaded = msg.map
        } else if (msg.type === 'finish') {
          if (room.race.finish(me.key, msg.startAt, msg.time, msg.best, performance.now())) raceChanged(room)
        }
        return
      }
      if (msg.type === 'create') {
        if (rooms.size >= MAX_ROOMS) return send(socket, { type: 'error', message: 'The server is full. Try again soon.' })
        const created: Room = { code: newCode(rooms), players: new Map(), race: new Race() }
        rooms.set(created.code, created)
        enter(created, msg.name, msg.key)
      } else if (msg.type === 'join') {
        const found = rooms.get(String(msg.code).toUpperCase())
        if (found) enter(found, msg.name, msg.key)
        else send(socket, { type: 'error', message: 'No room with that code. Check it with your friend.' })
      }
    })

    socket.on('close', () => {
      clearTimeout(joinTimer)
      if (room && me) remove(room, me)
    })
  })

  return {
    /** Tell every player the server is going away, for a clean shutdown. */
    close() { for (const ws of wss.clients) ws.close(1001, 'Server restarting') },
  }

  function remove(room: Room, player: Player) {
    if (!room.players.delete(player.id)) return
    broadcast(room, { type: 'left', id: player.id })
    room.race.leave(player.key, performance.now())
    raceChanged(room)
    if (room.players.size === 0) {
      room.emptyTimer = setTimeout(() => {
        clearTimeout(room.raceTimer)
        rooms.delete(room.code)
      }, EMPTY_ROOM_MS)
      room.emptyTimer.unref()
    }
  }
}

/** Tell everyone the race state and arrange to end the race when its next deadline passes. */
function raceChanged(room: Room) {
  broadcast(room, { type: 'race', race: raceInfo(room) })
  clearTimeout(room.raceTimer)
  const now = performance.now(), deadline = room.race.deadline(now)
  if (deadline === undefined) return
  room.raceTimer = setTimeout(() => {
    room.race.settle(performance.now())
    raceChanged(room)
  }, Math.max(0, deadline - now) + 5)
  room.raceTimer.unref()
}

const hostId = (room: Room) => room.players.keys().next().value ?? 0
const raceInfo = (room: Room) => room.race.info(hostId(room))
const info = ({ id, name, slot }: Player): PlayerInfo => ({ id, name, slot })

function send(socket: WebSocket, msg: ServerMessage) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg))
}

function broadcast(room: Room, msg: ServerMessage, exceptId?: number) {
  const text = JSON.stringify(msg)
  for (const p of room.players.values()) {
    if (p.id === exceptId || p.socket.readyState !== WebSocket.OPEN) continue
    // Skip snapshots for a stalled connection: a fresher one is always on the way.
    if (msg.type === 'state' && p.socket.bufferedAmount > 16_384) continue
    p.socket.send(text)
  }
}

function newCode(rooms: Map<string, Room>) {
  for (;;) {
    let code = ''
    for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
    if (!rooms.has(code)) return code
  }
}

function cleanName(name: unknown) {
  const text = typeof name === 'string' ? name.replace(/\p{C}/gu, '').trim() : ''
  return [...text].slice(0, 14).join('') || 'Racer'
}

function isCarState(s: unknown): s is CarState {
  return Array.isArray(s) && s.length === 9 && s.every((n) => typeof n === 'number' && Number.isFinite(n))
}
