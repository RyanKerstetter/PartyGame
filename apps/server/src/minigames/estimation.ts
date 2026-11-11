import {
  ESTIMATE_GUESS_LIMITS,
  ESTIMATE_GUESS_MS,
  ESTIMATE_READY_MS,
  ESTIMATE_REVEAL_MS,
  ESTIMATE_ROUNDS,
  ESTIMATE_SHOW_MS,
  ESTIMATE_SLACK_MS,
  estimation,
  percentOff,
  pickRounds,
  rankEstimates,
} from '../../../../packages/shared/src/minigames/estimation.js'
import { defineServerMinigame } from '../minigame.js'

// Estimation on the server: it picks the rounds, sends each, collects one guess from everyone, and shows them all.
export default defineServerMinigame(estimation, (ctx) => {
  const rounds = pickRounds(ctx.random)
  const offs = new Map<string, number[]>(ctx.players.map((player) => [player.id, []]))
  let index = -1
  let guesses = new Map<string, number>()
  let open = false
  let over = false
  let cancelDeadline: () => void = () => {}

  const end = (): void => {
    if (over) return
    over = true
    const present = new Set(ctx.activePlayerIds())
    ctx.finish(rankEstimates([...offs].filter(([id]) => present.has(id)).map(([playerId, list]) => ({ playerId, offs: list })), ESTIMATE_ROUNDS))
  }

  const nextRound = (): void => {
    index += 1
    if (index >= rounds.length) {
      end()
      return
    }
    const { kind, truth, seed } = rounds[index]
    guesses = new Map()
    open = true
    ctx.broadcast('round', {
      round: index + 1,
      kind,
      truth,
      seed,
      readyMs: ESTIMATE_READY_MS,
      showMs: ESTIMATE_SHOW_MS[kind],
      guessMs: ESTIMATE_GUESS_MS,
    })
    cancelDeadline = ctx.after(ESTIMATE_READY_MS + ESTIMATE_SHOW_MS[kind] + ESTIMATE_GUESS_MS + ESTIMATE_SLACK_MS, reveal)
  }

  const reveal = (): void => {
    if (!open) return
    open = false
    cancelDeadline()
    const { kind, truth } = rounds[index]
    const results = ctx.activePlayerIds().map((playerId) => {
      const value = guesses.get(playerId) ?? null
      const off = percentOff(value, truth)
      offs.get(playerId)?.push(off)
      return { playerId, value, off }
    })
    ctx.broadcast('reveal', { round: index + 1, kind, truth, guesses: results })
    ctx.after(ESTIMATE_REVEAL_MS, nextRound)
  }

  return {
    start() {
      nextRound()
    },
    message(playerId, message) {
      if (!open || message.type !== 'guess' || message.data.round !== index + 1 || guesses.has(playerId)) return
      const { min, max } = ESTIMATE_GUESS_LIMITS[rounds[index].kind]
      guesses.set(playerId, Math.min(max, Math.max(min, Math.round(message.data.value))))
      ctx.broadcast('guessed', { round: index + 1, playerId })
      if (ctx.activePlayerIds().every((id) => guesses.has(id))) reveal()
    },
    playerLeft() {
      if (open && ctx.activePlayerIds().every((id) => guesses.has(id))) reveal()
    },
  }
})
