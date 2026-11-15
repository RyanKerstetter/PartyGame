import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'

// Crossfire: turns like Ring Out's, on a round arena, but instead of launching yourself you pick a spot to stand on and
// a direction to shoot. Each turn, everyone does it in secret: the first turn, a spot anywhere on the arena; after that
// only a spot not far from where you are (you cannot cross the arena in one go). Then everyone moves at once, and
// everyone fires at once, from where they are now: a beam goes right across the arena the way they aimed, and anyone
// it touches is out, whether or not they were firing too. The beams get wider every turn. The last one standing wins;
// those who go out in the same turn share a place, and if it goes on for CROSSFIRE_MAX_TURNS turns whoever is left
// shares the win. Everyone has to fire, every turn: a plan is a spot and a direction, and someone who has not planned
// when the time is up stays where they are and fires in a direction picked at random. The arena shrinks every turn
// (`arenaRadius`), to a small one, so there is less and less room to hide in; anyone it closes in on is moved in at the
// start of the turn, before they plan. How far a player can move each turn gets less too (`crossfireReach`).
//
// The server collects the plans, works out the turn (`runTurn`) and sends where everyone stood and went, where they
// aimed, and who was hit. The pages show it; they work out nothing the server has not said.

export const CROSSFIRE_SIZE = 700
export const CROSSFIRE_CENTER = CROSSFIRE_SIZE / 2
// The arena's edge in the first turn, and how much closer in it comes each turn after, to the least it comes to. A
// player stands anywhere their whole disc fits inside it.
export const CROSSFIRE_RADIUS = 320
export const CROSSFIRE_SHRINK = 15
export const CROSSFIRE_MIN_RADIUS = 110
export const CROSSFIRE_PLAYER_RADIUS = 16
// How far a player can move in the second turn (the first has no limit), how much less it is each turn after, and the
// least it comes to: the room to move gets smaller as it goes on, like the arena.
export const CROSSFIRE_REACH = 150
export const CROSSFIRE_REACH_SHRINK = 10
export const CROSSFIRE_MIN_REACH = 40
// Before the first turn, and how long each turn's planning lasts.
export const CROSSFIRE_INTRO_MS = 2_000
export const CROSSFIRE_AIM_MS = 9_000
// Allowance for a plan sent at the last moment.
export const CROSSFIRE_SLACK_MS = 300
// After a turn's plans are in: everyone's plan is shown, then they move, then the beams fire; then a pause before the
// next turn. The server waits for all of it, so a page has shown the turn before the next one starts.
export const CROSSFIRE_REVEAL_MS = 1_100
export const CROSSFIRE_MOVE_MS = 700
export const CROSSFIRE_FIRE_MS = 1_100
export const CROSSFIRE_PAUSE_MS = 500
// However it goes, it ends after this many turns, and whoever is still standing shares the win.
export const CROSSFIRE_MAX_TURNS = 20
// A beam's half width on the first turn, how much wider each turn makes it, and the widest it gets.
export const CROSSFIRE_BEAM_BASE = 3
export const CROSSFIRE_BEAM_GROWTH = 1.5
export const CROSSFIRE_BEAM_MAX = 30
// A drag shorter than this (board units) from the spot does not aim, and a plan with no aim is not sent: a player has to
// fire.
export const CROSSFIRE_MIN_AIM = 14

const Turn = z.number().int().min(1).max(CROSSFIRE_MAX_TURNS)
const Coordinate = z.number().finite()
const Angle = z.number().finite()

