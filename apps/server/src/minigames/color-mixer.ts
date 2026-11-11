import {
  colorMatch,
  colorMixer,
  MIXER_MIX_MS,
  MIXER_READY_MS,
  MIXER_REVEAL_MS,
  MIXER_ROUNDS,
  MIXER_SLACK_MS,
  pickTarget,
  rankMixes,
  type Rgb,
} from '../../../../packages/shared/src/minigames/color-mixer.js'
import { defineServerMinigame } from '../minigame.js'

// Color Mixer on the server: it picks each round's target, takes one colour from everyone, and scores them.
export default defineServerMinigame(colorMixer, (ctx) => {
  const matches = new Map<string, number[]>(ctx.players.map((player) => [player.id, []]))
  let round = 0
  let target: Rgb = [0, 0, 0]
  let mixes = new Map<string, Rgb>()
  let open = false
  let over = false
  let cancelDeadline: () => void = () => {}

  const end = (): void => {
    if (over) return
    over = true
    const present = new Set(ctx.activePlayerIds())
    ctx.finish(rankMixes([...matches].filter(([id]) => present.has(id)).map(([playerId, list]) => ({ playerId, matches: list })), MIXER_ROUNDS))
  }

  const nextRound = (): void => {
    if (round >= MIXER_ROUNDS) {
      end()
      return
    }
    round += 1
    target = pickTarget(ctx.random)
    mixes = new Map()
    open = true
    ctx.broadcast('round', { round, target, readyMs: MIXER_READY_MS, mixMs: MIXER_MIX_MS })
    cancelDeadline = ctx.after(MIXER_READY_MS + MIXER_MIX_MS + MIXER_SLACK_MS, reveal)
  }

  const reveal = (): void => {
    if (!open) return
    open = false
    cancelDeadline()
    const results = ctx.activePlayerIds().map((playerId) => {
      const rgb = mixes.get(playerId) ?? null
      const match = rgb ? colorMatch(rgb, target) : 0
      matches.get(playerId)?.push(match)
      return { playerId, rgb, match }
    })
    ctx.broadcast('reveal', { round, target, mixes: results })
    ctx.after(MIXER_REVEAL_MS, nextRound)
  }

  return {
    start() {
      nextRound()
    },
    message(playerId, message) {
      if (!open || message.type !== 'lock' || message.data.round !== round || mixes.has(playerId)) return
      mixes.set(playerId, message.data.rgb)
      ctx.broadcast('locked', { round, playerId })
      if (ctx.activePlayerIds().every((id) => mixes.has(id))) reveal()
    },
    playerLeft() {
      if (open && ctx.activePlayerIds().every((id) => mixes.has(id))) reveal()
    },
  }
})
