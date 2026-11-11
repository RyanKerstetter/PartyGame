import { z } from 'zod'
import { BracketSchema } from '../bracket.js'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message } from '../minigame.js'

// Robot Rumble: a knockout tournament of one-against-one robot boxing matches. The two robots stand toe to toe, always
// in reach. The first to land five hits wins a match.
//
// - A jab is quick, and hits anyone who is not blocking. A jab into a block stuns the jabber for a second, long enough
//   for the blocker to jab back.
// - An uppercut goes through a block, but winds up for a moment first, and a jab that lands in that moment stops it.
// - So a block beats a jab, a jab beats an uppercut, and an uppercut beats a block.
// - Dropping a guard takes a moment: a robot cannot attack until GUARD_DROP_MS after it stops blocking (an attack
//   pressed while blocking starts that much later). With that, an uppercut winds up too fast for anyone blocking to
//   see it, let go and jab it first: a blocker has to guess it is coming, not react to it.
// - A robot that is hit is stunned for a moment, and loses whatever it was doing.
//
// The tournament runs as Slingshot's does (packages/shared/src/bracket.ts): every match of a round at once, with
// everyone not in one watching. The server runs every match on its tick from what each page holds and presses. Each
// page turns the ring round so its own robot is on the left.

export const RUMBLE_WIDTH = 900
export const RUMBLE_HEIGHT = 440
export const RUMBLE_HITS_TO_WIN = 5
// How long a robot is stunned when a jab hits it, when an uppercut does, and when it jabs into a block. Stunned, it
// cannot block or attack.
export const ROBOT_JAB_STUN_MS = 250
export const ROBOT_UPPERCUT_STUN_MS = 450
export const ROBOT_BLOCKED_STUN_MS = 1_000
// How long after it stops blocking a robot can attack.
export const GUARD_DROP_MS = 150

export type AttackKind = 'jab' | 'uppercut'

// Each attack: how long it winds up before it lands, and how long it takes all told.
export const ATTACKS: Readonly<Record<AttackKind, { windUp: number; total: number }>> = {
  jab: { windUp: 120, total: 400 },
  uppercut: { windUp: 200, total: 700 },
}

// Where each side's robot stands on the ring.
export const ROBOT_X: Readonly<Record<0 | 1, number>> = { 0: 360, 1: 540 }

export const RUMBLE_BRACKET_MS = 6_000
export const RUMBLE_COUNTDOWN_MS = 3_000
export const RUMBLE_MATCH_MS = 60_000
// If it is level when time is up, the next hit wins. If there is none in this long, a coin does.
export const RUMBLE_OVERTIME_MS = 20_000
// How long a round's results are shown before the bracket.
export const RUMBLE_RESULT_MS = 2_500

export type Side = 0 | 1

const RunTime = z.number().int().nonnegative()

const RobotSchema = z.object({
  blocking: z.boolean(),
  // The attack it is making and how far into it (ms), or null.
  attack: z.enum(['jab', 'uppercut']).nullable(),
  attackMs: z.number().int().nonnegative(),
  // How much longer it is stunned (ms).
  stunMs: z.number().int().nonnegative(),
  // Hits it has landed, and jabs of the other's it has blocked.
  hits: z.number().int().nonnegative(),
  blocks: z.number().int().nonnegative(),
})

export const robotRumble = defineMinigame({
  id: 'robot-rumble',
  name: 'Robot Rumble',
  summary: 'Knockout tournament of robot boxing: jab, uppercut and block. First to land five hits wins the match.',
  controls: 'J or Space jabs, K uppercuts, hold S or ↓ to block. Block beats jab, jab beats uppercut, uppercut beats block.',
  minPlayers: 2,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 60,
  protocol: {
    toServer: {
      // Whether the player is holding block: set every frame, the newest sent up to 60 times a second. `seq` numbers
      // each change, so an older one that arrives late is not taken.
      input: message(z.object({ seq: z.number().int().nonnegative(), block: z.boolean() }), delivery.latest(60)),
      // An attack: it must arrive, once. `n` numbers them.
      attack: message(z.object({ n: z.number().int().positive(), kind: z.enum(['jab', 'uppercut']) }), delivery.acked),
    },
    toClient: {
      // The tournament so far and what is on (as in Slingshot): `version` says which is newest.
      bracket: message(z.object({
        version: z.number().int().nonnegative(),
        bracket: BracketSchema,
        phase: z.enum(['bracket', 'playing', 'done']),
        phaseFrom: RunTime,
        playFrom: RunTime,
      }), delivery.acked),
    },
    snapshot: {
      hz: 30,
      schema: z.object({
        elapsedMs: RunTime,
        matches: z.array(z.object({
          slot: z.number().int().nonnegative(),
          // The first player of the match (on the left of the ring) and the second.
          robots: z.tuple([RobotSchema, RobotSchema]),
          overtime: z.boolean(),
          winner: z.string().nullable(),
        })),
      }),
    },
  },
})

