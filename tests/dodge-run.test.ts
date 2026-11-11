import assert from 'node:assert/strict'
import test from 'node:test'
import dodgeRunServer from '../apps/server/src/minigames/dodge-run.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  Course,
  rankRun,
  RUN_COUNTDOWN_MS,
  RUN_STEP_MS,
  runDistance,
  RunnerSim,
  RUNNER_WIDTH,
  stepAt,
  type RunInput,
} from '../packages/shared/src/minigames/dodge-run.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

test('the course is the same from the same seed, and gets faster', () => {
  const one = new Course(99)
  const two = new Course(99)
  one.ensure(20_000)
  two.ensure(20_000)
  assert.deepEqual(one.obstacles, two.obstacles)
  assert.ok(one.obstacles.length > 10)
  for (let index = 1; index < one.obstacles.length; index += 1) assert.ok(one.obstacles[index].x > one.obstacles[index - 1].x)
  assert.ok(runDistance(stepAt(10_000)) - runDistance(stepAt(9_000)) > runDistance(stepAt(1_000)) - runDistance(0))
})

test('standing still, a runner crashes into the first obstacle when they reach it', () => {
  const course = new Course(5)
  const sim = new RunnerSim(course)
  sim.runTo(stepAt(60_000))
  const first = course.obstacles[0]
  assert.notEqual(sim.state.crashedAt, null)
  // Their front (less the forgiveness) has just reached its near side (plus the forgiveness).
  const front = runDistance(sim.state.crashedAt!) + RUNNER_WIDTH
  assert.ok(front > first.x && front < first.x + 20, `crashed with the front at ${front}, the obstacle at ${first.x}`)
})

// A player who sees each obstacle coming and jumps or ducks for it, as a careful person would.
function autoRun(seed: number, untilMs: number): { sim: RunnerSim; inputs: RunInput[] } {
  const course = new Course(seed)
  const sim = new RunnerSim(course)
  const inputs: RunInput[] = []
  const act = (action: RunInput['action']): void => {
    const input = { n: inputs.length + 1, step: sim.state.step + 1, action }
    inputs.push(input)
    sim.add(input)
  }
  const end = stepAt(untilMs)
  while (sim.state.step < end && sim.state.crashedAt === null) {
    const here = runDistance(sim.state.step)
    const next = course.between(here, here + 2_000).find((obstacle) => obstacle.x + obstacle.width > here)
    if (next) {
      const ahead = next.x - (here + RUNNER_WIDTH)
      const speed = (runDistance(sim.state.step + 1) - here) * (1000 / RUN_STEP_MS)
      if (next.kind === 'drone') {
        if (!sim.state.ducking && ahead < speed * 0.25 && sim.state.y === 0) act('duck')
      } else if (sim.state.ducking) act('stand')
      // Jump so the top of the jump is over the middle of it.
      else if (next.kind !== 'high' && sim.state.y === 0 && ahead + next.width / 2 < speed * 0.3) act('jump')
    } else if (sim.state.ducking) act('stand')
    sim.runTo(sim.state.step + 1)
  }
  return { sim, inputs }
}

test('a careful runner can get through the course for a good while', () => {
  for (const seed of [1, 2, 3, 42, 1234]) {
    const { sim } = autoRun(seed, 60_000)
    assert.equal(sim.state.crashedAt, null, `seed ${seed}: crashed at ${sim.state.crashedAt === null ? '' : (sim.state.crashedAt * RUN_STEP_MS) / 1000} s`)
  }
})

test('further wins, and anyone still running at the end shares the win', () => {
  const standings = rankRun([
    { playerId: 'short', crashedAt: 1_000 },
    { playerId: 'long', crashedAt: 5_000 },
    { playerId: 'still', crashedAt: null },
  ], 9_000)
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place]), [['still', 1], ['long', 2], ['short', 3]])
})

function play(playerIds: string[]) {
  const timers = new FakeTimers()
  const sent: Array<{ playerId: string; type: string; data: any }> = []
  const snapshots: any[] = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: dodgeRunServer,
    players: playerIds.map((id, color) => ({ id, name: id, color })),
    transport: {
      send: (playerId, _runId, type, data) => sent.push({ playerId, type, data }),
      snapshot: (playerId, _runId, _time, data) => {
        if (playerId === playerIds[0]) snapshots.push(data)
      },
    },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
  })
  for (const id of playerIds) run.markReady(id)
  run.start()
  const seed = sent.find((message) => message.type === 'round')!.data.seed
  return { run, timers, finished, seed, snapshots }
}

test('the server runs each player with their inputs, in order, as far as they say and no further than there has been time for', () => {
  const { run, timers, seed, snapshots } = play(['ann'])
  const { sim, inputs } = autoRun(seed, 20_000)
  assert.ok(inputs.length > 3)
  timers.advance(RUN_COUNTDOWN_MS + 5_000)
  // Claimed far beyond what there has been time for, and with the inputs arriving backwards.
  run.receive('ann', 'progress', { step: sim.state.step, inputs: inputs.length })
  for (const input of [...inputs].reverse()) run.receive('ann', 'input', input)
  timers.advance(100)
  const ann = snapshots.at(-1).players[0]
  assert.ok(Math.abs(ann.step - stepAt(5_000)) * RUN_STEP_MS < 400, `ran to ${ann.step * RUN_STEP_MS} ms`)
  assert.equal(ann.crashedAt, null)
  timers.advance(15_000)
  run.receive('ann', 'progress', { step: sim.state.step, inputs: inputs.length })
  timers.advance(100)
  assert.equal(snapshots.at(-1).players[0].step, sim.state.step, 'and once there has been time, as far as they say')
})

test('a crash the page reports is checked by the server, and the run ends when everyone has crashed', () => {
  const { run, timers, finished, seed } = play(['ann', 'bob'])
  const lazy = new RunnerSim(new Course(seed))
  lazy.runTo(stepAt(60_000))
  const crashedAt = lazy.state.crashedAt!
  timers.advance(RUN_COUNTDOWN_MS + 30_000)
  run.receive('bob', 'crashed', { step: crashedAt, inputs: 0 })
  assert.equal(finished.length, 0)
  // Ann says she has run far without a single input: she cannot have, and the server finds where she crashed.
  run.receive('ann', 'progress', { step: stepAt(25_000), inputs: 0 })
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => standing.place), [1, 1])
})

test('every input is passed on to everyone else (not back to its sender), so their pages can run that player too', () => {
  const timers = new FakeTimers()
  const moved: Array<{ to: string; data: any }> = []
  const run = new MinigameRun({
    runId: 1,
    minigame: dodgeRunServer,
    players: ['ann', 'bob', 'cat'].map((id, color) => ({ id, name: id, color })),
    transport: {
      send: (playerId, _runId, type, data) => {
        if (type === 'moved') moved.push({ to: playerId, data })
      },
      snapshot: () => {},
    },
    onFinish: () => {},
    onError: (error) => { throw error },
    timers,
  })
  for (const id of ['ann', 'bob', 'cat']) run.markReady(id)
  run.start()
  timers.advance(RUN_COUNTDOWN_MS + 500)
  run.receive('ann', 'input', { n: 1, step: 120, action: 'jump' })
  run.receive('ann', 'input', { n: 1, step: 120, action: 'jump' })
  assert.deepEqual(moved.map((each) => each.to).sort(), ['bob', 'cat'])
  assert.deepEqual(moved[0].data, { playerId: 'ann', n: 1, step: 120, action: 'jump' })
})
