import {
  coinCells,
  coinRecall,
  rankRecall,
  RECALL_COINS,
  RECALL_COUNTDOWN_MS,
  RECALL_GUESS_MS,
  RECALL_SHOW_MS,
  RECALL_SLACK_MS,
} from '../../../../packages/shared/src/minigames/coin-recall.js'
import { newSeed } from '../../../../packages/shared/src/random.js'
import { defineServerMinigame } from '../minigame.js'

type Guesser = { cells: Set<number>; correct: number; doneMs: number | null }

// Coin Recall on the server: it picks the board (as a seed), takes everyone's guesses once the coins are hidden, and
// counts the coins each found.
export default defineServerMinigame(coinRecall, (ctx) => {
  const seed = newSeed(ctx.random)
  const coins = new Set(coinCells(seed))
  const guessers = new Map<string, Guesser>(ctx.players.map((player) => [player.id, { cells: new Set(), correct: 0, doneMs: null }]))
  const guessFrom = RECALL_COUNTDOWN_MS + RECALL_SHOW_MS
  let sentAt = 0
  let over = false

  const end = (): void => {
    if (over) return
    over = true
    ctx.finish(rankRecall([...guessers].map(([playerId, guesser]) => ({ playerId, correct: guesser.correct, doneMs: guesser.doneMs }))))
  }
  const everyoneDone = (): boolean => ctx.activePlayerIds().every((id) => (guessers.get(id)?.cells.size ?? RECALL_COINS) >= RECALL_COINS)

  return {
    start() {
      sentAt = ctx.now()
      ctx.broadcast('round', { seed, countdownMs: RECALL_COUNTDOWN_MS, showMs: RECALL_SHOW_MS, guessMs: RECALL_GUESS_MS })
      ctx.after(guessFrom + RECALL_GUESS_MS + RECALL_SLACK_MS * 2, end)
    },
    message(playerId, message) {
      const guesser = guessers.get(playerId)
      if (over || !guesser || message.type !== 'guess') return
      const since = ctx.now() - sentAt
      // Not while the coins are still showing (nor before), not twice, and no more than there are coins.
      if (since < guessFrom - RECALL_SLACK_MS || guesser.cells.has(message.data.cell) || guesser.cells.size >= RECALL_COINS) return
      guesser.cells.add(message.data.cell)
      if (coins.has(message.data.cell)) guesser.correct += 1
      if (guesser.cells.size === RECALL_COINS) guesser.doneMs = Math.max(0, Math.round(since - guessFrom))
      ctx.broadcast('guessed', { playerId, guesses: guesser.cells.size })
      if (everyoneDone()) end()
    },
    playerLeft(playerId) {
      guessers.delete(playerId)
      if (!over && everyoneDone()) end()
    },
  }
})
