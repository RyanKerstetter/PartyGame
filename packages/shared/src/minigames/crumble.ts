import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'

// Crumble: everyone starts somewhere random on a floor of tiles. A tile falls a fixed time after anyone first steps on
// it, so nobody can stand still, but anyone can go as slowly as that allows. Step onto a tile that has fallen (or
// stay on one until it does) and you fall: you are held up by whatever is under your middle (`footTiles`, a little
// square, so crossing a corner needs getting near it, not exactly on it). The last one standing wins; the rest by how
// long they lasted.
//
// The netcode is Coin Rush's (server-authoritative movement, input streamed with `seq`, snapshots after ticks, the
// page predicting its own player). The floor goes in each snapshot: which tiles have fallen, and when each one that
// is crumbling was stepped on, so a page can tell when it will fall.

export const CRUMBLE_COLUMNS = 20
export const CRUMBLE_ROWS = 12
export const CRUMBLE_TILE = 40
export const CRUMBLE_WIDTH = CRUMBLE_COLUMNS * CRUMBLE_TILE
export const CRUMBLE_HEIGHT = CRUMBLE_ROWS * CRUMBLE_TILE
export const CRUMBLE_TILES = CRUMBLE_COLUMNS * CRUMBLE_ROWS
// Units a second: a tile crossed in a quarter of a second.
export const CRUMBLE_SPEED = 160
export const CRUMBLE_PLAYER_RADIUS = 12
// What holds a player up is a square this far either way of their middle (a little smaller than their disc): they fall
// only when every tile it is over has fallen, and it starts the fall of every tile it is over. So going across a corner
// between two tiles whose neighbours have gone does not take going exactly through the corner, only within a few units
// of it, while a player on the edge of a tile spends the tile beside it too.
export const CRUMBLE_FOOT = 8
// How long after it is first stepped on a tile falls.
export const CRUMBLE_FALL_MS = 1_000
export const CRUMBLE_COUNTDOWN_MS = 3_000
// However carefully everyone plays, it ends after this much play, and whoever is still standing shares the win.
export const CRUMBLE_MAX_MS = 120_000
// Players start at least this many tiles apart, when there is room.
const SPAWN_GAP = 3

const Direction = z.number().finite().min(-1).max(1)
const Tile = z.number().int().min(0).max(CRUMBLE_TILES - 1)
// Ms since the run started.
const RunTime = z.number().int().nonnegative()

export const crumble = defineMinigame({
  id: 'crumble',
  name: 'Crumble',
  summary: 'Real-time: every tile you step on falls a second later. Fall through and you are out. Last one standing wins.',
  controls: 'Move with WASD or the arrow keys. Keep moving: the tile under you falls a second after it is stepped on.',
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 60,
  protocol: {
    toServer: {
      // As in Coin Rush: set every frame, the newest sent up to 60 times a second, `seq` numbering each change.
      input: message(z.object({ seq: z.number().int().nonnegative(), x: Direction, y: Direction }), delivery.latest(60)),
    },
    toClient: {},
    snapshot: {
      hz: 20,
      schema: z.object({
        // How long the run has been going at this snapshot, which gives the page the server's time it started.
        elapsedMs: RunTime,
        players: z.array(z.object({
          id: z.string(),
          x: z.number(),
          y: z.number(),
          // How far the server has got through this player's inputs (see Coin Rush).
          seq: z.number().int().nonnegative(),
          ms: z.number().int().nonnegative(),
          // When they fell, or null while they are standing.
          fellAt: RunTime.nullable(),
        })),
        // One character a tile, row by row: '1' if it has fallen.
        fallen: z.string().length(CRUMBLE_TILES).regex(/^[01]+$/),
        // The tiles stepped on that have not fallen yet, and when each was first stepped on.
        crumbling: z.array(z.tuple([Tile, RunTime])),
      }),
    },
  },
})

export type Vector = { x: number; y: number }

// The tile under a point: its index, row by row.
export function tileAt(position: Vector): number {
  const column = clamp(Math.floor(position.x / CRUMBLE_TILE), 0, CRUMBLE_COLUMNS - 1)
  const row = clamp(Math.floor(position.y / CRUMBLE_TILE), 0, CRUMBLE_ROWS - 1)
  return row * CRUMBLE_COLUMNS + column
}

