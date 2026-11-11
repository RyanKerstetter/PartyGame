import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'
import { seededRandom } from '../random.js'

// Coin Recall: an 11 by 11 board of squares, some with a gold coin on. Everyone sees the same board for a few seconds,
// then the squares close. Each player then has as many guesses as there were coins: they mark the squares they
// remember coins on, one at a time, and each guess is final. Whoever found the most coins wins; of those level,
// whoever finished guessing sooner.
//
// Where the coins are is made on both sides from a seed. The server keeps every guess and counts the coins found.

export const RECALL_SIZE = 11
export const RECALL_CELLS = RECALL_SIZE * RECALL_SIZE
export const RECALL_COINS = 20
export const RECALL_COUNTDOWN_MS = 3_000
// How long the coins are shown, and how long there is to guess once they are hidden.
export const RECALL_SHOW_MS = 3_000
export const RECALL_GUESS_MS = 30_000
// Allowance for timers on the two sides not firing exactly when asked.
export const RECALL_SLACK_MS = 300

const Cell = z.number().int().min(0).max(RECALL_CELLS - 1)

export const coinRecall = defineMinigame({
  id: 'coin-recall',
  name: 'Coin Recall',
  summary: `Remember where the gold coins are on an 11 × 11 board, then find them: ${RECALL_COINS} guesses. Most found wins.`,
  controls: `Watch the board for ${RECALL_SHOW_MS / 1000} seconds, then click the squares you remember coins on. Each guess is final.`,
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,
  protocol: {
    toServer: {
      // A square guessed. Each must arrive, once.
      guess: message(z.object({ cell: Cell }), delivery.acked),
    },
    toClient: {
      // The board: its seed, and how long the countdown, the showing and the guessing are, from when it arrives.
      round: message(z.object({
        seed: z.number().int().nonnegative(),
        countdownMs: z.number().int().nonnegative(),
        showMs: z.number().int().positive(),
        guessMs: z.number().int().positive(),
      }), delivery.reliable),
      // How many guesses someone has made (not where, nor how many were right).
      guessed: message(z.object({ playerId: z.string(), guesses: z.number().int().nonnegative() }), delivery.reliable),
    },
  },
})

// Which squares have coins, from the seed: RECALL_COINS of them, all different.
export function coinCells(seed: number): number[] {
  const random = seededRandom(seed)
  const cells = Array.from({ length: RECALL_CELLS }, (_, cell) => cell)
  for (let index = cells.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1))
    ;[cells[index], cells[other]] = [cells[other], cells[index]]
  }
  return cells.slice(0, RECALL_COINS).sort((a, b) => a - b)
}

export type RecallRecord = {
  playerId: string
  correct: number
  // How long into the guessing they made their last guess, if they made them all.
  doneMs: number | null
}

// The most coins found first; of those level, whoever finished guessing sooner (not finishing counts as the whole
// time).
export function rankRecall(records: readonly RecallRecord[]): Standing[] {
  return rankStandings(records.map(({ playerId, correct, doneMs }) => ({
    playerId,
    score: correct * 1e6 - Math.round(doneMs ?? RECALL_GUESS_MS),
    detail: `${correct} of ${RECALL_COINS} coins`,
  })), 'higher')
}