export type Robot = {
  blocking: boolean
  // The attack it is making. One pressed while it was blocking starts (winds up from) a little after it was pressed.
  attack: { kind: AttackKind; startedAt: number; landed: boolean } | null
  stunnedUntil: number
  // Until when its guard is still dropping, after it stopped blocking: it cannot start an attack before then.
  guardUntil: number
  hits: number
  blocks: number
}

export function newRobot(): Robot {
  return { blocking: false, attack: null, stunnedUntil: 0, guardUntil: 0, hits: 0, blocks: 0 }
}

// Whether the player's block applies now: not while stunned, nor in the middle of an attack. Letting go of it starts
// the guard dropping.
export function applyBlock(robot: Robot, block: boolean, now: number): void {
  const blocking = block && now >= robot.stunnedUntil && robot.attack === null
  if (robot.blocking && !blocking) robot.guardUntil = Math.max(robot.guardUntil, now + GUARD_DROP_MS)
  robot.blocking = blocking
}

// Whether a robot can start an attack now: not stunned, and not in the middle of one. (One that is blocking drops its
// guard to attack, which takes a moment.)
export function canAttack(robot: Robot, now: number): boolean {
  return now >= robot.stunnedUntil && robot.attack === null
}

// When an attack pressed now winds up from: now, or once the robot's guard has dropped.
export function attackStart(robot: Pick<Robot, 'blocking' | 'guardUntil'>, now: number): number {
  return robot.blocking ? now + GUARD_DROP_MS : Math.max(now, robot.guardUntil)
}

export function startAttack(robot: Robot, kind: AttackKind, now: number): boolean {
  if (!canAttack(robot, now)) return false
  const startedAt = attackStart(robot, now)
  robot.attack = { kind, startedAt, landed: false }
  robot.blocking = false
  robot.guardUntil = Math.max(robot.guardUntil, startedAt)
  return true
}

export type Exchange = { attacker: Side; kind: AttackKind; result: 'hit' | 'blocked' }

// What an attack does to the other robot as it was when it landed: an uppercut goes through a block, a jab does not.
function judge(kind: AttackKind, other: { blocking: boolean }): Exchange['result'] {
  return kind === 'jab' && other.blocking ? 'blocked' : 'hit'
}

// Lands every attack whose wind-up is over at `now`, and finishes those that are done. Two attacks that land at once
// are both judged by how things were before either: they trade hits. Robots are changed in place. Returns what
// happened.
export function resolveAttacks(robots: [Robot, Robot], now: number): Exchange[] {
  const before = robots.map((robot) => ({ blocking: robot.blocking }))
  const exchanges: Exchange[] = []
  for (const side of [0, 1] as const) {
    const attack = robots[side].attack
    if (!attack || attack.landed || now - attack.startedAt < ATTACKS[attack.kind].windUp) continue
    attack.landed = true
    exchanges.push({ attacker: side, kind: attack.kind, result: judge(attack.kind, before[side === 0 ? 1 : 0]) })
  }
  for (const { attacker, kind, result } of exchanges) {
    const robot = robots[attacker]
    const other = robots[attacker === 0 ? 1 : 0]
    if (result === 'hit') {
      robot.hits += 1
      other.attack = null
      other.blocking = false
      other.stunnedUntil = Math.max(other.stunnedUntil, now + (kind === 'jab' ? ROBOT_JAB_STUN_MS : ROBOT_UPPERCUT_STUN_MS))
    } else {
      other.blocks += 1
      robot.attack = null
      robot.stunnedUntil = now + ROBOT_BLOCKED_STUN_MS
    }
  }
  for (const robot of robots) {
    if (robot.attack && now - robot.attack.startedAt >= ATTACKS[robot.attack.kind].total) robot.attack = null
  }
  return exchanges
}
