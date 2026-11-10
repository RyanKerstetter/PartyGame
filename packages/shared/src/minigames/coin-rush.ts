import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'

// Coin Rush: the real-time example. Everyone runs around one arena for half a minute picking up coins, and whoever
// has the most at the end wins.
//
// The server decides everything: the pages send which way their player is pushing (a stream: only the newest
// direction matters), the server moves everyone on its tick and sends the whole state as snapshots, and the pages
// draw everyone else a moment behind the newest snapshot, between the two around that moment, so movement is smooth.
// Each page draws its own player where it predicts the server will have it (see the page's prediction.ts), so it
// moves the moment a key is pressed.

export const COIN_RUSH_WIDTH = 800
export const COIN_RUSH_HEIGHT = 480
// Units a second.
export const COIN_RUSH_SPEED = 280
export const COIN_RUSH_PLAYER_RADIUS = 18
export const COIN_RUSH_COIN_RADIUS = 10
// Coins on the ground at once: one that is picked up is put down somewhere else.
export const COIN_RUSH_COINS = 5
export const COIN_RUSH_COUNTDOWN_MS = 3_000
export const COIN_RUSH_DURATION_MS = 30_000

const Direction = z.number().finite().min(-1).max(1)

export const coinRush = defineMinigame({
  id: 'coin-rush',
  name: 'Coin Rush',
  summary: 'Real-time: run around the arena and grab the most coins in 30 seconds.',
  controls: 'Move with WASD or the arrow keys.',
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 60,
  protocol: {
    toServer: {
      // The page sets it every frame and the newest goes up to 60 times a second, so a lost one is soon made up for
      // and a turn reaches the server within a frame or so. `seq` numbers each change of direction, for prediction.
      input: message(z.object({ seq: z.number().int().nonnegative(), x: Direction, y: Direction }), delivery.latest(60)),
    },
    toClient: {},
    snapshot: {
      hz: 20,
      schema: z.object({
        countdownMs: z.number().int().nonnegative(),
        timeLeftMs: z.number().int().nonnegative(),
        players: z.array(z.object({
          id: z.string(),
          x: z.number(),
          y: z.number(),
          score: z.number().int(),
          // How far the server has got through this player's inputs: the newest it has (its `seq`), and for how many
          // ms of play it has moved them by it. Their page predicts on from here.
          seq: z.number().int().nonnegative(),
          ms: z.number().int().nonnegative(),
        })),
        coins: z.array(z.object({ id: z.number().int(), x: z.number(), y: z.number() })),
      }),
    },
  },
})

export type Vector = { x: number; y: number }

// Where a player pushing in `direction` is after `dtMs`: at most full speed (a longer push is cut down to one), and
// never off the arena.
export function stepPlayer(position: Vector, direction: Vector, dtMs: number): Vector {
  const length = Math.hypot(direction.x, direction.y)
  const scale = length > 1 ? 1 / length : 1
  const distance = (COIN_RUSH_SPEED * dtMs) / 1000
  return {
    x: clamp(position.x + direction.x * scale * distance, COIN_RUSH_PLAYER_RADIUS, COIN_RUSH_WIDTH - COIN_RUSH_PLAYER_RADIUS),
    y: clamp(position.y + direction.y * scale * distance, COIN_RUSH_PLAYER_RADIUS, COIN_RUSH_HEIGHT - COIN_RUSH_PLAYER_RADIUS),
  }
}

export function touchesCoin(player: Vector, coin: Vector): boolean {
  return Math.hypot(player.x - coin.x, player.y - coin.y) <= COIN_RUSH_PLAYER_RADIUS + COIN_RUSH_COIN_RADIUS
}

// Where everyone starts: evenly round the middle of the arena.
export function startPositions(count: number): Vector[] {
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / Math.max(1, count)) * Math.PI * 2 - Math.PI / 2
    return {
      x: COIN_RUSH_WIDTH / 2 + Math.cos(angle) * COIN_RUSH_HEIGHT * 0.3,
      y: COIN_RUSH_HEIGHT / 2 + Math.sin(angle) * COIN_RUSH_HEIGHT * 0.3,
    }
  })
}

export function rankCoins(scores: ReadonlyArray<{ playerId: string; score: number }>): Standing[] {
  return rankStandings(scores.map(({ playerId, score }) => ({
    playerId,
    score,
    detail: `${score} coin${score === 1 ? '' : 's'}`,
  })), 'higher')
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
