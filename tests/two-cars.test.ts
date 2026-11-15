import assert from 'node:assert/strict'
import test from 'node:test'
import twoCarsServer from '../apps/server/src/minigames/two-cars.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  BLOCK_SIZE,
  CAR_LENGTH,
  CARS_COUNTDOWN_MS,
  CARS_INPUT_GRACE_MS,
  CARS_STEP_MS,
  carsDistance,
  carsMetres,
  carsSpeed,
  CarsSim,
  carsStepAt,
  LANE_CHANGE_MS,
  laneCenter,
  minGap,
  rankCars,
  Road,
  type CarIndex,
  type CarsInput,
} from '../packages/shared/src/minigames/two-cars.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

const secondsOf = (distance: number): number => {
  let step = 0
  while (carsDistance(step) < distance) step += 1
  return (step * CARS_STEP_MS) / 1000
}

test('the road is the same from the same seed, its blocks in order, each side with its own lanes', () => {
  const one = new Road(4)
  const two = new Road(4)
  one.ensure(60_000)
  two.ensure(60_000)
  assert.deepEqual(one.blocks, two.blocks)
  assert.ok(one.blocks.length > 50)
  for (let index = 1; index < one.blocks.length; index += 1) assert.ok(one.blocks[index].at >= one.blocks[index - 1].at)
  for (const block of one.blocks) assert.ok(block.lane >= 0 && block.lane <= 3)
  assert.ok(one.blocks.some((block) => block.lane < 2) && one.blocks.some((block) => block.lane >= 2), 'both cars have blocks to dodge')
})

test('it never stops speeding up, the blocks on a side come closer together, and never closer than a car can get out of the way', () => {
  for (let seconds = 1; seconds <= 150; seconds += 1) assert.ok(carsSpeed(seconds) > carsSpeed(seconds - 1))
  const road = new Road(9)
  road.ensure(carsDistance(carsStepAt(150_000)))
  const gaps: Array<{ at: number; seconds: number }> = []
  for (const side of [0, 1]) {
    const blocks = road.blocks.filter((block) => (block.lane < 2 ? 0 : 1) === side)
    for (let index = 1; index < blocks.length; index += 1) {
      const end = blocks[index - 1].at + BLOCK_SIZE
      const at = secondsOf(end)
      const gap = (blocks[index].at - end) / carsSpeed(at)
      assert.ok(gap >= minGap(carsSpeed(at)) * 0.97, `side ${side}, ${at} s in: ${gap} s apart`)
      gaps.push({ at, seconds: gap })
    }
  }
  const average = (from: number, to: number): number => {
    const some = gaps.filter((gap) => gap.at >= from && gap.at < to)
    return some.reduce((sum, gap) => sum + gap.seconds, 0) / some.length
  }
  assert.ok(average(60, 100) < average(0, 20) * 0.75, `${average(0, 20)} s at first, ${average(60, 100)} s later`)
  // The least gap is at least a lane change and the length of a car.
  assert.ok(minGap(1_000) > LANE_CHANGE_MS / 1000 + CAR_LENGTH / 1_000)
})

test('a car takes a moment to change lanes, and pressing again turns it back', () => {
  const sim = new CarsSim(new Road(1))
  assert.equal(sim.carX(0), laneCenter(0))
  assert.equal(sim.carX(1), laneCenter(3))
  sim.add({ n: 1, step: 1, car: 0 })
  sim.runTo(Math.round(LANE_CHANGE_MS / 2 / CARS_STEP_MS))
  assert.ok(sim.carX(0) > laneCenter(0) && sim.carX(0) < laneCenter(1), 'half way')
  sim.runTo(Math.round(LANE_CHANGE_MS / CARS_STEP_MS) + 2)
  assert.equal(sim.carX(0), laneCenter(1))
  assert.equal(sim.carX(1), laneCenter(3), 'the other car did not move')
})

test('pressing nothing, a car runs into the first block in its lane', () => {
  const road = new Road(5)
  const sim = new CarsSim(road)
  sim.runTo(carsStepAt(60_000))
  assert.notEqual(sim.state.crashedAt, null)
  const front = carsDistance(sim.state.crashedAt!)
  const hit = road.blocks.find((block) => block.lane === 0 || block.lane === 3)!
  assert.ok(front > hit.at && front < hit.at + 30, `crashed with the front at ${front}, the block at ${hit.at}`)
  assert.equal(sim.state.crashedCar, hit.lane < 2 ? 0 : 1, 'and it says which car hit it')
})

