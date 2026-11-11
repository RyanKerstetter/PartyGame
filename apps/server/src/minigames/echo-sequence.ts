import {
  ECHO_BETWEEN_MS,
  ECHO_INTRO_MS,
  ECHO_LEAD_MS,
  ECHO_MAX_LENGTH,
  ECHO_SLACK_MS,
  ECHO_START_LENGTH,
  echoInputMs,
  echoPads,
  echoSequence,
  echoStepMs,
  rankEcho,
} from '../../../../packages/shared/src/minigames/echo-sequence.js'
import { newSeed } from '../../../../packages/shared/src/random.js'
import { defineServerMinigame } from '../minigame.js'

type Echoer = { best: number; out: boolean }

// Echo Sequence on the server: it runs the rounds, each a pad longer, checks everyone's answer, and puts out whoever
// got it wrong (or did not finish in time).
export default defineServerMinigame(echoSequence, (ctx) => {
  const seed = newSeed(ctx.random)
  const records = new Map<string, Echoer>(ctx.players.map((player) => [player.id, { best: 0, out: false }]))
  let round = 0
  let length = 0
  let answers = new Map<string, boolean>()
  let open = false
  let over = false
  let cancelDeadline: () => void = () => {}

  const stillIn = (): string[] => ctx.activePlayerIds().filter((id) => records.get(id)?.out === false)

  const end = (): void => {
    if (over) return
    over = true
    const present = new Set(ctx.activePlayerIds())
    ctx.finish(rankEcho([...records].filter(([id]) => present.has(id)).map(([playerId, record]) => ({ playerId, ...record }))))
  }

  const nextRound = (): void => {
    const playing = stillIn()
    // Alone, until a mistake; together, until one is left.
    if (playing.length === 0 || (ctx.players.length > 1 && playing.length <= 1) || round >= ECHO_MAX_LENGTH - ECHO_START_LENGTH + 1) {
      end()
      return
    }
    round += 1
    length = ECHO_START_LENGTH + round - 1
    answers = new Map()
    open = true
    const stepMs = echoStepMs(length)
    const inputMs = echoInputMs(length)
    ctx.broadcast('round', { round, length, seed, leadMs: ECHO_LEAD_MS, stepMs, inputMs, players: playing })
    cancelDeadline = ctx.after(ECHO_LEAD_MS + stepMs * length + inputMs + ECHO_SLACK_MS * 2, resolve)
  }

  const resolve = (): void => {
    if (!open) return
    open = false
    cancelDeadline()
    const passed: string[] = []
    const failed: string[] = []
    for (const playerId of stillIn()) {
      const record = records.get(playerId)!
      if (answers.get(playerId) === true) {
        record.best = length
        passed.push(playerId)
      } else {
        record.out = true
        failed.push(playerId)
      }
    }
    ctx.broadcast('result', { round, passed, failed })
    ctx.after(ECHO_BETWEEN_MS, nextRound)
  }

  return {
    start() {
      ctx.after(ECHO_INTRO_MS, nextRound)
    },
    message(playerId, message) {
      if (!open || message.type !== 'answer' || message.data.round !== round || answers.has(playerId)) return
      if (!stillIn().includes(playerId)) return
      const expected = echoPads(seed, length)
      const pads = message.data.pads
      answers.set(playerId, pads.length === expected.length && pads.every((pad, index) => pad === expected[index]))
      if (stillIn().every((id) => answers.has(id))) resolve()
    },
    playerLeft() {
      if (open && stillIn().every((id) => answers.has(id))) resolve()
    },
  }
})
