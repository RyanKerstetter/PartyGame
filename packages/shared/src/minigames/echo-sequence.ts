import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'
import { seededRandom } from '../random.js'

// Echo Sequence: nine plain pads in a three by three grid, each with a note of its own. Each round a sequence of them
// lights up and plays, and everyone repeats it; the next round it is the same with one more on the end, played a
// little faster.
// The first mistake (or running out of time) puts a player out. The last one in wins; alone, see how far you get.
// Players who got equally far are told apart by speed: whoever repeated the last sequence they got right faster
// (from when it finished playing to their last press) comes out ahead.
//
// Everyone gets the same sequence, made on both sides from a seed. Each page plays it and takes its player's presses
// on its own clock, from when the round arrives, and sends them with how long they took; the server checks them (and
// that nobody took less time than there has been, all told).

export const ECHO_PADS = 9
export const ECHO_START_LENGTH = 3
export const ECHO_MAX_LENGTH = 30
export const ECHO_INTRO_MS = 1_000
// Before a sequence plays, and between a round's result and the next.
export const ECHO_LEAD_MS = 500
export const ECHO_BETWEEN_MS = 1_000
// Allowance for timers on the two sides not firing exactly when asked.
export const ECHO_SLACK_MS = 400
// No answer takes longer than this (the most time anyone is given is a little under a minute).
export const ECHO_MAX_ANSWER_MS = 120_000

const Round = z.number().int().min(1).max(ECHO_MAX_LENGTH)
const Pad = z.number().int().min(0).max(ECHO_PADS - 1)

export const echoSequence = defineMinigame({
  id: 'echo-sequence',
  name: 'Echo Sequence',
  summary: 'Watch the pads light up and play, then repeat the pattern. It grows each round; one mistake and you are out.',
  controls: 'Click the pads in the order they lit up (or press 1 to 9: left to right, top row first).',
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,
  protocol: {
    toServer: {
      // The pads the player pressed, in order: all of them, or up to their mistake, or as far as they got in time. And
      // how long it took on the page, from when the sequence finished playing to the last press (for a tie).
      answer: message(z.object({
        round: Round,
        pads: z.array(Pad).max(ECHO_MAX_LENGTH),
        ms: z.number().finite().nonnegative().max(ECHO_MAX_ANSWER_MS),
      }), delivery.acked),
    },
    toClient: {
      round: message(z.object({
        round: Round,
        length: z.number().int().positive(),
        seed: z.number().int().nonnegative(),
        leadMs: z.number().int().nonnegative(),
        stepMs: z.number().int().positive(),
        inputMs: z.number().int().positive(),
        // Who is still in, and so repeats it.
        players: z.array(z.string()),
      }), delivery.reliable),
      result: message(z.object({ round: Round, passed: z.array(z.string()), failed: z.array(z.string()) }), delivery.reliable),
    },
  },
})

// How long each pad of a sequence this long is shown for: quicker as it grows.
export function echoStepMs(length: number): number {
  return Math.max(220, 430 - length * 12)
}

// The time to repeat a sequence grows a little faster than the sequence does (semi-quadratically), as it is harder to
// hold a long one in your head than to press it: BASE + LINEAR × length + QUADRATIC × length². With QUADRATIC at 0 it is
// the plain straight line (a fixed time per pad); the more QUADRATIC, the more each extra pad adds to the time.
//   BASE       a head start, whatever the length, to find the pads and begin.
//   LINEAR     the time every pad adds, so the first rounds' feel.
//   QUADRATIC  how much more each pad adds than the one before, so the late rounds' feel.
// Each extra pad adds LINEAR + QUADRATIC × (2 × length + 1) ms.
export const ECHO_INPUT_BASE_MS = 2_000
export const ECHO_INPUT_LINEAR_MS = 600
export const ECHO_INPUT_QUADRATIC_MS = 30

// How long there is to repeat a sequence this long (a whole number of milliseconds, as the protocol wants).
export function echoInputMs(length: number): number {
  return Math.round(ECHO_INPUT_BASE_MS + ECHO_INPUT_LINEAR_MS * length + ECHO_INPUT_QUADRATIC_MS * length * length)
}

// The first `length` pads of a game's sequence: each round's is the last round's with one more on the end. No pad
// comes twice in a row, so every step is plain to see.
export function echoPads(seed: number, length: number): number[] {
  const random = seededRandom(seed)
  const pads: number[] = []
  while (pads.length < length) {
    const previous = pads.at(-1)
    let pad = Math.floor(random() * (previous === undefined ? ECHO_PADS : ECHO_PADS - 1))
    if (previous !== undefined && pad >= previous) pad += 1
    pads.push(pad)
  }
  return pads
}

// The longest sequence repeated first, and of those who got equally far, whoever took less time to repeat the last
// sequence they got right (`ms`, null if they got none). Only those who got equally far, and took exactly as long, share
// a place.
export function rankEcho(records: ReadonlyArray<{ playerId: string; best: number; out: boolean; ms: number | null }>): Standing[] {
  const left = records.filter((record) => !record.out).length
  return rankStandings(records.map(({ playerId, best, out, ms }) => {
    const took = best === 0 || ms === null ? '' : `${(ms / 1000).toFixed(2)} s`
    return {
      playerId,
      // The length is what counts (a player still in is half a length ahead of one who is out at the same length), and
      // the time breaks a tie: a whole number of milliseconds, never as much as the million that stands for a length.
      score: (best + (out ? 0 : 0.5)) * 1_000_000 - (best === 0 ? 0 : Math.round(ms ?? 0)),
      detail: !out && left === 1 && records.length > 1
        ? `Last one in (${best} long${took ? `, ${took}` : ''})`
        : best === 0 ? 'Missed the first' : `Repeated ${best} long${took ? ` in ${took}` : ''}`,
    }
  }), 'higher')
}
