import {
  COLOR_CLASH_COUNTDOWN_MS,
  COLOR_CLASH_SLACK_MS,
  COLOR_CLASH_TIMEOUT_MS,
  COLOR_CLASH_WORDS,
  colorClash,
  isMatch,
  latestPossibleMs,
  makeCards,
  rankClash,
} from '../../../../packages/shared/src/minigames/color-clash.js'
import { newSeed } from '../../../../packages/shared/src/random.js'
import { defineServerMinigame } from '../minigame.js'

type Answer = { accept: boolean; ms: number }

// Color Clash on the server: it picks the words (as a seed), collects every player's answers, and when everyone has
// answered them all (or the time is up) ranks them by mistakes, then time.
export default defineServerMinigame(colorClash, (ctx) => {
  const seed = newSeed(ctx.random)
  const cards = makeCards(seed)
  const answers = new Map<string, Map<number, Answer>>(ctx.players.map((player) => [player.id, new Map()]))
  let roundSentAt = 0
  let over = false

  const doneAll = (playerId: string): boolean => (answers.get(playerId)?.size ?? 0) === COLOR_CLASH_WORDS
  const everyoneDone = (): boolean => ctx.activePlayerIds().every(doneAll)

  const end = (): void => {
    if (over) return
    over = true
    ctx.finish(rankClash(ctx.players.map((player) => {
      const mine = [...(answers.get(player.id) ?? new Map<number, Answer>())]
      return {
        playerId: player.id,
        answered: mine.length,
        mistakes: mine.filter(([index, answer]) => answer.accept !== isMatch(cards[index])).length,
        // Their time is when they answered the last word.
        ms: doneAll(player.id) ? Math.max(...mine.map(([, answer]) => answer.ms)) : null,
      }
    })))
  }

  return {
    start() {
      roundSentAt = ctx.now()
      ctx.broadcast('round', { seed, countdownMs: COLOR_CLASH_COUNTDOWN_MS, timeoutMs: COLOR_CLASH_TIMEOUT_MS })
      ctx.after(COLOR_CLASH_COUNTDOWN_MS + COLOR_CLASH_TIMEOUT_MS + COLOR_CLASH_SLACK_MS * 2, end)
    },
    message(playerId, message) {
      const mine = answers.get(playerId)
      if (over || !mine || message.type !== 'answer' || mine.has(message.data.index)) return
      // No answer can be later than the server could have seen it be; a page that says it was gets the latest it
      // could truly be.
      const latest = latestPossibleMs(ctx.now() - roundSentAt)
      if (latest < 0) return
      mine.set(message.data.index, { accept: message.data.accept, ms: Math.min(message.data.ms, latest) })
      ctx.broadcast('progress', { playerId, done: mine.size })
      if (everyoneDone()) end()
    },
    playerLeft() {
      if (!over && everyoneDone()) end()
    },
  }
})