// The tiles a player's foot is over: one, or two when it is across an edge between tiles, or four at a corner. The
// tile under their middle is always one of them.
export function footTiles(position: Vector): number[] {
  const firstColumn = clamp(Math.floor((position.x - CRUMBLE_FOOT) / CRUMBLE_TILE), 0, CRUMBLE_COLUMNS - 1)
  const lastColumn = clamp(Math.floor((position.x + CRUMBLE_FOOT) / CRUMBLE_TILE), 0, CRUMBLE_COLUMNS - 1)
  const firstRow = clamp(Math.floor((position.y - CRUMBLE_FOOT) / CRUMBLE_TILE), 0, CRUMBLE_ROWS - 1)
  const lastRow = clamp(Math.floor((position.y + CRUMBLE_FOOT) / CRUMBLE_TILE), 0, CRUMBLE_ROWS - 1)
  const tiles: number[] = []
  for (let row = firstRow; row <= lastRow; row += 1) {
    for (let column = firstColumn; column <= lastColumn; column += 1) tiles.push(row * CRUMBLE_COLUMNS + column)
  }
  return tiles
}

export function tileCenter(tile: number): Vector {
  return {
    x: ((tile % CRUMBLE_COLUMNS) + 0.5) * CRUMBLE_TILE,
    y: (Math.floor(tile / CRUMBLE_COLUMNS) + 0.5) * CRUMBLE_TILE,
  }
}

// Where a player pushing in `direction` is after `ms`: at most full speed, and never off the floor (its edges are
// walls). The server moves players with this, and the page predicts its own with it.
export function stepCrumble(position: Vector, direction: Vector, ms: number): Vector {
  const length = Math.hypot(direction.x, direction.y)
  const scale = length > 1 ? 1 / length : 1
  const distance = (CRUMBLE_SPEED * ms) / 1000
  return {
    x: clamp(position.x + direction.x * scale * distance, CRUMBLE_PLAYER_RADIUS, CRUMBLE_WIDTH - CRUMBLE_PLAYER_RADIUS),
    y: clamp(position.y + direction.y * scale * distance, CRUMBLE_PLAYER_RADIUS, CRUMBLE_HEIGHT - CRUMBLE_PLAYER_RADIUS),
  }
}

// A random tile for each player, off the edge, and apart from the others: SPAWN_GAP tiles if there is room, closer if
// not. Everyone gets a tile of their own whatever `random` says.
export function spawnTiles(count: number, random: () => number): number[] {
  const chosen: number[] = []
  const apart = (tile: number, gap: number): boolean => chosen.every((other) => Math.max(
    Math.abs((tile % CRUMBLE_COLUMNS) - (other % CRUMBLE_COLUMNS)),
    Math.abs(Math.floor(tile / CRUMBLE_COLUMNS) - Math.floor(other / CRUMBLE_COLUMNS)),
  ) >= gap)
  for (let gap = SPAWN_GAP; gap >= 1 && chosen.length < count; gap -= 1) {
    for (let attempt = 0; attempt < 100 && chosen.length < count; attempt += 1) {
      const column = 1 + Math.floor(random() * (CRUMBLE_COLUMNS - 2))
      const row = 1 + Math.floor(random() * (CRUMBLE_ROWS - 2))
      const tile = row * CRUMBLE_COLUMNS + column
      if (apart(tile, gap)) chosen.push(tile)
    }
  }
  for (let tile = 0; chosen.length < count && tile < CRUMBLE_TILES; tile += 1) if (apart(tile, 1)) chosen.push(tile)
  return chosen
}

// Whoever lasted longest wins: still standing at the end beats any fall, and a later fall beats an earlier one.
export function rankCrumble(players: ReadonlyArray<{ playerId: string; fellAt: number | null }>, endedAt: number): Standing[] {
  const standing = players.filter((player) => player.fellAt === null).length
  return rankStandings(players.map(({ playerId, fellAt }) => {
    const lasted = Math.max(0, (fellAt ?? endedAt) - CRUMBLE_COUNTDOWN_MS)
    return {
      playerId,
      // It ends the moment the last but one falls, so whoever is left lasted as long: being left counts for a ms more.
      score: fellAt === null ? lasted + 1 : lasted,
      detail: fellAt !== null
        ? `Fell after ${(lasted / 1000).toFixed(1)} s`
        : standing === 1 && players.length > 1 ? 'Last one standing' : `Standing after ${Math.round(lasted / 1000)} s`,
    }
  }), 'higher')
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
