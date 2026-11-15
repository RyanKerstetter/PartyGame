import {
  CARS_COUNTDOWN_MS,
  CARS_INPUT_GRACE_MS,
  CARS_MAX_MS,
  CARS_SLACK_MS,
  CarsSim,
  carsStepAt,
  rankCars,
  Road,
  twoCars,
  type CarsInput,
} from '../../../../packages/shared/src/minigames/two-cars.js'
import { newSeed } from '../../../../packages/shared/src/random.js'
import { defineServerMinigame } from '../minigame.js'

type Driver = {
  sim: CarsSim
  // Presses heard, by number, and how many of them (in order) have gone to the sim.
  heard: Map<number, CarsInput>
  added: number
  // How far the page says it has driven, and how many presses it had made by then.
  claimed: { step: number; inputs: number }
}

// Two Cars on the server, as Dodge Run's: it drives every player's cars with the presses their page sends, by its own
// clock (less the time the presses need to arrive), and sooner if the page says it has got further and the server has
// every press to there. So it decides when each player crashed, whether or not their page says anything.
export default defineServerMinigame(twoCars, (ctx) => {
  const seed = newSeed(ctx.random)
  const drivers = new Map<string, Driver>(ctx.players.map((player) => [player.id, {
    // Each driver has a road of their own, all the same, so each is made only as far as that driver has got.
    sim: new CarsSim(new Road(seed)),
    heard: new Map(),
    added: 0,
    claimed: { step: 0, inputs: 0 },
  }]))
  const maxStep = carsStepAt(CARS_MAX_MS)
  let roundSentAt = 0
  let over = false

  const takeHeard = (driver: Driver): void => {
    while (driver.heard.has(driver.added + 1)) {
      driver.sim.add(driver.heard.get(driver.added + 1)!)
      driver.added += 1
    }
  }

  const catchUp = (driver: Driver): void => {
    takeHeard(driver)
    const sinceGo = ctx.now() - roundSentAt - CARS_COUNTDOWN_MS
    const vouched = driver.added >= driver.claimed.inputs ? Math.min(driver.claimed.step, carsStepAt(sinceGo + CARS_SLACK_MS)) : 0
    const due = carsStepAt(sinceGo - CARS_INPUT_GRACE_MS)
    driver.sim.runTo(Math.min(Math.max(vouched, due), maxStep))
  }

  const end = (): void => {
    if (over) return
    over = true
    // Everyone driven to the end with the presses heard: nobody is still going who would have crashed.
    for (const driver of drivers.values()) {
      takeHeard(driver)
      driver.sim.runTo(maxStep)
    }
    ctx.finish(rankCars([...drivers].map(([playerId, driver]) => ({ playerId, crashedAt: driver.sim.state.crashedAt })), maxStep))
  }

  const everyoneCrashed = (): boolean => [...drivers.values()].every((driver) => driver.sim.state.crashedAt !== null)

  return {
    start() {
      roundSentAt = ctx.now()
      ctx.broadcast('round', { seed, countdownMs: CARS_COUNTDOWN_MS })
      ctx.after(CARS_COUNTDOWN_MS + CARS_MAX_MS + CARS_SLACK_MS * 2, end)
    },
    tick() {
      if (over) return
      for (const driver of drivers.values()) if (driver.sim.state.crashedAt === null) catchUp(driver)
      if (everyoneCrashed()) end()
    },
    message(playerId, message) {
      const driver = drivers.get(playerId)
      if (over || !driver || driver.sim.state.crashedAt !== null) return
      if (message.type === 'input') {
        if (message.data.n > driver.added && !driver.heard.has(message.data.n)) {
          driver.heard.set(message.data.n, message.data)
          // Everyone else drives this player's cars on their own pages: they need every press.
          for (const id of ctx.activePlayerIds()) if (id !== playerId) ctx.send(id, 'moved', { playerId, ...message.data })
        }
      } else if (message.data.step > driver.claimed.step || message.data.inputs > driver.claimed.inputs) {
        driver.claimed = {
          step: Math.max(driver.claimed.step, message.data.step),
          inputs: Math.max(driver.claimed.inputs, message.data.inputs),
        }
      }
      catchUp(driver)
      if (everyoneCrashed()) end()
    },
    snapshot() {
      return {
        players: [...drivers].map(([id, driver]) => ({ id, step: driver.sim.state.step, crashedAt: driver.sim.state.crashedAt })),
      }
    },
    playerLeft(playerId) {
      drivers.delete(playerId)
      if (!over && everyoneCrashed()) end()
    },
  }
})
