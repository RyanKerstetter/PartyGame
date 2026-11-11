import {
  DUCK_COUNTDOWN_MS,
  DUCK_DURATION_MS,
  DUCK_MAX_REWIND_MS,
  DUCK_SHOT_COOLDOWN_MS,
  duckHit,
  duckShoot,
  makeDucks,
  rankDucks,
} from '../../../../packages/shared/src/minigames/duck-shoot.js'
import { newSeed } from '../../../../packages/shared/src/random.js'
import { defineServerMinigame } from '../minigame.js'

type Shooter = { x: number; y: number; score: number; lastShot: number }

// Duck Shoot on the server: it picks the ducks (as a seed), and decides every shot, looking where the ducks were when
// it was fired. A duck goes to the first shot that reaches it.
export default defineServerMinigame(duckShoot, (ctx) => {
  const seed = newSeed(ctx.random)
  const ducks = makeDucks(seed, ctx.players.length)
  const shooters = new Map<string, Shooter>(ctx.players.map((player) => [
    player.id,
    { x: -50, y: -50, score: 0, lastShot: Number.NEGATIVE_INFINITY },
  ]))
  const hit = new Set<number>()
  const hits: Array<[number, string, number]> = []
  const endsAt = DUCK_COUNTDOWN_MS + DUCK_DURATION_MS

  return {
    start() {
      ctx.after(endsAt, () => {
        ctx.finish(rankDucks([...shooters].map(([playerId, shooter]) => ({ playerId, score: shooter.score }))))
      })
    },
    message(playerId, message) {
      const shooter = shooters.get(playerId)
      if (!shooter) return
      if (message.type === 'aim') {
        shooter.x = message.data.x
        shooter.y = message.data.y
        return
      }
      const now = ctx.now()
      // When it was fired: no later than now, and no further back than the server looks.
      const at = Math.min(now, Math.max(now - DUCK_MAX_REWIND_MS, message.data.at))
      // The wait between shots, with a little allowance for a shot whose time was moved on because it came late.
      if (at < DUCK_COUNTDOWN_MS || at > endsAt || at - shooter.lastShot < DUCK_SHOT_COOLDOWN_MS * 0.8) return
      shooter.lastShot = at
      const { x, y } = message.data
      ctx.broadcast('shot', { playerId, x, y })
      const duck = duckHit(ducks, hit, x, y, at)
      if (!duck) return
      hit.add(duck.id)
      hits.push([duck.id, playerId, Math.round(at)])
      shooter.score += 1
    },
    snapshot() {
      return {
        elapsedMs: Math.max(0, Math.round(ctx.now())),
        seed,
        players: [...shooters].map(([id, shooter]) => ({
          id,
          x: Math.round(shooter.x),
          y: Math.round(shooter.y),
          score: shooter.score,
        })),
        hits,
      }
    },
    playerLeft(playerId) {
      shooters.delete(playerId)
    },
  }
})
