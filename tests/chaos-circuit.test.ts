import assert from 'node:assert/strict'
import test from 'node:test'
import chaosCircuitServer from '../apps/server/src/minigames/chaos-circuit.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  CAR_RADIUS,
  CAR_TOP_SPEED,
  CIRCUIT_COUNTDOWN_MS,
  CIRCUIT_HALF_WIDTH,
  CIRCUIT_LAPS,
  crashCars,
  gridPositions,
  hasFinished,
  lapOf,
  nearestOnTrack,
  rankRace,
  stepCar,
  TRACK,
  TRACK_SAMPLES,
  type Car,
  type CarInput,
} from '../packages/shared/src/minigames/chaos-circuit.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

test('everyone starts on the track, behind the line, facing round it', () => {
  const grid = gridPositions(8)
  for (const car of grid) {
    assert.ok(nearestOnTrack(car.x, car.y, car.index).distance < CIRCUIT_HALF_WIDTH - CAR_RADIUS)
    assert.ok(car.progress < 0)
  }
  for (let a = 0; a < grid.length; a += 1) {
    for (let b = a + 1; b < grid.length; b += 1) assert.ok(Math.hypot(grid[a].x - grid[b].x, grid[a].y - grid[b].y) >= CAR_RADIUS * 2)
  }
})

test('a car speeds up to its top speed, and the barriers keep it on the track', () => {
  let car = gridPositions(1)[0]
  for (let step = 0; step < 120; step += 1) car = stepCar(car, { throttle: 1, steer: 0.4 }, 50)
  assert.ok(Math.hypot(car.vx, car.vy) <= CAR_TOP_SPEED + 1)
  assert.ok(nearestOnTrack(car.x, car.y, car.index).distance <= CIRCUIT_HALF_WIDTH - CAR_RADIUS + 1e-6)
})

// A driver who steers for a point a little way along the track, and eases off in the tight bits.
function drive(car: Car): CarInput {
  const ahead = TRACK[(car.index + 10) % TRACK_SAMPLES]
  const wanted = Math.atan2(ahead.y - car.y, ahead.x - car.x)
  const off = Math.atan2(Math.sin(wanted - car.angle), Math.cos(wanted - car.angle))
  const speed = Math.hypot(car.vx, car.vy)
  return { throttle: Math.abs(off) > 0.5 && speed > 220 ? 0 : 1, steer: Math.max(-1, Math.min(1, off * 3)) }
}

test('driving round, the laps are counted, and the race is done after the last', () => {
  let car = gridPositions(1)[0]
  let lap = lapOf(car.progress)
  const laps = [lap]
  let ms = 0
  while (!hasFinished(car.progress) && ms < 180_000) {
    car = stepCar(car, drive(car), 1000 / 60)
    ms += 1000 / 60
    if (lapOf(car.progress) !== lap) laps.push((lap = lapOf(car.progress)))
  }
  assert.ok(hasFinished(car.progress), `got ${car.progress} of ${CIRCUIT_LAPS * TRACK_SAMPLES} round in 3 minutes`)
  assert.deepEqual(laps, [1, 2, 3])
  assert.ok(ms < 90_000, `took ${(ms / 1000).toFixed(1)} s`)
})

test('going the wrong way takes progress off', () => {
  let car = { ...gridPositions(1)[0], angle: gridPositions(1)[0].angle + Math.PI }
  const start = car.progress
  for (let step = 0; step < 60; step += 1) car = stepCar(car, { throttle: 1, steer: 0 }, 1000 / 60)
  assert.ok(car.progress < start)
})

test('cars that crash bounce apart, and one hit from the side spins', () => {
  const a: Car = { x: 100, y: 100, angle: 0, vx: 300, vy: 0, spin: 0, index: 0, progress: 0 }
  const b: Car = { x: 100 + CAR_RADIUS * 2 - 4, y: 100, angle: Math.PI / 2, vx: 0, vy: 0, spin: 0, index: 0, progress: 0 }
  const speed = crashCars(a, b)
  assert.equal(speed, 300)
  assert.ok(b.vx > 0 && a.vx < 300)
  assert.ok(Math.abs(b.spin) > 0.5, 'hit side on, it spins')
  assert.ok(Math.abs(a.spin) < 1e-9, 'hit end on, it hardly does')
  assert.equal(crashCars(a, { ...b, x: 300 }), 0, 'apart, nothing happens')
})

test('finishers first, quickest first, then everyone else by how far round', () => {
  const standings = rankRace([
    { playerId: 'slow', finishedAt: null, progress: 400 },
    { playerId: 'second', finishedAt: 50_000, progress: 900 },
    { playerId: 'first', finishedAt: 40_000, progress: 900 },
    { playerId: 'slower', finishedAt: null, progress: 100 },
  ])
  assert.deepEqual(standings.map((standing) => standing.playerId), ['first', 'second', 'slow', 'slower'])
  assert.equal(standings[0].detail, `Finished in ${((40_000 - CIRCUIT_COUNTDOWN_MS) / 1000).toFixed(2)} s`)
})

test('the server counts the laps of a car driven by its inputs, and ends the race when it is done', () => {
  const timers = new FakeTimers()
  let latest: any
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: chaosCircuitServer,
    players: [{ id: 'ann', name: 'Ann', color: 0 }],
    transport: { send: () => {}, snapshot: (_playerId, _runId, _time, data) => {
      latest = data
    } },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
  })
  run.markReady('ann')
  run.start()
  let seq = 0
  let last: CarInput | undefined
  for (let ms = 0; ms < 180_000 && finished.length === 0; ms += 1000 / 60) {
    timers.advance(1000 / 60)
    const car = latest?.cars[0]
    if (!car) continue
    const input = drive(car)
    if (!last || last.throttle !== input.throttle || last.steer !== input.steer) seq += 1
    last = input
    run.receive('ann', 'input', { seq, ...input })
  }
  assert.equal(finished.length, 1)
  assert.match(finished[0].standings[0].detail, /^Finished in/)
})
