import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'

// Bumper Cars: everyone drives a bumper car about a round sheet of ice in open water, on the same slippery ice as Coin Rush, and
// tries to knock everyone else off it. Knocks are exaggerated: two cars that meet fly apart faster than they came
// together (and never slower than BUMPER_KNOCK_MIN), so a good hit sends someone a long way. The ice shrinks as it goes
// on. A car whose middle is past the edge of the ice drives off into the water and is out. The last one on the ice wins; the rest by how
// long they lasted.
//
// The netcode is Coin Rush's: the server moves everyone on its tick by the newest input each page streams, knocks them
// apart, and sends snapshots; each page predicts its own car (the ice, not the knocks, which it eases in from the
// snapshots) and draws everyone else a moment behind. A page that goes quiet stops pushing (InputWatch).

export const BUMPER_SIZE = 720
export const BUMPER_CENTER = BUMPER_SIZE / 2
// The ice: its radius at first, and how it shrinks: from BUMPER_SHRINK_FROM_MS of play, this much a second, to the
// least it comes to.
export const BUMPER_START_RADIUS = 320
export const BUMPER_SHRINK_FROM_MS = 6_000
export const BUMPER_SHRINK_PER_S = 7
export const BUMPER_MIN_RADIUS = 80
export const BUMPER_RADIUS = 22
// The ice is slippery, as in Coin Rush: pushing speeds a car up by BUMPER_ACCEL a second each second, and it keeps a
// fraction of its speed (losing BUMPER_FRICTION of it a second), so pushing for long enough gets to ACCEL / FRICTION.
export const BUMPER_ACCEL = 380
export const BUMPER_FRICTION = 0.9
export const BUMPER_TOP_SPEED = BUMPER_ACCEL / BUMPER_FRICTION
// The knocks: along the line between two cars, they part at BUMPER_BOUNCE times the speed they met at (more than
// they came in with: that is the exaggeration), and at least at BUMPER_KNOCK_MIN, so even a nudge is a shove.
export const BUMPER_BOUNCE = 1.8
export const BUMPER_KNOCK_MIN = 360
// Nothing goes faster than this.
export const BUMPER_MAX_SPEED = 1_200
export const BUMPER_COUNTDOWN_MS = 3_000
// However it goes, it ends after this much play, and whoever is still on the ice shares the win.
export const BUMPER_MAX_MS = 90_000

const Direction = z.number().finite().min(-1).max(1)
const RunTime = z.number().int().nonnegative()

export const bumperCars = defineMinigame({
  id: 'bumper-cars',
  name: 'Bumper Cars',
  summary: 'Drive a bumper car about a round sheet of ice and ram everyone else into the water. The ice shrinks. Last one on the ice wins.',
  controls: 'Drive with WASD or the arrow keys. The ice is slippery: you keep sliding, so push the other way to stop or turn. Ram the others off the edge, and keep off it yourself.',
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
        // How long the run has been going, which gives the page when it started (and so when play starts).
        elapsedMs: RunTime,
        // The ice's radius now.
        radius: z.number().positive(),
        players: z.array(z.object({
          id: z.string(),
          x: z.number(),
          y: z.number(),
          vx: z.number(),
          vy: z.number(),
          // How far the server has got through this player's inputs (see Coin Rush).
          seq: z.number().int().nonnegative(),
          ms: z.number().int().nonnegative(),
          // When they went off (ms into the run), or null while they are on the ice.
          outAt: RunTime.nullable(),
        })),
      }),
    },
  },
})

export type Vector = { x: number; y: number }
export type BumperCar = { x: number; y: number; vx: number; vy: number }

// The ice's radius `playMs` into play (0 at GO).
export function iceRadius(playMs: number): number {
  const shrinking = Math.max(0, playMs - BUMPER_SHRINK_FROM_MS) / 1000
  return Math.max(BUMPER_MIN_RADIUS, BUMPER_START_RADIUS - shrinking * BUMPER_SHRINK_PER_S)
}

// One axis of a car pushing with `push` (-1 to 1) for `dt` seconds: the speed heads for `push * TOP_SPEED` and the ice
// takes the rest away a little at a time. Worked out exactly, so a step comes out the same however it is cut up (the
// page's prediction relies on that), as Coin Rush's does.
function slide(position: number, velocity: number, push: number, dt: number): [number, number] {
  const target = push * BUMPER_TOP_SPEED
  const left = Math.exp(-BUMPER_FRICTION * dt)
  return [position + target * dt + ((velocity - target) * (1 - left)) / BUMPER_FRICTION, target + (velocity - target) * left]
}

