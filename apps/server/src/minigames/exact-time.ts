import {
  EXACT_TIME_COUNTDOWN_MS,
  EXACT_TIME_OVERTIME_MS,
  EXACT_TIME_SLACK_MS,
  exactTime,
  latestPossibleMs,
  pickTarget,
  rankPresses,
} from '../../../../packages/shared/src/minigames/exact-time.js'
import { defineServerMinigame } from '../minigame.js'

// Split Second on the server: it picks the time, collects one press from each player, and when everyone has pressed
// (or the time to press is up) shows everyone's and ranks them.
export default defineServerMinigame(exactTime, (ctx) => {
  const targetMs = pickTarget(ctx.random)
  const timeoutMs = targetMs + EXACT_TIME_OVERTIME_MS
  const presses = new Map<string, number>()
  let roundSentAt = 0
  let over = false

  const everyonePressed = (): boolean => ctx.activePlayerIds().every((id) => presses.has(id))

  const reveal = (): void => {
    if (over) return
    over = true
    const results = ctx.players.map((player) => ({ playerId: player.id, elapsedMs: presses.get(player.id) ?? null }))
    ctx.broadcast('reveal', { targetMs, presses: results })
    ctx.finish(rankPresses(targetMs, results))
  }

  return {
    start() {
      roundSentAt = ctx.now()
      ctx.broadcast('round', { targetMs, countdownMs: EXACT_TIME_COUNTDOWN_MS, timeoutMs })
      ctx.after(EXACT_TIME_COUNTDOWN_MS + timeoutMs + EXACT_TIME_SLACK_MS * 2, reveal)
    },
    message(playerId, message) {
      if (over || message.type !== 'press' || presses.has(playerId)) return
      // A press can be no later than the server could have seen it be (see `latestPossibleMs`); a page that says it
      // is gets the latest it could truly be.
      const latest = latestPossibleMs(ctx.now() - roundSentAt)
      if (latest < 0) return
      presses.set(playerId, Math.min(message.data.elapsedMs, latest))
      ctx.broadcast('pressed', { playerId })
      if (everyonePressed()) reveal()
    },
    playerLeft() {
      if (!over && presses.size > 0 && everyonePressed()) reveal()
    },
  }
})
