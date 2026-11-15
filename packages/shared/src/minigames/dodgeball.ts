import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'

// Dodgeball: two teams, one each side of a line down the middle of a court, and as many balls as players, half of
// them on each side to start. Run over a ball to pick it up, and press Space (or click) to throw it where the mouse
// points. A thrown ball that hits someone on the other team puts them out. A ball that has hit someone, or the wall,
// or slowed down, is dead (it hits nobody) until it is picked up again. Nobody can cross the middle line.
// The last team with anyone left wins; if the time runs out, the team with more left wins, and level is a draw.
//
// The netcode is Coin Rush's (server-authoritative movement streamed with `seq`, the page predicting its own player,
// everyone else drawn a moment behind). A throw is a press, numbered, that must arrive; the server throws the ball if
// its player holds one. A page that goes quiet stops moving (InputWatch).

export const DODGE_WIDTH = 960
export const DODGE_HEIGHT = 540
export const DODGE_MIDDLE = DODGE_WIDTH / 2
export const DODGER_RADIUS = 18
// Units a second.
export const DODGER_SPEED = 250
export const BALL_RADIUS = 10
export const THROW_SPEED = 800
// A ball slower than this is dead.
export const LIVE_MIN_SPEED = 300
// How much of its speed a ball loses a second: in the air (a little), and rolling on the floor once it is dead (a lot).
const AIR_FRICTION = 0.3
const ROLL_FRICTION = 2.4
// How much of its speed a ball keeps off a wall, and off someone it hits.
const WALL_BOUNCE = 0.5
const HIT_BOUNCE = 0.3
// How close a player must come to a dead ball to pick it up.
export const PICKUP_REACH = DODGER_RADIUS + BALL_RADIUS + 6
// The least time between two throws by one player.
export const THROW_COOLDOWN_MS = 250
export const DODGE_COUNTDOWN_MS = 3_000
export const DODGE_MAX_MS = 120_000

export type Team = 0 | 1
export const TEAM_NAMES: readonly [string, string] = ['the left team', 'the right team']

const Direction = z.number().finite().min(-1).max(1)
const RunTime = z.number().int().nonnegative()

export const dodgeball = defineMinigame({
  id: 'dodgeball',
  name: 'Dodgeball',
  summary: 'Two teams, a ball for every player. Throw where you aim and hit the other side; get hit and you are out. Last team standing wins.',
  controls: 'Move with WASD or the arrow keys. Run over a ball to pick it up; aim with the mouse and press Space (or click) to throw.',
  minPlayers: 2,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 60,
  protocol: {
    toServer: {
      // Which way the player is moving, as in Coin Rush.
      input: message(z.object({ seq: z.number().int().nonnegative(), x: Direction, y: Direction }), delivery.latest(60)),
      // A press of Space (or a click): the player's n-th, and where they are aiming (radians, as the canvas has them).
      // A throw, if they hold a ball. Each must arrive, once.
      press: message(z.object({ n: z.number().int().positive(), angle: z.number().finite() }), delivery.acked),
    },
    toClient: {},
    snapshot: {
      hz: 20,
      schema: z.object({
        elapsedMs: RunTime,
        players: z.array(z.object({
          id: z.string(),
          team: z.union([z.literal(0), z.literal(1)]),
          x: z.number(),
          y: z.number(),
          seq: z.number().int().nonnegative(),
          ms: z.number().int().nonnegative(),
          holding: z.boolean(),
          outAt: RunTime.nullable(),
        })),
        balls: z.array(z.object({
          id: z.number().int().nonnegative(),
          x: z.number(),
          y: z.number(),
          live: z.boolean(),
          // Who is holding it, if anyone.
          holder: z.string().nullable(),
        })),
      }),
    },
  },
})

export type Vector = { x: number; y: number }
export type Ball = { id: number; x: number; y: number; vx: number; vy: number; live: boolean; holder: string | null; thrower: string | null; team: Team | null }

// Who is on which team: in a random order (from `random`), turn about, so the teams are as even as they can be.
export function assignTeams(ids: readonly string[], random: () => number): Map<string, Team> {
  const order = ids.map((id) => ({ id, key: random() })).sort((a, b) => a.key - b.key)
  return new Map(order.map(({ id }, index) => [id, (index % 2) as Team]))
}

// Where the players of a team start: spread down their back line.
export function dodgerStarts(team: Team, count: number): Vector[] {
  const x = team === 0 ? 110 : DODGE_WIDTH - 110
  return Array.from({ length: count }, (_, index) => ({ x, y: ((index + 1) / (count + 1)) * DODGE_HEIGHT }))
}

