import { z } from 'zod'
import { BracketSchema } from '../bracket.js'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message } from '../minigame.js'

// Slingshot: a knockout tournament of one-against-one matches on a table split by a wall with a gap in the middle.
// Each player has an elastic band across their end of the table. They grab a puck on their side (which loads it
// into the band), pull it back, and let go to shoot it, aiming for the gap. A puck through the gap is the other
// player's problem. Whoever has had no pucks on their side for half a second wins the match.
//
// The server runs the physics. A page's own pull is its own (only where the puck is held is sent, so others see it),
// and its shot flies on the page from the moment it is let go: the shot says when that was, and the server moves the
// puck on by the time it took to arrive, so both agree where it is. Pages draw pucks where they are now, moved on
// from the newest snapshot, rather than a moment behind: they are what everyone is aiming at.

// ---------------------------------------------------------------------------- the table

export const SLING_WIDTH = 900
export const SLING_HEIGHT = 480
export const SLING_MIDDLE = SLING_WIDTH / 2
export const SLING_WALL = 14
// The gap in the middle wall, centred on the table.
export const SLING_GAP = 60
export const SLING_GAP_TOP = (SLING_HEIGHT - SLING_GAP) / 2
export const SLING_GAP_BOTTOM = SLING_GAP_TOP + SLING_GAP
export const SLING_PUCK_RADIUS = 15
export const SLING_PUCKS_PER_SIDE = 4
// How far each band is from its end of the table. A puck is held between the band and the end.
export const SLING_BAND = 80

// ---------------------------------------------------------------------------- the feel

// Shot speed (units a second) for each unit a puck is pulled back behind its band, and the most there is.
export const SLING_POWER = 23
export const SLING_MAX_SPEED = 1_500
// A pull shorter than this puts the puck down without shooting it.
export const SLING_MIN_PULL = 4
// How quickly pucks slow down (a speed is multiplied by e^-FRICTION each second), and when they stop.
const FRICTION = 1.1
const STOP_SPEED = 8
// How much speed is kept bouncing off a cushion, the middle wall, and another puck.
const CUSHION_BOUNCE = 0.8
const WALL_BOUNCE = 0.75
const PUCK_BOUNCE = 0.9
// No puck moves further than this in one step of the physics, so none can pass through the middle wall.
const MAX_STEP = 6

// ---------------------------------------------------------------------------- the tournament

export const SLING_BRACKET_MS = 6_000
export const SLING_COUNTDOWN_MS = 3_000
export const SLING_MATCH_MS = 90_000
// If it is level at the end of a match, the next puck across wins it. If none goes across in this long, a coin does.
export const SLING_OVERTIME_MS = 30_000
// A side has to stay empty this long to win: a puck still in the gap can come back.
export const SLING_CLEAR_MS = 500
// How long a round's results are shown before the bracket.
export const SLING_RESULT_MS = 2_500
// A shot is moved on by the time it took to reach the server, up to this long.
export const SLING_MAX_CATCH_UP_MS = 200

export type Side = 0 | 1
export type Puck = { x: number; y: number; vx: number; vy: number }

const RunTime = z.number().int().nonnegative()
const PuckIndex = z.number().int().min(0).max(SLING_PUCKS_PER_SIDE * 2 - 1)
const Coordinate = z.number().finite().min(-100).max(SLING_WIDTH + 100)
// Which grab of the player's this is. A page numbers its grabs, so the server can tell a late message about one that
// has ended from one about the one going on.
const Grab = z.number().int().positive()

export const slingshot = defineMinigame({
  id: 'slingshot',
  name: 'Slingshot',
  summary: 'Real-time knockout tournament: sling your pucks through the gap until your side is empty.',
  controls: 'Grab one of your pucks, pull it back against the band and let go to shoot. Clear your side to win the match.',
  minPlayers: 2,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 60,
  protocol: {
    toServer: {
      // Where a held puck is, as the player drags it: a stream, so only the newest matters.
      hold: message(z.object({ grab: Grab, puck: PuckIndex, x: Coordinate, y: Coordinate }), delivery.latest(30)),
      // The puck let go, where, and when (ms into the run, by the page's estimate of the server's clock). It must
      // arrive, once.
      shoot: message(z.object({ grab: Grab, puck: PuckIndex, x: Coordinate, y: Coordinate, at: RunTime }), delivery.acked),
    },
    toClient: {
      // The tournament so far and what is on: sent when it changes. Acknowledged messages can arrive out of order,
      // so `version` says which is newest.
      bracket: message(z.object({
        version: z.number().int().nonnegative(),
        bracket: BracketSchema,
        phase: z.enum(['bracket', 'playing', 'done']),
        // When this phase started, and (while playing) when play starts after the countdown. Ms into the run.
        phaseFrom: RunTime,
        playFrom: RunTime,
      }), delivery.acked),
    },
    snapshot: {
      hz: 30,
      schema: z.object({
        // How long the run has been going, which gives the page the server's time it started.
        elapsedMs: RunTime,
        // The matches of the round on, by their slot in it.
        matches: z.array(z.object({
          slot: z.number().int().nonnegative(),
          // Every puck: x, y, and its velocity (units a second).
          pucks: z.array(z.tuple([z.number(), z.number(), z.number(), z.number()])),
          // For each side (0 the first player, on the left; 1 the second): the puck they hold, or -1.
          held: z.tuple([z.number().int().min(-1), z.number().int().min(-1)]),
          // For each side: the last grab the server has finished with (let go, or turned down).
          ended: z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]),
          overtime: z.boolean(),
          winner: z.string().nullable(),
        })),
      }),
    },
  },
})

