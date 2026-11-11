import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'

// Ring Out: everyone stands on a round platform. Each turn, every player picks a direction and how hard to launch
// themselves, all in secret, and then everyone launches at once. They slide, knock into each other and slow down,
// and anyone who slides off the edge is out. After every turn the platform shrinks, and anyone left beyond its new
// edge falls too, the moment the shrinking edge reaches them (so the nearer the middle, the later). The last one
// standing wins; if the last ones all go out in the same turn, the last of them to fall wins.
//
// The server collects the aims, runs the turn, and sends where everyone started and how fast (and where everyone
// ended up). The pages run the same turn from the same numbers to show it (`simulateTurn`): it uses only + - * / and
// square roots, which every browser and the server work out exactly alike, so a page shows what the server decided.

export const RING_SIZE = 700
export const RING_CENTER = RING_SIZE / 2
export const RING_START_RADIUS = 310
// How much the platform shrinks after each turn, and the smallest it gets.
export const RING_SHRINK = 30
export const RING_MIN_RADIUS = 90
export const RING_PLAYER_RADIUS = 22
// Launch speed at full power, in units a second.
export const RING_MAX_SPEED = 950
// Before the first turn, and how long each turn's aiming lasts.
export const RING_INTRO_MS = 2_000
export const RING_AIM_MS = 7_000
// Allowance for an aim sent at the last moment.
export const RING_SLACK_MS = 300
// How long everyone's aim is shown before they move; and how long the shrink takes once they have stopped.
export const RING_REVEAL_MS = 1_000
export const RING_SHRINK_MS = 1_000
// A pause before the next turn.
export const RING_PAUSE_MS = 500
// However it goes, it ends after this many turns, and whoever is still standing shares the win.
export const RING_MAX_TURNS = 25

// The turn's physics runs in steps of 1/120 s. Each step keeps this much of everyone's speed (friction), a player
// slower than STOP_SPEED stops, and a knock keeps BOUNCE of the speed it was made with.
export const RING_STEP_SECONDS = 1 / 120
const KEEP = 0.98676
const STOP_SPEED = 6
const BOUNCE = 0.95
// No turn's movement lasts longer than this many steps (6 s).
const MAX_STEPS = 720

const Turn = z.number().int().min(1).max(RING_MAX_TURNS)
const Coordinate = z.number().finite()

export const ringOut = defineMinigame({
  id: 'ring-out',
  name: 'Ring Out',
  summary: 'Turn by turn, everyone launches at once: knock the others off the platform. It shrinks every turn.',
  controls: 'Drag from anywhere to aim: the arrow is where you will go, and its length is how hard. Let go to lock it in.',
  minPlayers: 2,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,
  protocol: {
    toServer: {
      // Which way and how hard (a vector up to 1 long). Sent again to change it: `n` says which is newest.
      aim: message(z.object({ turn: Turn, n: z.number().int().positive(), x: z.number().finite(), y: z.number().finite() }), delivery.acked),
    },
    toClient: {
      // A turn's aiming has started: where everyone still standing is, and the platform's edge now and after.
      turn: message(z.object({
        turn: Turn,
        radius: z.number().positive(),
        nextRadius: z.number().positive(),
        aimMs: z.number().int().positive(),
        players: z.array(z.object({ id: z.string(), x: Coordinate, y: Coordinate })),
      }), delivery.acked),
      // Someone has aimed (not where: that is secret until everyone launches).
      aimed: message(z.object({ turn: Turn, playerId: z.string() }), delivery.reliable),
      // Everyone launches: how they start (the exact numbers the server used), and where they all end up.
      launch: message(z.object({
        turn: Turn,
        radius: z.number().positive(),
        nextRadius: z.number().positive(),
        players: z.array(z.object({ id: z.string(), x: Coordinate, y: Coordinate, vx: Coordinate, vy: Coordinate })),
        // Where each one ended, and whether they are out (off the edge, or beyond the new one).
        ended: z.array(z.object({ id: z.string(), x: Coordinate, y: Coordinate, out: z.boolean() })),
      }), delivery.acked),
    },
  },
})

export type Body = { id: string; x: number; y: number; vx: number; vy: number }

// What happened in a turn, step by step.
export type TurnRun = {
  // Where everyone was after each step: [x0, y0, x1, y1, ...] in the order the bodies were given.
  frames: number[][]
  // When each one went off the edge (a step), or null if they did not.
  fellAt: Array<number | null>
  // Every knock: its step and how hard (the speed it was made with).
  knocks: Array<{ step: number; speed: number }>
  // Where everyone ended.
  bodies: Body[]
}

// Where everyone starts: evenly round the middle of the platform.
export function ringStarts(count: number): Array<{ x: number; y: number }> {
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2 - Math.PI / 2
    return {
      x: Math.round(RING_CENTER + Math.cos(angle) * RING_START_RADIUS * 0.6),
      y: Math.round(RING_CENTER + Math.sin(angle) * RING_START_RADIUS * 0.6),
    }
  })
}

// The platform's radius in a turn (the first is turn 1).
export function ringRadius(turn: number): number {
  return Math.max(RING_MIN_RADIUS, RING_START_RADIUS - (turn - 1) * RING_SHRINK)
}

