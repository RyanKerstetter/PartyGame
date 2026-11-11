import {
  HAMMER_COUNTDOWN_MS,
  HAMMER_SLACK_MS,
  HAMMER_THROWS,
  HAMMER_TIME_MS,
  hammerThrow,
  rankThrows,
  throwOf,
  type Throw,
} from '../../../../packages/shared/src/minigames/hammer-throw.js'
import { newSeed } from '../../../../packages/shared/src/random.js'
import { defineServerMinigame } from '../minigame.js'

type Thrower = {
  throws: Throw[]
  // How long their throws have been held, all told.
  heldMs: number
  // Throws that arrived before the one before them, by number.
  waiting: Map<number, number>
}

// Hammer Throw on the server: it works out every throw from how long it was held, and tells everyone where it went.
export default defineServerMinigame(hammerThrow, (ctx) => {
  const seed = newSeed(ctx.random)
  const throwers = new Map<string, Thrower>(ctx.players.map((player) => [player.id, { throws: [], heldMs: 0, waiting: new Map() }]))
  let beganAt = 0
  let over = false

  const end = (): void => {
    if (over) return
    over = true
    ctx.finish(rankThrows([...throwers].map(([playerId, thrower]) => ({ playerId, throws: thrower.throws }))))
  }
  const everyoneDone = (): boolean =>
    ctx.activePlayerIds().every((id) => (throwers.get(id)?.throws.length ?? HAMMER_THROWS) >= HAMMER_THROWS)

  // Each throw that is next, in order.
  const take = (playerId: string, thrower: Thrower): void => {
    for (;;) {
      const n = thrower.throws.length + 1
      const claimed = thrower.waiting.get(n)
      if (claimed === undefined || n > HAMMER_THROWS) return
      thrower.waiting.delete(n)
      // Nobody can have held for longer, all told, than there has been since GO.
      const room = ctx.now() - beganAt - HAMMER_COUNTDOWN_MS + HAMMER_SLACK_MS - thrower.heldMs
      const holdMs = Math.max(0, Math.min(claimed, room))
      thrower.heldMs += holdMs
      const result = throwOf(seed, n, holdMs)
      thrower.throws.push(result)
      ctx.broadcast('thrown', { playerId, n, ...result })
    }
  }

  return {
    start() {
      beganAt = ctx.now()
      ctx.broadcast('begin', { seed, countdownMs: HAMMER_COUNTDOWN_MS, timeMs: HAMMER_TIME_MS })
      ctx.after(HAMMER_COUNTDOWN_MS + HAMMER_TIME_MS + HAMMER_SLACK_MS * 2, end)
    },
    message(playerId, message) {
      const thrower = throwers.get(playerId)
      if (over || !thrower || message.type !== 'throw' || message.data.n <= thrower.throws.length) return
      if (ctx.now() - beganAt < HAMMER_COUNTDOWN_MS - HAMMER_SLACK_MS) return
      thrower.waiting.set(message.data.n, message.data.holdMs)
      take(playerId, thrower)
      if (everyoneDone()) end()
    },
    playerLeft(playerId) {
      throwers.delete(playerId)
      if (!over && everyoneDone()) end()
    },
  }
})