// ---------------------------------------------------------------------------- where things are

export function sideOf(x: number): Side {
  return x < SLING_MIDDLE ? 0 : 1
}

// The x of a side's band.
export function bandX(side: Side): number {
  return side === 0 ? SLING_BAND : SLING_WIDTH - SLING_BAND
}

// Where a held puck can be: between its side's band and end, on the table.
export function clampToPull(side: Side, x: number, y: number): { x: number; y: number } {
  const [min, max] = side === 0
    ? [SLING_PUCK_RADIUS, bandX(0)]
    : [bandX(1), SLING_WIDTH - SLING_PUCK_RADIUS]
  return { x: clamp(x, min, max), y: clamp(y, SLING_PUCK_RADIUS, SLING_HEIGHT - SLING_PUCK_RADIUS) }
}

// How far behind its band a puck at `x` is pulled.
export function pullDepth(side: Side, x: number): number {
  return Math.max(0, side === 0 ? bandX(0) - x : x - bandX(1))
}

// The shot from letting go of a puck at (x, y): as fast as it is pulled back deep, and along the line between the
// band's two halves as they would pull it (their ends are the table's corners), so pulling to one side angles it.
export function launchVelocity(side: Side, x: number, y: number): { vx: number; vy: number } {
  const depth = pullDepth(side, x)
  if (depth < SLING_MIN_PULL) return { vx: 0, vy: 0 }
  const band = bandX(side)
  const toTop = unit(band - x, -y)
  const toBottom = unit(band - x, SLING_HEIGHT - y)
  const direction = unit(toTop.x + toBottom.x, toTop.y + toBottom.y)
  const speed = Math.min(SLING_MAX_SPEED, depth * SLING_POWER)
  return { vx: direction.x * speed, vy: direction.y * speed }
}

// Where the pucks start: a column on each side, clear of the middle so a straight shot has a way through.
export function startingPucks(): Puck[] {
  const pucks: Puck[] = []
  for (const side of [0, 1] as const) {
    for (let index = 0; index < SLING_PUCKS_PER_SIDE; index += 1) {
      pucks.push({
        x: side === 0 ? SLING_MIDDLE * 0.55 : SLING_WIDTH - SLING_MIDDLE * 0.55,
        y: (SLING_HEIGHT * (index + 0.5)) / SLING_PUCKS_PER_SIDE,
        vx: 0,
        vy: 0,
      })
    }
  }
  return pucks
}

// How many pucks are on each side (a held puck is on its holder's).
export function puckCounts(pucks: readonly Puck[]): [number, number] {
  const counts: [number, number] = [0, 0]
  for (const puck of pucks) counts[sideOf(puck.x)] += 1
  return counts
}

// ---------------------------------------------------------------------------- physics

// Moves every puck on by `ms`, except held ones, which stay where they are held and which nothing hits. Pucks slow
// down, bounce off the cushions round the table and the middle wall, and off each other.
export function stepPucks(pucks: Puck[], held: ReadonlySet<number>, ms: number): void {
  let fastest = 0
  pucks.forEach((puck, index) => {
    if (!held.has(index)) fastest = Math.max(fastest, Math.hypot(puck.vx, puck.vy))
  })
  const steps = Math.min(100, Math.max(1, Math.ceil((fastest * ms) / 1000 / MAX_STEP)))
  const stepMs = ms / steps
  for (let step = 0; step < steps; step += 1) {
    pucks.forEach((puck, index) => {
      if (!held.has(index)) movePuck(puck, stepMs)
    })
    for (let a = 0; a < pucks.length; a += 1) {
      if (held.has(a)) continue
      for (let b = a + 1; b < pucks.length; b += 1) if (!held.has(b)) collidePucks(pucks[a], pucks[b])
    }
  }
}