// An aim as the server takes it: a vector at most 1 long, as a launch velocity.
export function launchVelocity(aim: { x: number; y: number } | undefined): { vx: number; vy: number } {
  if (!aim) return { vx: 0, vy: 0 }
  const length = Math.sqrt(aim.x * aim.x + aim.y * aim.y)
  const scale = length > 1 ? 1 / length : 1
  return { vx: aim.x * scale * RING_MAX_SPEED, vy: aim.y * scale * RING_MAX_SPEED }
}

// Whether a point is off a platform of `radius`.
export function isOff(x: number, y: number, radius: number): boolean {
  const dx = x - RING_CENTER
  const dy = y - RING_CENTER
  return dx * dx + dy * dy > radius * radius
}

// A turn on a platform of `radius`, until everyone still on it has stopped. Anyone whose centre goes past the edge
// falls: they slide on off it and nothing knocks into them again.
export function simulateTurn(start: readonly Body[], radius: number): TurnRun {
  const bodies = start.map((body) => ({ ...body }))
  const fellAt: Array<number | null> = bodies.map(() => null)
  const frames: number[][] = []
  const knocks: TurnRun['knocks'] = []
  const dt = RING_STEP_SECONDS
  const touching = RING_PLAYER_RADIUS * 2
  for (let step = 1; step <= MAX_STEPS; step += 1) {
    for (const body of bodies) {
      body.x += body.vx * dt
      body.y += body.vy * dt
      body.vx *= KEEP
      body.vy *= KEEP
      if (body.vx * body.vx + body.vy * body.vy < STOP_SPEED * STOP_SPEED) {
        body.vx = 0
        body.vy = 0
      }
    }
    for (let a = 0; a < bodies.length; a += 1) {
      if (fellAt[a] !== null) continue
      for (let b = a + 1; b < bodies.length; b += 1) {
        if (fellAt[b] !== null) continue
        const one = bodies[a]
        const two = bodies[b]
        const dx = two.x - one.x
        const dy = two.y - one.y
        const squared = dx * dx + dy * dy
        if (squared >= touching * touching) continue
        const distance = Math.sqrt(squared)
        // Two on exactly the same spot are parted sideways.
        const nx = distance > 0 ? dx / distance : 1
        const ny = distance > 0 ? dy / distance : 0
        const overlap = (touching - distance) / 2
        one.x -= nx * overlap
        one.y -= ny * overlap
        two.x += nx * overlap
        two.y += ny * overlap
        const closing = (two.vx - one.vx) * nx + (two.vy - one.vy) * ny
        if (closing >= 0) continue
        const impulse = (-(1 + BOUNCE) * closing) / 2
        one.vx -= impulse * nx
        one.vy -= impulse * ny
        two.vx += impulse * nx
        two.vy += impulse * ny
        knocks.push({ step, speed: -closing })
      }
    }
    bodies.forEach((body, index) => {
      if (fellAt[index] === null && isOff(body.x, body.y, radius)) fellAt[index] = step
    })
    frames.push(bodies.flatMap((body) => [body.x, body.y]))
    if (bodies.every((body, index) => fellAt[index] !== null || (body.vx === 0 && body.vy === 0))) break
  }
  return { frames, fellAt, knocks, bodies }
}

// How long a turn's movement lasts.
export function turnMs(run: TurnRun): number {
  return run.frames.length * RING_STEP_SECONDS * 1000
}

// The shrink, in the turn's steps.
export const RING_SHRINK_STEPS = Math.round(RING_SHRINK_MS / 1000 / RING_STEP_SECONDS)

// When in a turn each player goes out, in its steps, or null for those who do not: off the edge during the slide at
// the step they went, or, left beyond the new edge, when the shrinking edge reaches them (after the slide; the
// further out, the sooner).
export function outMoments(run: TurnRun, radius: number, nextRadius: number): Array<number | null> {
  return run.bodies.map((body, index) => {
    const fell = run.fellAt[index]
    if (fell !== null) return fell
    if (!isOff(body.x, body.y, nextRadius)) return null
    const fromMiddle = Math.hypot(body.x - RING_CENTER, body.y - RING_CENTER)
    const reached = radius > nextRadius ? Math.min(1, Math.max(0, (radius - fromMiddle) / (radius - nextRadius))) : 0
    return run.frames.length + Math.round(reached * RING_SHRINK_STEPS)
  })
}

// When a player went out: their turn and the moment in it, as one number that is larger the later it was.
export function outTime(turn: number, moment: number): number {
  return turn * 1e6 + moment
}

// The last standing first, then whoever went out later ahead of whoever went out earlier, to the step: so if the
// last ones all go out in the same turn, the last of them to fall wins. Those still standing when it ends share it.
export function rankRing(players: ReadonlyArray<{ playerId: string; outAt: number | null }>): Standing[] {
  const standing = players.filter((player) => player.outAt === null).length
  const lastOut = Math.max(...players.map((player) => player.outAt ?? -1))
  return rankStandings(players.map(({ playerId, outAt }) => {
    if (outAt === null) return { playerId, score: Number.MAX_SAFE_INTEGER, detail: standing === 1 ? 'Last one standing' : 'Still standing' }
    const turn = Math.floor(outAt / 1e6)
    const last = standing === 0 && outAt === lastOut && players.filter((player) => player.outAt === lastOut).length === 1
    return { playerId, score: outAt, detail: last ? `Last to fall (turn ${turn})` : `Out in turn ${turn}` }
  }), 'higher')
}
