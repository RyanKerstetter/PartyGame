import {
  COIN_RUSH_COIN_RADIUS,
  COIN_RUSH_COINS,
  COIN_RUSH_COUNTDOWN_MS,
  COIN_RUSH_DURATION_MS,
  COIN_RUSH_HEIGHT,
  COIN_RUSH_WIDTH,
  coinRush,
  collide,
  rankCoins,
  startPositions,
  stepPlayer,
  touchesCoin,
  type Body,
  type Vector,
} from '../../../../packages/shared/src/minigames/coin-rush.js'
import { InputWatch } from '../input-watch.js'
import { defineServerMinigame } from '../minigame.js'

// `seq` and `appliedMs` say how far the server has got through the player's inputs, for their page's prediction.
type Runner = { body: Body; direction: Vector; seq: number; appliedMs: number; score: number }
type Coin = Vector & { id: number }

// Coin Rush on the server, which is the whole game: it moves everyone on its tick (sliding on the ice, by the direction
// they last sent), knocks them off each other and off the walls, picks up the coins they slide over, and the run sends
// what it says in each snapshot.
export default defineServerMinigame(coinRush, (ctx) => {
  const starts = startPositions(ctx.players.length)
  const runners = new Map<string, Runner>(ctx.players.map((player, index) => [
    player.id,
    { body: { ...starts[index], vx: 0, vy: 0 }, direction: { x: 0, y: 0 }, seq: 0, appliedMs: 0, score: 0 },
  ]))
  let nextCoinId = 1
  const margin = COIN_RUSH_COIN_RADIUS * 3
  const newCoin = (): Coin => ({
    id: nextCoinId++,
    x: margin + ctx.random() * (COIN_RUSH_WIDTH - margin * 2),
    y: margin + ctx.random() * (COIN_RUSH_HEIGHT - margin * 2),
  })
  const coins: Coin[] = Array.from({ length: COIN_RUSH_COINS }, newCoin)
  const endsAt = COIN_RUSH_COUNTDOWN_MS + COIN_RUSH_DURATION_MS
  // A page that goes quiet (a tab in the background) has stopped pushing, whatever its last input said.
  const watch = new InputWatch()
  const idle: Vector = { x: 0, y: 0 }

  return {
    start() {},
    message(playerId, message) {
      const runner = runners.get(playerId)
      if (!runner || message.type !== 'input') return
      watch.hear(playerId, ctx.now())
      // The same input comes many times (it is a stream), and an older one can arrive after a newer.
      const { seq, x, y } = message.data
      if (seq <= runner.seq) return
      runner.seq = seq
      runner.direction = { x, y }
      runner.appliedMs = 0
    },
    tick(dtMs) {
      // Only play counts: none of the countdown, and nothing past the end. The page predicts the same.
      const now = ctx.now()
      const ms = Math.min(now, endsAt) - Math.max(now - dtMs, COIN_RUSH_COUNTDOWN_MS)
      if (ms > 0) {
        const everyone = [...runners.values()]
        for (const [id, runner] of runners) {
          runner.body = stepPlayer(runner.body, watch.stale(id, now) ? idle : runner.direction, ms)
          runner.appliedMs += ms
        }
        // Whoever has run into someone bounces off them. Twice, so a pile-up of three or more settles.
        for (let pass = 0; pass < 2; pass += 1) {
          for (let first = 0; first < everyone.length; first += 1) {
            for (let second = first + 1; second < everyone.length; second += 1) {
              const [a, b] = collide(everyone[first].body, everyone[second].body)
              everyone[first].body = a
              everyone[second].body = b
            }
          }
        }
        for (const runner of everyone) {
          for (let index = 0; index < coins.length; index += 1) {
            if (!touchesCoin(runner.body, coins[index])) continue
            runner.score += 1
            coins[index] = newCoin()
          }
        }
      }
      if (now >= endsAt) {
        ctx.finish(rankCoins([...runners].map(([playerId, runner]) => ({ playerId, score: runner.score }))))
      }
    },
    snapshot() {
      const now = ctx.now()
      return {
        countdownMs: Math.max(0, Math.ceil(COIN_RUSH_COUNTDOWN_MS - now)),
        timeLeftMs: Math.max(0, Math.ceil(endsAt - Math.max(now, COIN_RUSH_COUNTDOWN_MS))),
        players: [...runners].map(([id, runner]) => ({
          id,
          x: Math.round(runner.body.x * 100) / 100,
          y: Math.round(runner.body.y * 100) / 100,
          vx: Math.round(runner.body.vx * 100) / 100,
          vy: Math.round(runner.body.vy * 100) / 100,
          score: runner.score,
          seq: runner.seq,
          ms: Math.round(runner.appliedMs),
        })),
        coins: coins.map((coin) => ({ id: coin.id, x: Math.round(coin.x), y: Math.round(coin.y) })),
      }
    },
    playerLeft(playerId) {
      runners.delete(playerId)
    },
  }
})
