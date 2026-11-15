import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'

// Coin Rush: the real-time example. Everyone slides around one sheet of ice for half a minute picking up coins, and
// whoever has the most at the end wins. The ice is very slippery: keys push (a little at a time) rather than steer, so
// a player glides on after they let go and has to push against it to stop or turn, and players bounce off the walls
// and off each other.
//
// The server decides everything: the pages send which way their player is pushing (a stream: only the newest
// direction matters), the server moves everyone on its tick and sends the whole state as snapshots, and the pages
// draw everyone else a moment behind the newest snapshot, between the two around that moment, so movement is smooth.
// Each page draws its own player where it predicts the server will have it (see the page's prediction.ts), so it
// moves the moment a key is pressed.

export const COIN_RUSH_WIDTH = 800
export const COIN_RUSH_HEIGHT = 480
// The ice. Pushing speeds a player up by COIN_RUSH_ACCEL units a second each second, and the ice slows them by a
// fraction COIN_RUSH_FRICTION of their speed each second (so it is gentle: a player at full speed who lets go glides
// on for some 470 units, over half the arena). Pushing for long enough gets to ACCEL / FRICTION, the top speed.
export const COIN_RUSH_ACCEL = 300
export const COIN_RUSH_FRICTION = 0.8
export const COIN_RUSH_TOP_SPEED = COIN_RUSH_ACCEL / COIN_RUSH_FRICTION
// How much of its speed a player keeps, turned back, off a wall (a slower one than that stops dead) and off another
// player (along the line between them: the other player takes the rest, as billiard balls do, less this much lost).
export const COIN_RUSH_WALL_BOUNCE = 0.55
export const COIN_RUSH_BOUNCE = 0.9
// Nothing goes faster than this, however they are knocked about.
export const COIN_RUSH_MAX_SPEED = 620
// The slowest speed against a wall that bounces; slower is stopped.
const WALL_BOUNCE_MIN = 25
export const COIN_RUSH_PLAYER_RADIUS = 18
export const COIN_RUSH_COIN_RADIUS = 13
// Coins on the ground at once: one that is picked up is put down somewhere else.
export const COIN_RUSH_COINS = 5
export const COIN_RUSH_COUNTDOWN_MS = 3_000
export const COIN_RUSH_DURATION_MS = 30_000

const Direction = z.number().finite().min(-1).max(1)

export const coinRush = defineMinigame({
  id: 'coin-rush',
  name: 'Coin Rush',
  summary: 'Real-time: slide around on ice, bouncing off walls and each other, and grab the most coins in 30 seconds.',
  controls: 'Push with WASD or the arrow keys. The ice is slippery: you keep sliding, so push the other way to stop or turn. You bounce off the walls and other players.',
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
          // How fast they are going (units a second), which a player on ice carries on with.
          vx: z.number(),
          vy: z.number(),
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
// A player on the ice: where they are and how fast they are going.
export type Body = { x: number; y: number; vx: number; vy: number }

// One axis of a player pushing with `push` (-1 to 1) for `dt` seconds from `position` going `velocity`: pushing heads for
// a top speed of `push * TOP_SPEED` and the ice slows the rest, so the speed is that plus what is left of the
// difference, and how far they went follows from that. Worked out exactly, so a step is the same however it is cut up.
function slide(position: number, velocity: number, push: number, dt: number): [number, number] {
  const target = push * COIN_RUSH_TOP_SPEED
  const left = Math.exp(-COIN_RUSH_FRICTION * dt)
  return [
    position + target * dt + ((velocity - target) * (1 - left)) / COIN_RUSH_FRICTION,
    target + (velocity - target) * left,
  ]
}

// Where a player pushing in `direction` (at most full push: a longer one is cut down to one) is after `dtMs`, and how
// fast they are going: on ice, so they carry on when they let go. The walls of the arena bounce them. The server moves
// everyone with this, and the page predicts its own player with it.
export function stepPlayer(body: Body, direction: Vector, dtMs: number): Body {
  const length = Math.hypot(direction.x, direction.y)
  const scale = length > 1 ? 1 / length : 1
  const dt = Math.max(0, dtMs) / 1000
  let [x, vx] = slide(body.x, body.vx, direction.x * scale, dt)
  let [y, vy] = slide(body.y, body.vy, direction.y * scale, dt)
  const minX = COIN_RUSH_PLAYER_RADIUS
  const maxX = COIN_RUSH_WIDTH - COIN_RUSH_PLAYER_RADIUS
  const minY = COIN_RUSH_PLAYER_RADIUS
  const maxY = COIN_RUSH_HEIGHT - COIN_RUSH_PLAYER_RADIUS
  if (x < minX || x > maxX) {
    vx = Math.abs(vx) > WALL_BOUNCE_MIN ? -vx * COIN_RUSH_WALL_BOUNCE : 0
    x = clamp(x, minX, maxX)
  }
  if (y < minY || y > maxY) {
    vy = Math.abs(vy) > WALL_BOUNCE_MIN ? -vy * COIN_RUSH_WALL_BOUNCE : 0
    y = clamp(y, minY, maxY)
  }
  return { x, y, vx, vy }
}

// Two players that overlap are pushed apart (half each, along the line between them) and, if they are moving at each
// other, bounce: the speed along that line is swapped between them (they weigh the same), less what COIN_RUSH_BOUNCE
// loses. A glancing blow changes only the part of the speed along the line. Neither goes outside the arena. Returns
// the two as they are after, or the same two if they are not touching. The server does this each tick after it has
// moved everyone: a page does not predict it, and eases in what the snapshots then say.
export function collide(a: Body, b: Body): [Body, Body] {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const apart = Math.hypot(dx, dy)
  const touching = COIN_RUSH_PLAYER_RADIUS * 2
  if (apart >= touching) return [a, b]
  // On top of each other exactly: any line will do.
  const nx = apart > 1e-9 ? dx / apart : 1
  const ny = apart > 1e-9 ? dy / apart : 0
  const push = (touching - apart) / 2
  const first = { ...a, x: clamp(a.x - nx * push, COIN_RUSH_PLAYER_RADIUS, COIN_RUSH_WIDTH - COIN_RUSH_PLAYER_RADIUS), y: clamp(a.y - ny * push, COIN_RUSH_PLAYER_RADIUS, COIN_RUSH_HEIGHT - COIN_RUSH_PLAYER_RADIUS) }
  const second = { ...b, x: clamp(b.x + nx * push, COIN_RUSH_PLAYER_RADIUS, COIN_RUSH_WIDTH - COIN_RUSH_PLAYER_RADIUS), y: clamp(b.y + ny * push, COIN_RUSH_PLAYER_RADIUS, COIN_RUSH_HEIGHT - COIN_RUSH_PLAYER_RADIUS) }
  // How fast the second goes at the first along the line (below 0 when they are coming together).
  const closing = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny
  if (closing < 0) {
    const impulse = (-(1 + COIN_RUSH_BOUNCE) * closing) / 2
    first.vx -= impulse * nx
    first.vy -= impulse * ny
    second.vx += impulse * nx
    second.vy += impulse * ny
    capSpeed(first)
    capSpeed(second)
  }
  return [first, second]
}

// Nothing is knocked faster than COIN_RUSH_MAX_SPEED.
function capSpeed(body: Body): void {
  const speed = Math.hypot(body.vx, body.vy)
  if (speed <= COIN_RUSH_MAX_SPEED) return
  body.vx *= COIN_RUSH_MAX_SPEED / speed
  body.vy *= COIN_RUSH_MAX_SPEED / speed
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