// Where a car pushing in `direction` (at most full push) is after `dtMs`, and how fast it is going. There are no
// walls: past the edge is the water.
export function stepBumperCar(car: BumperCar, direction: Vector, dtMs: number): BumperCar {
  const length = Math.hypot(direction.x, direction.y)
  const scale = length > 1 ? 1 / length : 1
  const dt = Math.max(0, dtMs) / 1000
  const [x, vx] = slide(car.x, car.vx, direction.x * scale, dt)
  const [y, vy] = slide(car.y, car.vy, direction.y * scale, dt)
  return { x, y, vx, vy }
}

// Two cars that overlap are pushed apart (half each, along the line between them). If they are coming together they
// are knocked apart: along that line they part at BUMPER_BOUNCE times the speed they met at, and never slower than
// BUMPER_KNOCK_MIN (a knock adds speed: it is meant to). What one is given the other loses, so they go opposite ways
// equally hard. Returns the two after, and how hard they met (0 if they were not coming together).
export function knock(a: BumperCar, b: BumperCar): [BumperCar, BumperCar, number] {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const apart = Math.hypot(dx, dy)
  const touching = BUMPER_RADIUS * 2
  if (apart >= touching) return [a, b, 0]
  const nx = apart > 1e-9 ? dx / apart : 1
  const ny = apart > 1e-9 ? dy / apart : 0
  const push = (touching - apart) / 2
  const first = { ...a, x: a.x - nx * push, y: a.y - ny * push }
  const second = { ...b, x: b.x + nx * push, y: b.y + ny * push }
  // How fast the second goes at the first along the line (below 0 when they are coming together).
  const closing = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny
  if (closing >= 0) return [first, second, 0]
  // Each is given `impulse` along the line, so they part at closing + 2 * impulse.
  const impulse = Math.max(((1 + BUMPER_BOUNCE) * -closing) / 2, (BUMPER_KNOCK_MIN - closing) / 2)
  first.vx -= impulse * nx
  first.vy -= impulse * ny
  second.vx += impulse * nx
  second.vy += impulse * ny
  capSpeed(first)
  capSpeed(second)
  return [first, second, -closing]
}

function capSpeed(car: BumperCar): void {
  const speed = Math.hypot(car.vx, car.vy)
  if (speed <= BUMPER_MAX_SPEED) return
  car.vx *= BUMPER_MAX_SPEED / speed
  car.vy *= BUMPER_MAX_SPEED / speed
}

// Whether a car has gone in: its middle is past the edge of the ice.
export function isOffTheIce(car: Vector, radius: number): boolean {
  return Math.hypot(car.x - BUMPER_CENTER, car.y - BUMPER_CENTER) > radius
}

// Where everyone starts: evenly round the ice, halfway out, facing in.
export function bumperStarts(count: number): Vector[] {
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / Math.max(1, count)) * Math.PI * 2 - Math.PI / 2
    return {
      x: BUMPER_CENTER + Math.cos(angle) * BUMPER_START_RADIUS * 0.6,
      y: BUMPER_CENTER + Math.sin(angle) * BUMPER_START_RADIUS * 0.6,
    }
  })
}

// The last on the ice first, then whoever went off later; those still on the ice at the end share the win. `knockedBy` is the
// name of whoever last hit them shortly before they went off, if anyone did.
export function rankBumperCars(players: ReadonlyArray<{ playerId: string; outAt: number | null; knockedBy?: string | null }>, endedAt: number): Standing[] {
  const onTheIce = players.filter((player) => player.outAt === null).length
  return rankStandings(players.map(({ playerId, outAt, knockedBy }) => {
    const lasted = Math.max(0, (outAt ?? endedAt) - BUMPER_COUNTDOWN_MS)
    const seconds = (lasted / 1000).toFixed(1)
    return {
      playerId,
      // It ends the moment the last but one goes in, so whoever is left lasted as long: being left counts for a ms more.
      score: outAt === null ? lasted + 1 : lasted,
      detail: outAt !== null
        ? (knockedBy ? `Knocked off by ${knockedBy} after ${seconds} s` : `Drove off after ${seconds} s`)
        : onTheIce === 1 && players.length > 1 ? 'Last one on the ice' : `On the ice after ${Math.round(lasted / 1000)} s`,
    }
  }), 'higher')
}