export const crossfire = defineMinigame({
  id: 'crossfire',
  name: 'Crossfire',
  summary: 'Turn by turn, everyone picks a spot and a direction in secret, then everyone moves and fires at once, on an arena that shrinks, with less room to move each turn: whoever a beam touches is out.',
  controls: 'Press where you want to stand (the first turn anywhere; after that only inside the dashed circle) and drag to aim your beam; let go to lock it in. You have to fire, and the arena and the dashed circle shrink every turn.',
  minPlayers: 2,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,
  protocol: {
    toServer: {
      // Where to stand and which way to fire. Sent again to change it: `n` says which is newest.
      plan: message(z.object({ turn: Turn, n: z.number().int().positive(), x: Coordinate, y: Coordinate, angle: Angle }), delivery.acked),
    },
    toClient: {
      // A turn's planning has started: where everyone still standing is (nowhere yet, the first turn; and moved in if the
      // arena has closed in on them), how big the arena is, how far they can move (anywhere, the first turn: null), and
      // how wide the beams are this turn (half width).
      turn: message(z.object({
        turn: Turn,
        aimMs: z.number().int().positive(),
        radius: z.number().positive(),
        reach: z.number().positive().nullable(),
        beamWidth: z.number().positive(),
        players: z.array(z.object({ id: z.string(), x: Coordinate.nullable(), y: Coordinate.nullable() })),
      }), delivery.acked),
      // Someone has planned (not what: that is secret until everyone moves).
      planned: message(z.object({ turn: Turn, playerId: z.string() }), delivery.reliable),
      // Everyone moves and fires: where each started (nowhere, the first turn), where they went, which way they fired,
      // who they hit, and whether they were hit.
      fire: message(z.object({
        turn: Turn,
        beamWidth: z.number().positive(),
        players: z.array(z.object({
          id: z.string(),
          fromX: Coordinate.nullable(),
          fromY: Coordinate.nullable(),
          x: Coordinate,
          y: Coordinate,
          angle: Angle,
          hit: z.array(z.string()),
          out: z.boolean(),
        })),
      }), delivery.acked),
    },
  },
})

export type Point = { x: number; y: number }

// ---------------------------------------------------------------------------- the arena

// The arena's radius in a turn (the first is turn 1): the full size to begin with, then closer in each turn, to a limit.
export function arenaRadius(turn: number): number {
  return Math.max(CROSSFIRE_MIN_RADIUS, CROSSFIRE_RADIUS - Math.max(0, turn - 1) * CROSSFIRE_SHRINK)
}

// How far from the middle of an arena of this radius a player's middle can be.
export function standRadius(radius: number): number {
  return radius - CROSSFIRE_PLAYER_RADIUS
}

// A spot, or the nearest to it on an arena of this radius where a player can stand.
export function keepInside(point: Point, radius: number): Point {
  const stand = standRadius(radius)
  const fromMiddle = Math.hypot(point.x - CROSSFIRE_CENTER, point.y - CROSSFIRE_CENTER)
  if (fromMiddle <= stand) return { x: point.x, y: point.y }
  const scale = stand / fromMiddle
  return { x: CROSSFIRE_CENTER + (point.x - CROSSFIRE_CENTER) * scale, y: CROSSFIRE_CENTER + (point.y - CROSSFIRE_CENTER) * scale }
}

// Where everyone is put who did not plan the first turn: evenly round the arena.
export function crossfireStarts(count: number): Point[] {
  const ring = standRadius(CROSSFIRE_RADIUS) * 0.6
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2 - Math.PI / 2
    return {
      x: Math.round(CROSSFIRE_CENTER + Math.cos(angle) * ring),
      y: Math.round(CROSSFIRE_CENTER + Math.sin(angle) * ring),
    }
  })
}

// How far a player can move in a turn: null, anywhere on the arena, the first; then CROSSFIRE_REACH, and less each turn
// after, to a limit (so late in a game a player can hardly move at all).
export function crossfireReach(turn: number): number | null {
  if (turn <= 1) return null
  return Math.max(CROSSFIRE_MIN_REACH, CROSSFIRE_REACH - (turn - 2) * CROSSFIRE_REACH_SHRINK)
}

// A beam's half width in a turn (the first is turn 1): wider each turn, to a limit.
export function beamWidth(turn: number): number {
  return Math.min(CROSSFIRE_BEAM_MAX, CROSSFIRE_BEAM_BASE + Math.max(0, turn - 1) * CROSSFIRE_BEAM_GROWTH)
}

// The spot a player ends on when they ask for `to` from `from` (null, before the first turn): `to` if it is allowed,
// and if not, as far along the way to it as is, so within `reach` (null: no limit) of where they were and on the arena
// (of this `radius`; a `from` that is off it counts as the nearest spot that is on it). What the page shows as the spot
// is this too, so a page shows what the server will do.
export function clampSpot(from: Point | null, to: Point, reach: number | null, radius: number = CROSSFIRE_RADIUS): Point {
  const stand = standRadius(radius)
  const x = Number.isFinite(to.x) ? to.x : CROSSFIRE_CENTER
  const y = Number.isFinite(to.y) ? to.y : CROSSFIRE_CENTER
  if (from === null || reach === null) return keepInside({ x, y }, radius)
  const start = keepInside(from, radius)
  const dx = x - start.x
  const dy = y - start.y
  const length = Math.hypot(dx, dy)
  if (length === 0) return start
  // Both limits are discs that hold `start`, so the spots along the way that are allowed are the ones up to the first
  // to end: by the reach, and by the arena (the larger root of |start + t * (dx, dy) - middle| = the stand radius).
  let along = Math.min(1, reach / length)
  const fx = start.x - CROSSFIRE_CENTER
  const fy = start.y - CROSSFIRE_CENTER
  const a = dx * dx + dy * dy
  const b = fx * dx + fy * dy
  const c = fx * fx + fy * fy - stand * stand
  const discriminant = b * b - a * c
  if (discriminant >= 0) along = Math.min(along, Math.max(0, (-b + Math.sqrt(discriminant)) / a))
  return { x: start.x + dx * along, y: start.y + dy * along }
}

