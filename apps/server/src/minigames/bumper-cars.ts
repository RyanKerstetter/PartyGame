import {
  BUMPER_COUNTDOWN_MS,
  BUMPER_MAX_MS,
  bumperStarts,
  bumperCars,
  iceRadius,
  isOffTheIce,
  knock,
  rankBumperCars,
  stepBumperCar,
  type BumperCar,
  type Vector,
} from '../../../../packages/shared/src/minigames/bumper-cars.js'
import { InputWatch } from '../input-watch.js'
import { defineServerMinigame } from '../minigame.js'

// `seq` and `appliedMs` say how far the server has got through the player's inputs, for their page's prediction.
// `hitBy` is who last knocked them, and when: if they go off soon after, it was that knock that did it.
type Driver = {
  car: BumperCar
  direction: Vector
  seq: number
  appliedMs: number
  outAt: number | null
  hitBy: { id: string; at: number } | null
}

// A knock this long before going off is what put a car off.
const BLAME_MS = 3_000

// Bumper Cars on the server, which decides everything: it moves every car on its tick, knocks them apart, shrinks
// the ice, and puts in the water whoever is past its edge.
export default defineServerMinigame(bumperCars, (ctx) => {
  const starts = bumperStarts(ctx.players.length)
  const drivers = new Map<string, Driver>(ctx.players.map((player, index) => [
    player.id,
    { car: { ...starts[index], vx: 0, vy: 0 }, direction: { x: 0, y: 0 }, seq: 0, appliedMs: 0, outAt: null, hitBy: null },
  ]))
  const names = new Map(ctx.players.map((player) => [player.id, player.name]))
  const endsAt = BUMPER_COUNTDOWN_MS + BUMPER_MAX_MS
  // Alone, play goes on until the player goes in; together, until one is left.
  const enoughLeft = ctx.players.length > 1 ? 1 : 0
  // A page that goes quiet (a tab in the background) has stopped pushing, whatever its last input said.
  const watch = new InputWatch()
  const idle: Vector = { x: 0, y: 0 }
  let over = false

  const stillOn = (): Array<[string, Driver]> => [...drivers].filter(([, driver]) => driver.outAt === null)

  const finish = (now: number): void => {
    if (over) return
    over = true
    const endedAt = Math.round(Math.min(now, endsAt))
    ctx.finish(rankBumperCars([...drivers].map(([playerId, driver]) => ({
      playerId,
      outAt: driver.outAt,
      knockedBy: driver.outAt !== null && driver.hitBy && driver.outAt - driver.hitBy.at <= BLAME_MS ? names.get(driver.hitBy.id) ?? null : null,
    })), endedAt))
  }

  return {
    start() {},
    message(playerId, message) {
      const driver = drivers.get(playerId)
      if (!driver || driver.outAt !== null || message.type !== 'input') return
      watch.hear(playerId, ctx.now())
      // The same input comes many times (it is a stream), and an older one can arrive after a newer.
      const { seq, x, y } = message.data
      if (seq <= driver.seq) return
      driver.seq = seq
      driver.direction = { x, y }
      driver.appliedMs = 0
    },
    tick(dtMs) {
      if (over) return
      const now = ctx.now()
      // Only play moves anyone: none of the countdown, nothing past the end. The page predicts the same.
      const ms = Math.min(now, endsAt) - Math.max(now - dtMs, BUMPER_COUNTDOWN_MS)
      if (ms > 0) {
        const onIce = stillOn()
        for (const [id, driver] of onIce) {
          driver.car = stepBumperCar(driver.car, watch.stale(id, now) ? idle : driver.direction, ms)
          driver.appliedMs += ms
        }
        // Whoever has run into someone is knocked off them. Twice, so a pile-up settles.
        for (let pass = 0; pass < 2; pass += 1) {
          for (let first = 0; first < onIce.length; first += 1) {
            for (let second = first + 1; second < onIce.length; second += 1) {
              const [aId, a] = onIce[first]
              const [bId, b] = onIce[second]
              const [movedA, movedB, hard] = knock(a.car, b.car)
              a.car = movedA
              b.car = movedB
              if (hard > 0) {
                a.hitBy = { id: bId, at: now }
                b.hitBy = { id: aId, at: now }
              }
            }
          }
        }
        const radius = iceRadius(Math.min(now, endsAt) - BUMPER_COUNTDOWN_MS)
        for (const [, driver] of onIce) if (isOffTheIce(driver.car, radius)) driver.outAt = Math.round(now)
      }
      if (now >= endsAt || (now >= BUMPER_COUNTDOWN_MS && stillOn().length <= enoughLeft)) finish(now)
    },
    snapshot() {
      const now = ctx.now()
      const round = (value: number): number => Math.round(value * 100) / 100
      return {
        elapsedMs: Math.max(0, Math.round(now)),
        radius: iceRadius(Math.min(now, endsAt) - BUMPER_COUNTDOWN_MS),
        players: [...drivers].map(([id, driver]) => ({
          id,
          x: round(driver.car.x),
          y: round(driver.car.y),
          vx: round(driver.car.vx),
          vy: round(driver.car.vy),
          seq: driver.seq,
          ms: Math.round(driver.appliedMs),
          outAt: driver.outAt,
        })),
      }
    },
    playerLeft(playerId) {
      drivers.delete(playerId)
      if (!over && stillOn().length <= enoughLeft && ctx.now() >= BUMPER_COUNTDOWN_MS) finish(ctx.now())
    },
  }
})
