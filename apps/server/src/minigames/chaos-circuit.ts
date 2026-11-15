import {
  chaosCircuit,
  CIRCUIT_COUNTDOWN_MS,
  CIRCUIT_CRASH_SPEED,
  CIRCUIT_FINISH_WAIT_MS,
  CIRCUIT_MAX_MS,
  crashCars,
  draftOf,
  gridPositions,
  hasFinished,
  rankRace,
  stepCar,
  type Car,
  type CarInput,
} from '../../../../packages/shared/src/minigames/chaos-circuit.js'
import { InputWatch } from '../input-watch.js'
import { defineServerMinigame } from '../minigame.js'

type Racer = {
  car: Car
  input: CarInput
  // How far the server has got through the player's inputs, for their page's prediction.
  seq: number
  appliedMs: number
  finishedAt: number | null
  crashes: number
  knocks: { barrier: number }
  // How much slipstream it was in on the last tick, for everyone's pictures.
  draft: number
}

// Chaos Circuit on the server: it drives every car by its player's input (faster in another car's slipstream),
// crashes them into each other, and keeps count of the laps.
export default defineServerMinigame(chaosCircuit, (ctx) => {
  const grid = gridPositions(ctx.players.length)
  const racers = new Map<string, Racer>(ctx.players.map((player, index) => [player.id, {
    car: grid[index],
    input: { throttle: 0, steer: 0 },
    seq: 0,
    appliedMs: 0,
    finishedAt: null,
    crashes: 0,
    knocks: { barrier: 0 },
    draft: 0,
  }]))
  const endsAt = CIRCUIT_COUNTDOWN_MS + CIRCUIT_MAX_MS
  let firstFinish: number | null = null
  let over = false
  // A page that goes quiet (a tab in the background) has let go of the keys, whatever its last input said.
  const watch = new InputWatch()
  const idle: CarInput = { throttle: 0, steer: 0 }

  const end = (): void => {
    if (over) return
    over = true
    ctx.finish(rankRace([...racers].map(([playerId, racer]) => ({
      playerId,
      finishedAt: racer.finishedAt,
      progress: racer.car.progress,
    }))))
  }

  return {
    start() {},
    message(playerId, message) {
      const racer = racers.get(playerId)
      if (!racer || message.type !== 'input') return
      watch.hear(playerId, ctx.now())
      // The same input comes many times (it is a stream), and an older one can arrive after a newer.
      const { seq, throttle, steer } = message.data
      if (seq <= racer.seq) return
      racer.seq = seq
      // A car that has finished rolls to a stop.
      racer.input = racer.finishedAt === null ? { throttle, steer } : { throttle: 0, steer: 0 }
      racer.appliedMs = 0
    },
    tick(dtMs) {
      if (over) return
      const now = ctx.now()
      // Only racing time moves anyone: none of the countdown, nothing past the end. The page predicts the same.
      const ms = Math.min(now, endsAt) - Math.max(now - dtMs, CIRCUIT_COUNTDOWN_MS)
      if (ms <= 0) return
      const all = [...racers.values()]
      // Everyone's slipstream is worked out from where everyone is now, before anyone moves.
      for (const racer of all) racer.draft = draftOf(racer.car, all.filter((other) => other !== racer).map((other) => other.car))
      for (const [id, racer] of racers) {
        racer.car = stepCar(racer.car, watch.stale(id, now) ? idle : racer.input, ms, racer.knocks, racer.draft)
        racer.appliedMs += ms
      }
      for (let a = 0; a < all.length; a += 1) {
        for (let b = a + 1; b < all.length; b += 1) {
          if (crashCars(all[a].car, all[b].car) <= CIRCUIT_CRASH_SPEED) continue
          all[a].crashes += 1
          all[b].crashes += 1
        }
      }
      for (const racer of all) {
        if (racer.finishedAt !== null || !hasFinished(racer.car.progress)) continue
        racer.finishedAt = Math.round(now)
        racer.input = { throttle: 0, steer: 0 }
        firstFinish ??= now
      }
      const everyoneIn = all.every((racer) => racer.finishedAt !== null)
      if (everyoneIn || now >= endsAt || (firstFinish !== null && now >= firstFinish + CIRCUIT_FINISH_WAIT_MS)) end()
    },
    snapshot() {
      const round = (value: number, places: number): number => Math.round(value * places) / places
      return {
        elapsedMs: Math.max(0, Math.round(ctx.now())),
        cars: [...racers].map(([id, racer]) => ({
          id,
          x: round(racer.car.x, 100),
          y: round(racer.car.y, 100),
          angle: round(racer.car.angle, 10_000),
          vx: round(racer.car.vx, 100),
          vy: round(racer.car.vy, 100),
          spin: round(racer.car.spin, 1000),
          index: racer.car.index,
          progress: round(racer.car.progress, 100),
          seq: racer.seq,
          ms: Math.round(racer.appliedMs),
          finishedAt: racer.finishedAt,
          crashes: racer.crashes,
          knocks: racer.knocks.barrier,
          draft: round(racer.draft, 100),
        })),
      }
    },
    playerLeft(playerId) {
      racers.delete(playerId)
      if (!over && racers.size > 0 && [...racers.values()].every((racer) => racer.finishedAt !== null)) end()
    },
  }
})
