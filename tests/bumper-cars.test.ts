import assert from 'node:assert/strict'
import test from 'node:test'
import bumperCarsServer from '../apps/server/src/minigames/bumper-cars.ts'
import { INPUT_STALE_MS } from '../apps/server/src/input-watch.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  BUMPER_BOUNCE,
  BUMPER_CENTER,
  BUMPER_COUNTDOWN_MS,
  BUMPER_KNOCK_MIN,
  BUMPER_MAX_SPEED,
  BUMPER_MIN_RADIUS,
  BUMPER_RADIUS,
  BUMPER_SHRINK_FROM_MS,
  BUMPER_START_RADIUS,
  BUMPER_TOP_SPEED,
  bumperStarts,
  iceRadius,
  isOffTheIce,
  knock,
  rankBumperCars,
  stepBumperCar,
  type BumperCar,
} from '../packages/shared/src/minigames/bumper-cars.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers, streamInput } from './fixtures.ts'

const car = (x: number, y: number, vx = 0, vy = 0): BumperCar => ({ x, y, vx, vy })
const near = (actual: number, expected: number, within = 1e-6): void => assert.ok(Math.abs(actual - expected) <= within, `${actual} is not ${expected}`)

test('the ice holds its size for a while, then shrinks, to a limit', () => {
  assert.equal(iceRadius(0), BUMPER_START_RADIUS)
  assert.equal(iceRadius(BUMPER_SHRINK_FROM_MS), BUMPER_START_RADIUS)
  assert.ok(iceRadius(BUMPER_SHRINK_FROM_MS + 5_000) < BUMPER_START_RADIUS)
  assert.ok(iceRadius(30_000) < iceRadius(20_000))
  assert.equal(iceRadius(1_000_000), BUMPER_MIN_RADIUS)
  assert.ok(BUMPER_MIN_RADIUS > BUMPER_RADIUS * 3, 'there is still room for a few at the end')
})

test('cars slide on the ice, the same however the time is cut up', () => {
  const start = car(300, 300, 120, -40)
  const push = { x: 1, y: 0 }
  const whole = stepBumperCar(start, push, 600)
  let pieces = start
  for (let step = 0; step < 12; step += 1) pieces = stepBumperCar(pieces, push, 50)
  near(pieces.x, whole.x, 1e-9)
  near(pieces.vx, whole.vx, 1e-9)
  // Letting go, it glides on.
  const gliding = stepBumperCar(car(300, 300, 300, 0), { x: 0, y: 0 }, 1_000)
  assert.ok(gliding.x > 400 && gliding.vx > 100)
  assert.ok(stepBumperCar(car(300, 300), push, 60_000).vx <= BUMPER_TOP_SPEED + 1e-6)
})

test('knocks are exaggerated: cars part faster than they met, and never slower than a shove', () => {
  // Head on at 200 each: they part at BOUNCE times the 400 they met at.
  const [left, right, hard] = knock(car(100, 100, 200, 0), car(140, 100, -200, 0))
  near(hard, 400)
  near(right.vx - left.vx, 400 * BUMPER_BOUNCE, 1e-9)
  near(left.vx, -right.vx, 1e-9)
  assert.ok(Math.hypot(right.x - left.x, right.y - left.y) >= BUMPER_RADIUS * 2 - 1e-9, 'and no longer overlapping')
  // A gentle nudge still sends them apart at a shove at least.
  const [a, b] = knock(car(100, 100, 30, 0), car(140, 100, 0, 0))
  near(b.vx - a.vx, BUMPER_KNOCK_MIN, 1e-9)
  // What one gets the other loses, however they meet.
  const [c, d] = knock(car(200, 200, 150, 90), car(220, 230, -60, -200))
  near(c.vx + d.vx, 150 - 60, 1e-9)
  near(c.vy + d.vy, 90 - 200, 1e-9)
  // Apart, or moving apart, there is no knock.
  const far = knock(car(100, 100, 100, 0), car(300, 100))
  assert.equal(far[2], 0)
  const parting = knock(car(100, 100, -50, 0), car(130, 100, 50, 0))
  assert.equal(parting[2], 0)
  assert.equal(parting[0].vx, -50)
  // Nothing is knocked faster than the most there is.
  const [fast] = knock(car(100, 100, 1_000, 0), car(140, 100, -1_000, 0))
  assert.ok(Math.hypot(fast.vx, fast.vy) <= BUMPER_MAX_SPEED + 1e-9)
})