// The balls to start with, one for each player: half on each side (the left gets the odd one), spread down a line a
// little way back from the middle.
export function ballStarts(count: number): Ball[] {
  const left = Math.ceil(count / 2)
  const right = count - left
  const line = (side: number, howMany: number, first: number): Ball[] => Array.from({ length: howMany }, (_, index) => ({
    id: first + index,
    x: DODGE_MIDDLE + side * 150,
    y: ((index + 1) / (howMany + 1)) * DODGE_HEIGHT,
    vx: 0,
    vy: 0,
    live: false,
    holder: null,
    thrower: null,
    team: null,
  }))
  return [...line(-1, left, 0), ...line(1, right, left)]
}

// Where a player moving in `direction` is after `ms`: at full speed (a diagonal no faster), and only on their own
// side of the middle line, inside the court.
export function stepDodger(position: Vector, direction: Vector, ms: number, team: Team): Vector {
  const length = Math.hypot(direction.x, direction.y)
  const scale = length > 1 ? 1 / length : 1
  const distance = (DODGER_SPEED * Math.max(0, ms)) / 1000
  const minX = team === 0 ? DODGER_RADIUS : DODGE_MIDDLE + DODGER_RADIUS
  const maxX = team === 0 ? DODGE_MIDDLE - DODGER_RADIUS : DODGE_WIDTH - DODGER_RADIUS
  return {
    x: clamp(position.x + direction.x * scale * distance, minX, maxX),
    y: clamp(position.y + direction.y * scale * distance, DODGER_RADIUS, DODGE_HEIGHT - DODGER_RADIUS),
  }
}

// A ball nobody is holding, moved on by `ms`: slowing (a lot more once it is dead), off the walls (which kills it), and
// dead once it is slow.
export function stepBall(ball: Ball, ms: number): Ball {
  const dt = Math.max(0, ms) / 1000
  const friction = ball.live ? AIR_FRICTION : ROLL_FRICTION
  const left = Math.exp(-friction * dt)
  const travel = (1 - left) / friction
  let x = ball.x + ball.vx * travel
  let y = ball.y + ball.vy * travel
  let vx = ball.vx * left
  let vy = ball.vy * left
  let live = ball.live
  if (x < BALL_RADIUS || x > DODGE_WIDTH - BALL_RADIUS) {
    x = clamp(x, BALL_RADIUS, DODGE_WIDTH - BALL_RADIUS)
    vx = -vx * WALL_BOUNCE
    vy *= WALL_BOUNCE
    live = false
  }
  if (y < BALL_RADIUS || y > DODGE_HEIGHT - BALL_RADIUS) {
    y = clamp(y, BALL_RADIUS, DODGE_HEIGHT - BALL_RADIUS)
    vy = -vy * WALL_BOUNCE
    vx *= WALL_BOUNCE
    live = false
  }
  const speed = Math.hypot(vx, vy)
  if (live && speed < LIVE_MIN_SPEED) live = false
  if (!live && speed < 4) {
    vx = 0
    vy = 0
  }
  return { ...ball, x, y, vx, vy, live, thrower: live ? ball.thrower : null, team: live ? ball.team : null }
}

// A ball thrown by a player at `from` towards `angle`: it leaves from just in front of them, live.
export function throwBall(ball: Ball, from: Vector, angle: number, thrower: string, team: Team): Ball {
  const dx = Math.cos(angle)
  const dy = Math.sin(angle)
  const out = DODGER_RADIUS + BALL_RADIUS + 2
  return {
    ...ball,
    x: from.x + dx * out,
    y: from.y + dy * out,
    vx: dx * THROW_SPEED,
    vy: dy * THROW_SPEED,
    live: true,
    holder: null,
    thrower,
    team,
  }
}

// A live ball off someone it has just hit: dead, and bounced back off them a little.
export function deflect(ball: Ball): Ball {
  return { ...ball, vx: -ball.vx * HIT_BOUNCE, vy: -ball.vy * HIT_BOUNCE, live: false, thrower: null, team: null }
}

// Whether a live ball thrown by one team hits a player of the other standing at `at`.
export function ballHits(ball: Ball, at: Vector, team: Team): boolean {
  return ball.live && ball.holder === null && ball.team !== null && ball.team !== team
    && Math.hypot(ball.x - at.x, ball.y - at.y) <= DODGER_RADIUS + BALL_RADIUS
}

// The winning team, or null for a draw. Everyone on the winning team shares the win (whether or not they were still
// in), and everyone on the other shares the place after; a draw is a win for everyone.
export function rankDodgeball(
  players: ReadonlyArray<{ playerId: string; team: Team; out: boolean; hits: number }>,
  winner: Team | null,
): Standing[] {
  return rankStandings(players.map(({ playerId, team, out, hits }) => ({
    playerId,
    score: winner === null || team === winner ? 1 : 0,
    detail: `${winner === null ? 'Draw' : team === winner ? 'Won' : 'Lost'} with ${TEAM_NAMES[team]}${out ? '' : ', still in'} · ${hits} hit${hits === 1 ? '' : 's'}`,
  })), 'higher')
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
