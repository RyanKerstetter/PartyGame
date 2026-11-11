import { z } from 'zod'
import { BracketSchema } from '../bracket.js'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message } from '../minigame.js'

// Quick Draw: a knockout tournament of duels, two cowboys at a time. Each duel is played in rounds: "ready", then a
// wait of a random length, then DRAW, and whoever fires first after it wins the round. Fire before DRAW and it is a
// false start: the round goes to the other. The first to win QUICK_DRAW_WINS rounds wins the duel.
//
// A round is decided as soon as someone fires: QUICK_DRAW_GRACE_MS after the first shot reaches the server (in case
// the other fired sooner but, further away, was heard later), or at once for a false start.
//
// The tournament runs as Slingshot's does (packages/shared/src/bracket.ts): every duel of a round at once, with
// everyone not in one watching. As in Split Second, each page times its own player, from the frame it showed DRAW on
// to the press (the event's own time stamp), so how far a player is from the server does not count. A press within
// QUICK_DRAW_MIN_REACTION_MS of DRAW is a false start too, as in a sprint: nobody reacts that fast, so they guessed.
// The server also counts as a false start any press that reaches it before DRAW could have been shown, and no
// reaction can be longer than it could be.

export const QUICK_DRAW_WINS = 3
// A duel that has gone this many rounds is settled by who has won more (or a coin).
export const QUICK_DRAW_MAX_ROUNDS = 9
// "Ready" before the wait, the shortest and longest wait, and how long after DRAW there is to fire.
export const QUICK_DRAW_READY_MS = 1_500
export const QUICK_DRAW_MIN_WAIT_MS = 1_500
export const QUICK_DRAW_MAX_WAIT_MS = 5_000
export const QUICK_DRAW_PRESS_MS = 2_000
export const QUICK_DRAW_MIN_REACTION_MS = 100
// Allowance for timers on the two sides not firing exactly when asked.
export const QUICK_DRAW_SLACK_MS = 250
// How long after the first shot reaches the server a round is decided: a shot fired sooner can take a little longer
// to arrive from a player further away.
export const QUICK_DRAW_GRACE_MS = 150
// How long a round's result is shown before the next; before a tournament round's first duel; and the bracket.
export const QUICK_DRAW_RESULT_MS = 2_500
export const QUICK_DRAW_INTRO_MS = 1_500
export const QUICK_DRAW_BRACKET_MS = 6_000

const RunTime = z.number().int().nonnegative()
const DuelRound = z.number().int().min(1).max(QUICK_DRAW_MAX_ROUNDS)
const Slot = z.number().int().nonnegative()
const Score = z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()])

export const quickDraw = defineMinigame({
  id: 'quick-draw',
  name: 'Quick Draw',
  summary: `A knockout tournament of duels: wait for DRAW, then fire first. First to ${QUICK_DRAW_WINS} rounds wins the duel.`,
  controls: 'Press Space, or click, the moment it says DRAW. Not before: a false start gives the round away.',
  minPlayers: 2,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,
  protocol: {
    toServer: {
      // A shot in the player's duel: before DRAW (`early`), or how long after it, on the page. It must arrive, once.
      press: message(z.object({
        round: DuelRound,
        early: z.boolean(),
        reactionMs: z.number().finite().nonnegative().max(60_000),
      }), delivery.acked),
    },
    toClient: {
      // The tournament so far and what is on (as in Slingshot): `version` says which is newest.
      bracket: message(z.object({
        version: z.number().int().nonnegative(),
        bracket: BracketSchema,
        phase: z.enum(['bracket', 'playing', 'done']),
        phaseFrom: RunTime,
      }), delivery.acked),
      // A round of a duel (its slot in the tournament round): how long the ready and the wait are (so DRAW comes at the
      // same moment on every page, from when this arrives), how long there is to fire, and the score so far.
      duel: message(z.object({
        slot: Slot,
        round: DuelRound,
        readyMs: z.number().int().nonnegative(),
        waitMs: z.number().int().nonnegative(),
        pressMs: z.number().int().positive(),
        score: Score,
      }), delivery.reliable),
      // How a round of a duel went: each player's shot, who won it (null if nobody did), the score, and the duel's
      // winner once there is one.
      result: message(z.object({
        slot: Slot,
        round: DuelRound,
        shots: z.array(z.object({
          playerId: z.string(),
          // How long after DRAW they fired, or null if they did not (or false-started).
          reactionMs: z.number().nullable(),
          falseStart: z.boolean(),
        })),
        winner: z.string().nullable(),
        score: Score,
        duelWinner: z.string().nullable(),
      }), delivery.reliable),
    },
  },
})

// A wait in whole milliseconds, from the shortest to the longest.
export function pickWait(random: () => number): number {
  return QUICK_DRAW_MIN_WAIT_MS + Math.floor(random() * (QUICK_DRAW_MAX_WAIT_MS - QUICK_DRAW_MIN_WAIT_MS + 1))
}

// Whether a press is a false start: before DRAW, or too soon after it to be a reaction.
export function isFalseStart(early: boolean, reactionMs: number): boolean {
  return early || reactionMs < QUICK_DRAW_MIN_REACTION_MS
}

export type Shot = { playerId: string; reactionMs: number | null; falseStart: boolean }

// Who wins a round of a duel: whoever fired first after DRAW; or, if only one of them fired in time, them; or, if one
// false-started and the other did not, the other. Nobody wins one where both false-started, neither fired, or both
// fired at exactly the same moment: it is played again.
export function roundWinner(shots: readonly [Shot, Shot]): string | null {
  const [a, b] = shots
  const fired = (shot: Shot): boolean => !shot.falseStart && shot.reactionMs !== null
  if (fired(a) && fired(b)) return a.reactionMs! < b.reactionMs! ? a.playerId : b.reactionMs! < a.reactionMs! ? b.playerId : null
  if (fired(a)) return a.playerId
  if (fired(b)) return b.playerId
  if (a.falseStart !== b.falseStart) return a.falseStart ? b.playerId : a.playerId
  return null
}
