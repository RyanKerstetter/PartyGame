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

// How far they got (the longest sequence they repeated) and how long they took over that last one (null, if none).
type Echoer = { best: number; out: boolean; ms: number | null }

// Echo Sequence on the server: it runs the rounds, each a pad longer, checks everyone's answer, and puts out whoever
// got it wrong (or did not finish in time). It keeps how long each player took over the last sequence they got right,
// from the page's own timing (capped at the longest it could have been), to tell those who got equally far apart.
export default defineServerMinigame(echoSequence, (ctx) => {
  const seed = newSeed(ctx.random)
  const records = new Map<string, Echoer>(ctx.players.map((player) => [player.id, { best: 0, out: false, ms: null }]))
  let round = 0
  let length = 0
  // Each answer: whether it was right, and how long the page says it took.
  let answers = new Map<string, { right: boolean; ms: number }>()
  let startedAt = 0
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
    startedAt = ctx.now()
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
      const answer = answers.get(playerId)
      if (answer?.right) {
        record.best = length
        record.ms = answer.ms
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
      // The page times the answer from when the sequence finished playing. It cannot have taken longer than there has
      // been since then (the page heard the round no sooner than the server sent it), so a claim of more is cut down.
      const room = ctx.now() - startedAt - ECHO_LEAD_MS - echoStepMs(length) * length + ECHO_SLACK_MS
      const ms = Math.round(Math.max(0, Math.min(message.data.ms, room)))
      answers.set(playerId, { right: pads.length === expected.length && pads.every((pad, index) => pad === expected[index]), ms })
      if (stillIn().every((id) => answers.has(id))) resolve()
    },
    playerLeft() {
      if (open && stillIn().every((id) => answers.has(id))) resolve()
    },
  }
})
