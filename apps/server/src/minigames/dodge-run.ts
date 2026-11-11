import {
  Course,
  dodgeRun,
  rankRun,
  RUN_COUNTDOWN_MS,
  RUN_MAX_MS,
  RUN_SLACK_MS,
  RunnerSim,
  stepAt,
  type RunInput,
} from '../../../../packages/shared/src/minigames/dodge-run.js'
import { newSeed } from '../../../../packages/shared/src/random.js'
import { defineServerMinigame } from '../minigame.js'

type Runner = {
  sim: RunnerSim
  // Inputs heard, by number, and how many of them (in order) have gone to the sim.
  heard: Map<number, RunInput>
  added: number
  // How far the page says it has run, and how many inputs it had made by then.
  claimed: { step: number; inputs: number }
}

// Dodge Run on the server: it runs every player's runner with the inputs their page sends, as far as the page says it
// has (and no further than there has been time for), and so decides when each one crashed.
export default defineServerMinigame(dodgeRun, (ctx) => {
  const seed = newSeed(ctx.random)
  const runners = new Map<string, Runner>(ctx.players.map((player) => [player.id, {
    // Each runner has a course of its own, all the same, so each can be made only as far as that runner has got.
    sim: new RunnerSim(new Course(seed)),
    heard: new Map(),
    added: 0,
    claimed: { step: 0, inputs: 0 },
  }]))
  const maxStep = stepAt(RUN_MAX_MS)
  let roundSentAt = 0
  let over = false

  const end = (): void => {
    if (over) return
    over = true
    ctx.finish(rankRun([...runners].map(([playerId, runner]) => ({ playerId, crashedAt: runner.sim.state.crashedAt })), maxStep))
  }

  const catchUp = (runner: Runner): void => {
    while (runner.heard.has(runner.added + 1)) {
      runner.sim.add(runner.heard.get(runner.added + 1)!)
      runner.added += 1
    }
    // Only as far as the page has every input to, and as there has been time for.
    if (runner.added < runner.claimed.inputs) return
    const possible = stepAt(ctx.now() - roundSentAt - RUN_COUNTDOWN_MS + RUN_SLACK_MS)
    runner.sim.runTo(Math.min(runner.claimed.step, possible, maxStep))
  }

  const everyoneCrashed = (): boolean => [...runners.values()].every((runner) => runner.sim.state.crashedAt !== null)

  return {
    start() {
      roundSentAt = ctx.now()
      ctx.broadcast('round', { seed, countdownMs: RUN_COUNTDOWN_MS })
      ctx.after(RUN_COUNTDOWN_MS + RUN_MAX_MS + RUN_SLACK_MS * 2, end)
    },
    message(playerId, message) {
      const runner = runners.get(playerId)
      if (over || !runner || runner.sim.state.crashedAt !== null) return
      if (message.type === 'input') {
        if (message.data.n > runner.added && !runner.heard.has(message.data.n)) {
          runner.heard.set(message.data.n, message.data)
          // Everyone else runs this player on their own pages: they need every input.
          for (const id of ctx.activePlayerIds()) if (id !== playerId) ctx.send(id, 'moved', { playerId, ...message.data })
        }
      } else if (message.data.step > runner.claimed.step || message.data.inputs > runner.claimed.inputs) {
        runner.claimed = {
          step: Math.max(runner.claimed.step, message.data.step),
          inputs: Math.max(runner.claimed.inputs, message.data.inputs),
        }
      }
      catchUp(runner)
      if (everyoneCrashed()) end()
    },
    snapshot() {
      return {
        players: [...runners].map(([id, runner]) => ({
          id,
          step: runner.sim.state.step,
          crashedAt: runner.sim.state.crashedAt,
        })),
      }
    },
    playerLeft(playerId) {
      runners.delete(playerId)
      if (!over && everyoneCrashed()) end()
    },
  }
})