test('a car is in the water once its middle is past the edge of the ice', () => {
  assert.equal(isOffTheIce({ x: BUMPER_CENTER + 199, y: BUMPER_CENTER }, 200), false)
  assert.equal(isOffTheIce({ x: BUMPER_CENTER + 201, y: BUMPER_CENTER }, 200), true)
  for (const start of bumperStarts(8)) assert.equal(isOffTheIce(start, BUMPER_START_RADIUS - BUMPER_RADIUS), false)
})

test('the last on the ice wins, then whoever lasted longer, and who knocked them in is said', () => {
  const standings = rankBumperCars([
    { playerId: 'early', outAt: 8_000, knockedBy: 'Ann' },
    { playerId: 'winner', outAt: null },
    { playerId: 'late', outAt: 20_000, knockedBy: null },
  ], 25_000)
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place]), [['winner', 1], ['late', 2], ['early', 3]])
  assert.equal(standings[0].detail, 'Last one on the ice')
  assert.equal(standings[2].detail, 'Knocked off by Ann after 5.0 s')
  assert.equal(standings[1].detail, 'Drove off after 17.0 s')
})

function play(ids: string[]) {
  const timers = new FakeTimers()
  let latest: any
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: bumperCarsServer,
    players: ids.map((id, color) => ({ id, name: id, color })),
    transport: { send: () => {}, snapshot: (playerId, _runId, _time, data) => {
      if (playerId === ids[0]) latest = data
    } },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
    random: () => 0.5,
  })
  for (const id of ids) run.markReady(id)
  run.start()
  const player = (id: string) => latest.players.find((each: { id: string }) => each.id === id)
  const stream = (id: string) => streamInput(timers, (data) => run.receive(id, 'input', data))
  return { run, timers, finished, player, stream, latest: () => latest }
}

test('the server: a car rammed hard enough goes into the water, and the one left on the ice wins', () => {
  // Ann starts at the top and Bob straight below her; Ann rams him, and he sits still.
  const { timers, finished, player, stream } = play(['ann', 'bob'])
  stream('ann').set({ seq: 1, x: 0, y: 1 })
  stream('bob').set({ seq: 1, x: 0, y: 0 })
  timers.advance(BUMPER_COUNTDOWN_MS)
  let fastest = 0
  for (let step = 0; step < 300 && finished.length === 0; step += 1) {
    timers.advance(20)
    fastest = Math.max(fastest, player('bob').vy)
  }
  assert.ok(fastest >= BUMPER_KNOCK_MIN * 0.9, `Bob was sent off at ${fastest}`)
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place]), [['ann', 1], ['bob', 2]])
  assert.equal(finished[0].standings[0].detail, 'Last one on the ice')
  assert.match(finished[0].standings[1].detail, /^Knocked off by ann after/)
})

test('the server: alone, the run ends when the car goes in, and a page that goes quiet stops pushing', () => {
  const { timers, finished, player, stream } = play(['ann'])
  const ann = stream('ann')
  ann.set({ seq: 1, x: 1, y: 0 })
  timers.advance(BUMPER_COUNTDOWN_MS + 500)
  ann.stop()
  timers.advance(INPUT_STALE_MS + 100)
  const quiet = player('ann').vx
  timers.advance(300)
  assert.ok(player('ann').vx < quiet, 'gliding, not pushing')
  // Pushing again, off the edge.
  ann.set({ seq: 2, x: 1, y: 0 })
  timers.advance(5_000)
  assert.equal(finished.length, 1)
  assert.match(finished[0].standings[0].detail, /^Drove off after/)
  assert.ok(player('ann').x > BUMPER_CENTER)
})