// A driver who moves each car out of the way of its next block as soon as its other lane is clear.
function autoDrive(seed: number, untilMs: number): { sim: CarsSim; inputs: CarsInput[] } {
  const road = new Road(seed)
  const sim = new CarsSim(road)
  const inputs: CarsInput[] = []
  const end = carsStepAt(untilMs)
  while (sim.state.step < end && sim.state.crashedAt === null) {
    const front = carsDistance(sim.state.step)
    const back = front - CAR_LENGTH
    const speed = carsSpeed((sim.state.step * CARS_STEP_MS) / 1000)
    for (const car of [0, 1] as CarIndex[]) {
      const upcoming = road.between(back - 20, front + 3_000).filter((block) => (block.lane < 2 ? 0 : 1) === car && block.at + BLOCK_SIZE > back - 6)
      const next = upcoming[0]
      if (!next || next.lane !== car * 2 + sim.state.target[car]) continue
      const other = car * 2 + 1 - sim.state.target[car]
      const reach = front + (speed * LANE_CHANGE_MS) / 1000 + 12
      if (upcoming.some((block) => block.lane === other && block.at < reach && block.at + BLOCK_SIZE > back - 6)) continue
      const input = { n: inputs.length + 1, step: sim.state.step + 1, car }
      inputs.push(input)
      sim.add(input)
    }
    sim.runTo(sim.state.step + 1)
  }
  return { sim, inputs }
}

test('every road can be driven: a careful driver gets through all of it, however fast it goes', () => {
  for (const seed of [1, 2, 3, 42, 777, 2024]) {
    const { sim } = autoDrive(seed, 150_000)
    assert.equal(sim.state.crashedAt, null, `seed ${seed}: crashed at ${sim.state.crashedAt === null ? '' : (sim.state.crashedAt * CARS_STEP_MS) / 1000} s`)
  }
})

test('furthest wins, and anyone still going at the end shares the win', () => {
  const standings = rankCars([
    { playerId: 'short', crashedAt: 1_000 },
    { playerId: 'still', crashedAt: null },
    { playerId: 'long', crashedAt: 5_000 },
  ], 9_000)
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place]), [['still', 1], ['long', 2], ['short', 3]])
  assert.equal(standings[2].detail, `${carsMetres(1_000)} m`)
})

function play(ids: string[]) {
  const timers = new FakeTimers()
  const sent: Array<{ playerId: string; type: string; data: any }> = []
  let latest: any
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: twoCarsServer,
    players: ids.map((id, color) => ({ id, name: id, color })),
    transport: {
      send: (playerId, _runId, type, data) => sent.push({ playerId, type, data }),
      snapshot: (playerId, _runId, _time, data) => {
        if (playerId === ids[0]) latest = data
      },
    },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
  })
  for (const id of ids) run.markReady(id)
  run.start()
  const seed = sent.find((message) => message.type === 'round')!.data.seed
  return { run, timers, finished, seed, sent, latest: () => latest }
}

test('the server drives a player\'s cars with their presses as they arrive, by its own clock, and a quiet page crashes where it would', () => {
  const { run, timers, finished, seed, latest } = play(['ann', 'bob'])
  // Ann drives well, her presses reaching the server as she makes them; Bob's page says nothing at all.
  const { inputs } = autoDrive(seed, 30_000)
  const lazy = new CarsSim(new Road(seed))
  lazy.runTo(carsStepAt(60_000))
  const bobCrash = lazy.state.crashedAt!
  timers.advance(CARS_COUNTDOWN_MS)
  let heard = 0
  for (let ms = 0; ms < 20_000; ms += 100) {
    timers.advance(100)
    while (heard < inputs.length && inputs[heard].step * CARS_STEP_MS <= ms + 100) {
      run.receive('ann', 'input', inputs[heard])
      heard += 1
    }
  }
  const players = latest().players
  assert.equal(players[0].crashedAt, null, 'Ann is still going')
  assert.ok(Math.abs(players[0].step * CARS_STEP_MS - (20_000 - CARS_INPUT_GRACE_MS)) <= 100, 'a second behind the clock')
  assert.equal(players[1].crashedAt, bobCrash, 'Bob crashed where a driver who presses nothing does')
  assert.equal(finished.length, 0)
})

test('the server believes a crash the page reports once it has driven there, and the run ends when everyone has crashed', () => {
  const { run, timers, finished, seed, latest } = play(['ann'])
  const lazy = new CarsSim(new Road(seed))
  lazy.runTo(carsStepAt(60_000))
  const crashedAt = lazy.state.crashedAt!
  timers.advance(CARS_COUNTDOWN_MS + crashedAt * CARS_STEP_MS + 100)
  assert.equal(latest().players[0].crashedAt, null, 'the clock alone has not got there yet')
  run.receive('ann', 'crashed', { step: crashedAt, inputs: 0 })
  assert.equal(finished.length, 1)
  assert.equal(finished[0].standings[0].detail, `${carsMetres(crashedAt)} m`)
})

test('every press is passed on to everyone else (not back to its sender), once, so their pages can drive that player too', () => {
  const { run, timers, sent } = play(['ann', 'bob', 'cat'])
  timers.advance(CARS_COUNTDOWN_MS + 500)
  run.receive('ann', 'input', { n: 1, step: 120, car: 1 })
  run.receive('ann', 'input', { n: 1, step: 120, car: 1 })
  const moved = sent.filter((message) => message.type === 'moved')
  assert.deepEqual(moved.map((message) => message.playerId).sort(), ['bob', 'cat'])
  assert.deepEqual(moved[0].data, { playerId: 'ann', n: 1, step: 120, car: 1 })
})
