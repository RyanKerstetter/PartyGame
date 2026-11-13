import type { PublicJukebox } from './jukebox.js'
import type { RunResults } from './minigame.js'
import type { SessionPhase } from './protocol.js'

// What the lobby server tells a page about a lobby, and what the page reads. They are one type here so the two cannot
// drift apart.

export const LOBBY_CODE_LENGTH = 6
export const NAME_MAX_LENGTH = 24
export const CHAT_MAX_LENGTH = 500

// Every player has a colour of their own, which every minigame draws them in. There is one for each player a full
// lobby holds.
export type PlayerColor = { id: number; name: string; hex: string }
export const PLAYER_COLORS: readonly PlayerColor[] = [
  { id: 0, name: 'Red', hex: '#e5484d' },
  { id: 1, name: 'Blue', hex: '#3e8ef7' },
  { id: 2, name: 'Green', hex: '#30a46c' },
  { id: 3, name: 'Yellow', hex: '#f5c518' },
  { id: 4, name: 'Purple', hex: '#8e4ec6' },
  { id: 5, name: 'Orange', hex: '#f76b15' },
  { id: 6, name: 'Teal', hex: '#12a594' },
  { id: 7, name: 'Pink', hex: '#e93d82' },
]
export const LOBBY_MAX_PLAYERS = PLAYER_COLORS.length

export function isColorId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < PLAYER_COLORS.length
}

export function getColor(id: number): PlayerColor {
  return PLAYER_COLORS[id] ?? PLAYER_COLORS[0]
}

// The first colour nobody has, for someone joining. There is always one while the lobby has room.
export function freeColor(taken: Iterable<number>): number | undefined {
  const used = new Set(taken)
  return PLAYER_COLORS.find((color) => !used.has(color.id))?.id
}

export type ChatMessage = {
  id: number
  playerId: string
  name: string
  text: string
}

export type PublicPlayer = {
  id: string
  name: string
  color: number
}

// Where the lobby's party is: in the lobby (`idle`), choosing a minigame, or loading, playing or looking at the
// results of one. The page in a party hears this as it happens over its game connection; this copy is for the
// polling that brings the page there.
export type PublicSession = {
  phase: SessionPhase
  minigameId?: string
  // Who is in the minigame that is loading, playing or showing its results.
  participantIds: string[]
}

export type PublicLobby = {
  code: string
  players: PublicPlayer[]
  leaderId: string
  messages: ChatMessage[]
  maxPlayers: number
  session: PublicSession
  // The songs playing and queued for the whole lobby, in the lobby and in a party alike.
  jukebox: PublicJukebox
  // How the last minigame ended, kept so players back in the lobby can see it.
  lastResults?: RunResults
}