// One puck on its own moved on by `ms`, as if nothing else were on the table: how a page draws a puck between
// snapshots, and flies its own shot until the server has it.
export function advancePuck(puck: Puck, ms: number): Puck {
  const moved = { ...puck }
  if (ms <= 0) return moved
  // A puck slows as it goes, so this is the most it can travel: in steps short enough not to pass through the wall.
  const distance = (Math.hypot(puck.vx, puck.vy) / FRICTION) * (1 - Math.exp((-FRICTION * ms) / 1000))
  const steps = Math.min(1_000, Math.max(1, Math.ceil(distance / MAX_STEP)))
  for (let step = 0; step < steps && (moved.vx !== 0 || moved.vy !== 0); step += 1) movePuck(moved, ms / steps)
  return moved
}

function movePuck(puck: Puck, ms: number): void {
  if (puck.vx === 0 && puck.vy === 0) return
  // Exactly how far it goes in `ms` slowing all the way, so how long the steps are does not change where it ends up.
  const keep = Math.exp((-FRICTION * ms) / 1000)
  const travel = (1 - keep) / FRICTION
  puck.x += puck.vx * travel
  puck.y += puck.vy * travel
  puck.vx *= keep
  puck.vy *= keep
  if (Math.hypot(puck.vx, puck.vy) < STOP_SPEED) {
    puck.vx = 0
    puck.vy = 0
  }
  bounceOffCushions(puck)
  bounceOffWall(puck)
}

function bounceOffCushions(puck: Puck): void {
  const r = SLING_PUCK_RADIUS
  if (puck.x < r) {
    puck.x = r
    if (puck.vx < 0) puck.vx = -puck.vx * CUSHION_BOUNCE
  } else if (puck.x > SLING_WIDTH - r) {
    puck.x = SLING_WIDTH - r
    if (puck.vx > 0) puck.vx = -puck.vx * CUSHION_BOUNCE
  }
  if (puck.y < r) {
    puck.y = r
    if (puck.vy < 0) puck.vy = -puck.vy * CUSHION_BOUNCE
  } else if (puck.y > SLING_HEIGHT - r) {
    puck.y = SLING_HEIGHT - r
    if (puck.vy > 0) puck.vy = -puck.vy * CUSHION_BOUNCE
  }
}

// The middle wall is two blocks, above and below the gap. A puck touching one is pushed out of it, and bounces.
const WALL_BLOCKS = [
  { left: SLING_MIDDLE - SLING_WALL / 2, right: SLING_MIDDLE + SLING_WALL / 2, top: 0, bottom: SLING_GAP_TOP },
  { left: SLING_MIDDLE - SLING_WALL / 2, right: SLING_MIDDLE + SLING_WALL / 2, top: SLING_GAP_BOTTOM, bottom: SLING_HEIGHT },
]

function bounceOffWall(puck: Puck): void {
  for (const block of WALL_BLOCKS) {
    const nearestX = clamp(puck.x, block.left, block.right)
    const nearestY = clamp(puck.y, block.top, block.bottom)
    const distance = Math.hypot(puck.x - nearestX, puck.y - nearestY)
    if (distance >= SLING_PUCK_RADIUS) continue
    let nx: number
    let ny: number
    if (distance > 0) {
      nx = (puck.x - nearestX) / distance
      ny = (puck.y - nearestY) / distance
      puck.x = nearestX + nx * SLING_PUCK_RADIUS
      puck.y = nearestY + ny * SLING_PUCK_RADIUS
    } else {
      // Its centre is in the wall (steps are too short for this, but still): out on the side it is on.
      nx = puck.x < SLING_MIDDLE ? -1 : 1
      ny = 0
      puck.x = (nx < 0 ? block.left : block.right) + nx * SLING_PUCK_RADIUS
    }
    const into = puck.vx * nx + puck.vy * ny
    if (into < 0) {
      puck.vx -= (1 + WALL_BOUNCE) * into * nx
      puck.vy -= (1 + WALL_BOUNCE) * into * ny
    }
  }
}

function collidePucks(a: Puck, b: Puck): void {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const distance = Math.hypot(dx, dy)
  const touching = SLING_PUCK_RADIUS * 2
  if (distance >= touching) return
  // Two on exactly the same spot are parted sideways.
  const nx = distance > 0 ? dx / distance : 1
  const ny = distance > 0 ? dy / distance : 0
  const overlap = (touching - distance) / 2
  a.x -= nx * overlap
  a.y -= ny * overlap
  b.x += nx * overlap
  b.y += ny * overlap
  const closing = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny
  if (closing >= 0) return
  const impulse = (-(1 + PUCK_BOUNCE) * closing) / 2
  a.vx -= impulse * nx
  a.vy -= impulse * ny
  b.vx += impulse * nx
  b.vy += impulse * ny
}

function unit(x: number, y: number): { x: number; y: number } {
  const length = Math.hypot(x, y)
  return length === 0 ? { x: 0, y: 0 } : { x: x / length, y: y / length }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