// ---------------------------------------------------------------------------- the beams

// How far a point is from a beam that starts at `from` and goes on for ever the way `angle` says (radians, as the
// canvas has them: clockwise from the right, since y goes down).
export function distanceToBeam(from: Point, angle: number, point: Point): number {
  const dx = Math.cos(angle)
  const dy = Math.sin(angle)
  const wx = point.x - from.x
  const wy = point.y - from.y
  const along = wx * dx + wy * dy
  // Behind where it starts, the nearest it gets is its start.
  if (along <= 0) return Math.hypot(wx, wy)
  return Math.abs(wx * dy - wy * dx)
}

// Whether a beam of half width `width` touches a player standing at `point`: whether any of their disc is in it.
export function beamTouches(from: Point, angle: number, point: Point, width: number): boolean {
  return distanceToBeam(from, angle, point) <= width + CROSSFIRE_PLAYER_RADIUS
}

// Where a beam from `from` leaves the arena (of this `radius`).
export function beamEnd(from: Point, angle: number, radius: number = CROSSFIRE_RADIUS): Point {
  const dx = Math.cos(angle)
  const dy = Math.sin(angle)
  const fx = from.x - CROSSFIRE_CENTER
  const fy = from.y - CROSSFIRE_CENTER
  const b = fx * dx + fy * dy
  const c = fx * fx + fy * fy - radius * radius
  const reach = -b + Math.sqrt(Math.max(0, b * b - c))
  return { x: from.x + dx * reach, y: from.y + dy * reach }
}

// ---------------------------------------------------------------------------- a turn

export type TurnPlayer = {
  id: string
  // Where they stand, or null on the first turn.
  at: Point | null
  // What they do: where to stand and which way to fire (the server makes one up for someone who did not plan).
  plan: { x: number; y: number; angle: number }
}

export type TurnResult = {
  id: string
  // Where they started the turn (nowhere, the first turn), once the arena had closed in on them.
  from: Point | null
  at: Point
  angle: number
  // Who their beam touched.
  hit: string[]
  // Whether anyone's beam touched them.
  out: boolean
}

// A turn: everyone moves to the spot they planned (as far as they may, and on the arena as it is this turn), then
// everyone fires from where they now are, all at once, so one hit by a beam is out even if they fired too. Everyone
// fires: an aim that is not a number is fired to the right.
export function runTurn(turn: number, players: readonly TurnPlayer[]): TurnResult[] {
  const reach = crossfireReach(turn)
  const radius = arenaRadius(turn)
  const width = beamWidth(turn)
  const moved = players.map((player) => {
    const from = player.at === null ? null : keepInside(player.at, radius)
    const at = clampSpot(from, player.plan, reach, radius)
    const angle = Number.isFinite(player.plan.angle) ? player.plan.angle : 0
    return { player, from, at, angle }
  })
  return moved.map(({ player, from, at, angle }) => {
    const hit = moved.filter((other) => other.player.id !== player.id && beamTouches(at, angle, other.at, width)).map((other) => other.player.id)
    const out = moved.some((other) => other.player.id !== player.id && beamTouches(other.at, other.angle, at, width))
    return { id: player.id, from, at, angle, hit, out }
  })
}

// ---------------------------------------------------------------------------- the result

// The last standing first, then whoever went out later ahead of whoever went out earlier; those who went out in the
// same turn share a place. Those still standing when it ends share the win.
export function rankCrossfire(players: ReadonlyArray<{ playerId: string; outTurn: number | null }>): Standing[] {
  const standing = players.filter((player) => player.outTurn === null).length
  return rankStandings(players.map(({ playerId, outTurn }) => {
    if (outTurn === null) return { playerId, score: Number.MAX_SAFE_INTEGER, detail: standing === 1 ? 'Last one standing' : 'Still standing' }
    return { playerId, score: outTurn, detail: `Out in turn ${outTurn}` }
  }), 'higher')
}
