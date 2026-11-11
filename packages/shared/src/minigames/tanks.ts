import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'

// Tank Battle: everyone drives a tank in an arena with walls to hide behind, starting round its edge. Tanks turn on
// the spot and drive forwards and backwards, and fire shells that bounce once off a wall. Three hits and a tank is
// destroyed. The last tank standing wins.
//
// The netcode is Coin Rush's: the server moves everything on its tick from the input each page streams, and each page
// predicts its own tank (`stepTank`) and draws the others a moment behind the snapshots. Shells are drawn where they
// are now, moved on from the newest snapshot (`stepShell`), as Slingshot does its pucks. Fire presses are counted in
// the input stream, so a lost packet does not lose a shot; but a press while the gun is reloading is not kept for
// later: it does nothing, on the page and on the server.

export const TANK_WIDTH = 960
export const TANK_HEIGHT = 640
export const TANK_RADIUS = 18
// Units a second forwards and backwards, and radians a second turning.
export const TANK_SPEED = 150
export const TANK_REVERSE_SPEED = 105
export const TANK_TURN_RATE = 2.6
export const TANK_HP = 3
export const SHELL_SPEED = 440
export const SHELL_RADIUS = 4
export const SHELL_LIFE_MS = 2_600
// How many times a shell bounces off a wall before it is gone.
export const SHELL_BOUNCES = 1
// The wait between shots, and the most shells a tank can have flying at once.
export const TANK_RELOAD_MS = 500
// The server takes a shot this much sooner after the last than the reload, since the two presses can reach it
// unevenly (the page waits the whole reload).
export const TANK_RELOAD_SLACK_MS = 60
export const TANK_MAX_SHELLS = 3
export const TANK_COUNTDOWN_MS = 3_000
// However it goes, it ends after this long: then whoever has more hits left ranks higher.
export const TANK_MAX_MS = 180_000

export type Wall = { left: number; top: number; right: number; bottom: number }

// The walls, the same each way round, so no start is better than another.
export const TANK_WALLS: readonly Wall[] = [
  { left: 430, top: 270, right: 530, bottom: 370 },
  { left: 210, top: 120, right: 330, bottom: 146 },
  { left: 630, top: 120, right: 750, bottom: 146 },
  { left: 210, top: 494, right: 330, bottom: 520 },
  { left: 630, top: 494, right: 750, bottom: 520 },
  { left: 150, top: 262, right: 176, bottom: 378 },
  { left: 784, top: 262, right: 810, bottom: 378 },
  { left: 440, top: 0, right: 520, bottom: 60 },
  { left: 440, top: 580, right: 520, bottom: 640 },
]

const Axis = z.number().finite().min(-1).max(1)

export const tanks = defineMinigame({
  id: 'tanks',
  name: 'Tank Battle',
  summary: 'Drive a tank round an arena of walls and shell the others. Shells bounce once. Last tank standing wins.',
  controls: 'A and D turn on the spot, W and S drive forwards and backwards (or the arrow keys). Space fires.',
  minPlayers: 2,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 60,
  protocol: {
    toServer: {
      // Set every frame, the newest sent up to 60 times a second. `seq` numbers each change of turn and drive, and
      // `shots` counts every press of fire so far.
      input: message(z.object({
        seq: z.number().int().nonnegative(),
        turn: Axis,
        drive: Axis,
        shots: z.number().int().nonnegative(),
      }), delivery.latest(60)),
    },
    toClient: {},
    snapshot: {
      hz: 20,
      schema: z.object({
        elapsedMs: z.number().int().nonnegative(),
        tanks: z.array(z.object({
          id: z.string(),
          x: z.number(),
          y: z.number(),
          angle: z.number(),
          hp: z.number().int().nonnegative(),
          // How far the server has got through this player's inputs (see Coin Rush).
          seq: z.number().int().nonnegative(),
          ms: z.number().int().nonnegative(),
          // When they were destroyed (ms into the run), or null.
          destroyedAt: z.number().int().nonnegative().nullable(),
        })),
        // Every shell flying: its number, where it is, its velocity, whose it is (their place in the players), and
        // how many times it has bounced.
        shells: z.array(z.tuple([
          z.number().int(),
          z.number(),
          z.number(),
          z.number(),
          z.number(),
          z.number().int().nonnegative(),
          z.number().int().nonnegative(),
        ])),
      }),
    },
  },
})

export type Pose = { x: number; y: number; angle: number }
export type TankInput = { turn: number; drive: number }

// The places a tank can start: round the edge of the arena, each well clear of every wall, in order round it from
// the left. Opposite ones are four apart.
const SPAWN_POINTS: ReadonlyArray<readonly [number, number]> = [
  [60, 320], [60, 60], [480, 104], [900, 60],
  [900, 320], [900, 580], [480, 536], [60, 580],
]

// Where everyone starts: spread as evenly as they go over the start places (two players opposite each other), each
// facing the middle.
export function tankSpawns(count: number): Pose[] {
  const used = new Set<number>()
  return Array.from({ length: count }, (_, index) => {
    let point = Math.round((index * SPAWN_POINTS.length) / count) % SPAWN_POINTS.length
    while (used.has(point)) point = (point + 1) % SPAWN_POINTS.length
    used.add(point)
    const [x, y] = SPAWN_POINTS[point]
    return { x, y, angle: Math.atan2(TANK_HEIGHT / 2 - y, TANK_WIDTH / 2 - x) }
  })
}

