export const MAX_PLAYERS = 8
export const SOCKET_PATH = '/ws'
export const CODE_LENGTH = 4
/** No vowels or look-alikes, so codes are easy to read out and never spell words. */
export const CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ'

export const MAP_IDS = ['hills', 'canyon', 'peak', 'city', 'eifel'] as const
export type MapId = (typeof MAP_IDS)[number]

/** One car snapshot: [senderTimeMs, x, z, heading, vx, vz, steer, drifting, raceDistanceInLaps] */
export type CarState = [number, number, number, number, number, number, number, 0 | 1, number]

export interface PlayerInfo {
  id: number
  name: string
  /** Grid position and car colour, unique within a room. */
  slot: number
}

export interface RaceEntrant extends PlayerInfo {
  /** Finishing time and best lap in ms, once across the line. */
  time?: number
  best?: number
}

export interface RaceInfo {
  phase: 'lobby' | 'racing' | 'results'
  map: MapId
  /** The player who may start a race: whoever has been in the room longest. */
  hostId: number
  /** Server clock time of "GO". Also identifies the race. */
  startAt: number
  /** Server clock time when stragglers are cut off, set by the first finisher. */
  finishBy?: number
  laps: number
  entrants: RaceEntrant[]
}

/** `key` is a private per-tab secret that lets a dropped player reclaim their place in a race. */
export type ClientMessage =
  | { type: 'create'; name: string; key: string }
  | { type: 'join'; name: string; key: string; code: string }
  | { type: 'start' }
  /** The host picks the map, between races. */
  | { type: 'map'; map: MapId }
  /** This player now has the map on screen; the server drops their positions until then. */
  | { type: 'loaded'; map: MapId }
  | { type: 'finish'; startAt: number; time: number; best: number }
  | { type: 'ping'; t: number }
  | { type: 'state'; s: CarState }

export type ServerMessage =
  | { type: 'welcome'; code: string; you: PlayerInfo; players: PlayerInfo[]; race: RaceInfo; now: number }
  | { type: 'race'; race: RaceInfo }
  | { type: 'pong'; t: number; now: number }
  | { type: 'joined'; player: PlayerInfo }
  | { type: 'left'; id: number }
  | { type: 'state'; id: number; s: CarState }
  | { type: 'error'; message: string }