// A point `radius` round moved out of the walls and inside the arena.
export function pushOut(point: { x: number; y: number }, radius: number): { x: number; y: number } {
  let { x, y } = point
  for (const wall of TANK_WALLS) {
    const nearestX = clamp(x, wall.left, wall.right)
    const nearestY = clamp(y, wall.top, wall.bottom)
    const dx = x - nearestX
    const dy = y - nearestY
    const distance = Math.hypot(dx, dy)
    if (distance >= radius) continue
    if (distance > 0) {
      x = nearestX + (dx / distance) * radius
      y = nearestY + (dy / distance) * radius
    } else {
      // Its centre is inside: out the nearest side.
      const sides = [x - wall.left, wall.right - x, y - wall.top, wall.bottom - y]
      const side = sides.indexOf(Math.min(...sides))
      if (side === 0) x = wall.left - radius
      else if (side === 1) x = wall.right + radius
      else if (side === 2) y = wall.top - radius
      else y = wall.bottom + radius
    }
  }
  return { x: clamp(x, radius, TANK_WIDTH - radius), y: clamp(y, radius, TANK_HEIGHT - radius) }
}

// A tank after `ms` of its input: it turns on the spot and drives along the way it faces, and walls stop it. The
// server moves tanks with this, and the page predicts its own with it.
export function stepTank(pose: Pose, input: TankInput, ms: number): Pose {
  let { x, y, angle } = pose
  let left = ms
  while (left > 0) {
    const dt = Math.min(left, 20) / 1000
    left -= 20
    angle += clamp(input.turn, -1, 1) * TANK_TURN_RATE * dt
    const drive = clamp(input.drive, -1, 1)
    const speed = drive >= 0 ? TANK_SPEED : TANK_REVERSE_SPEED
    x += Math.cos(angle) * drive * speed * dt
    y += Math.sin(angle) * drive * speed * dt
    ;({ x, y } = pushOut({ x, y }, TANK_RADIUS))
  }
  // Kept between -π and π, so it never grows without end.
  angle = Math.atan2(Math.sin(angle), Math.cos(angle))
  return { x, y, angle }
}

export type Shell = { x: number; y: number; vx: number; vy: number; bounces: number }

// A shell after `ms`: it flies straight and bounces off the walls and the arena's edge, counting each bounce.
export function stepShell(shell: Shell, ms: number): Shell {
  const moved = { ...shell }
  const distance = (SHELL_SPEED * ms) / 1000
  const steps = Math.max(1, Math.ceil(distance / 4))
  const dt = ms / 1000 / steps
  for (let step = 0; step < steps; step += 1) {
    moved.x += moved.vx * dt
    moved.y += moved.vy * dt
    let bounced = false
    if (moved.x < SHELL_RADIUS || moved.x > TANK_WIDTH - SHELL_RADIUS) {
      moved.x = clamp(moved.x, SHELL_RADIUS, TANK_WIDTH - SHELL_RADIUS)
      moved.vx = -moved.vx
      bounced = true
    }
    if (moved.y < SHELL_RADIUS || moved.y > TANK_HEIGHT - SHELL_RADIUS) {
      moved.y = clamp(moved.y, SHELL_RADIUS, TANK_HEIGHT - SHELL_RADIUS)
      moved.vy = -moved.vy
      bounced = true
    }
    for (const wall of TANK_WALLS) {
      const left = wall.left - SHELL_RADIUS
      const right = wall.right + SHELL_RADIUS
      const top = wall.top - SHELL_RADIUS
      const bottom = wall.bottom + SHELL_RADIUS
      if (moved.x <= left || moved.x >= right || moved.y <= top || moved.y >= bottom) continue
      // Back out the way it came in: through the side it is least far into.
      const into = [moved.x - left, right - moved.x, moved.y - top, bottom - moved.y]
      const side = into.indexOf(Math.min(...into))
      if (side === 0) moved.x = left
      else if (side === 1) moved.x = right
      else if (side === 2) moved.y = top
      else moved.y = bottom
      if (side < 2) moved.vx = -moved.vx
      else moved.vy = -moved.vy
      bounced = true
    }
    if (bounced) moved.bounces += 1
  }
  return moved
}

// Where a tank's shells come out.
export function muzzle(pose: Pose): { x: number; y: number } {
  return { x: pose.x + Math.cos(pose.angle) * (TANK_RADIUS + 6), y: pose.y + Math.sin(pose.angle) * (TANK_RADIUS + 6) }
}

// The last tank standing first, then whoever lasted longer. At the end of time, those still standing rank by how
// many hits they have left.
export function rankTanks(players: ReadonlyArray<{ playerId: string; destroyedAt: number | null; hp: number }>): Standing[] {
  const standing = players.filter((player) => player.destroyedAt === null).length
  return rankStandings(players.map(({ playerId, destroyedAt, hp }) => ({
    playerId,
    score: destroyedAt ?? TANK_COUNTDOWN_MS + TANK_MAX_MS + hp,
    detail: destroyedAt !== null
      ? `Destroyed after ${Math.max(0, (destroyedAt - TANK_COUNTDOWN_MS) / 1000).toFixed(1)} s`
      : standing === 1 ? 'Last tank standing' : `Still standing (${hp} of ${TANK_HP} left)`,
  })), 'higher')
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
