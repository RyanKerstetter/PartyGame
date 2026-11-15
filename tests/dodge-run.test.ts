import assert from 'node:assert/strict'
import test from 'node:test'
import dodgeRunServer from '../apps/server/src/minigames/dodge-run.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  Course,
  metres,
  rankRun,
  RUN_COUNTDOWN_MS,
  RUN_ACCEL,
  RUN_INPUT_GRACE_MS,
  RUN_SLACK_MS,
  RUN_START_SPEED,
  RUN_STEP_MS,
  runDistance,
  runSpeed,
  RunnerSim,
  RUNNER_WIDTH,
  stepAt,
  type Obstacle,
  type RunInput,
} from '../packages/shared/src/minigames/dodge-run.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

// The first step at which the course has got to `distance`.
function stepOfDistance(distance: number): number {
  let step = 0
  while (runDistance(step) < distance) step += 1
  return Math.max(1, step)
}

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

test('it never stops getting faster: there is no top speed', () => {
  assert.equal(runSpeed(0), RUN_START_SPEED)
  // Every second is faster than the one before it, for as long as a run can last, and by as much as at the start.
  for (let seconds = 1; seconds <= 150; seconds += 1) {
    const covered = runDistance(stepAt(seconds * 1_000)) - runDistance(stepAt((seconds - 1) * 1_000))
    const before = seconds === 1 ? 0 : runDistance(stepAt((seconds - 1) * 1_000)) - runDistance(stepAt((seconds - 2) * 1_000))
    assert.ok(covered > before, `second ${seconds}: ${covered} units, after ${before}`)
    assert.ok(runSpeed(seconds) - runSpeed(seconds - 1) > RUN_ACCEL - 1e-9, 'and just as much faster each second')
  }
  // A minute in it is going several times as fast as at the start, and two minutes in, faster again.
  assert.ok(runSpeed(60) > RUN_START_SPEED * 3)
  assert.ok(runSpeed(120) > runSpeed(60) * 1.7)
  // The distance agrees with the speed (what the page draws and what the server collides with are the same thing).
  const second = (seconds: number): number => runDistance(stepAt(seconds * 1_000 + 1_000)) - runDistance(stepAt(seconds * 1_000))
  for (const seconds of [10, 40, 80, 140]) assert.ok(Math.abs(second(seconds) - runSpeed(seconds + 0.5)) < 1, `${second(seconds)} vs ${runSpeed(seconds + 0.5)}`)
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
      if (next.kind === 'drone' || next.kind === 'flock') {
        if (!sim.state.ducking && ahead < speed * 0.25 && sim.state.y === 0) act('duck')
      } else if (sim.state.ducking) act('stand')
      // Jump so the top of the jump is over the middle of it.
      else if (next.kind !== 'high' && sim.state.y === 0 && ahead + next.width / 2 < speed * 0.3) act('jump')
    } else if (sim.state.ducking) act('stand')
    sim.runTo(sim.state.step + 1)
  }
  return { sim, inputs }
}

test('every obstacle can be got past: a careful runner gets through the course for as long as a run lasts, however fast it goes', () => {
  for (const seed of [1, 2, 3, 42, 1234, 99, 500, 777]) {
    const { sim } = autoRun(seed, 150_000)
    assert.equal(sim.state.crashedAt, null, `seed ${seed}: crashed at ${sim.state.crashedAt === null ? '' : (sim.state.crashedAt * RUN_STEP_MS) / 1000} s`)
  }
})

// A course with just the obstacles it is given.
class FixedCourse extends Course {
  constructor(obstacles: Obstacle[]) {
    super(1)
    this.obstacles.push(...obstacles)
  }

  override ensure(): void {}
}

const flockOf = (): Obstacle => {
  const course = new Course(7)
  course.ensure(200_000)
  return course.obstacles.find((obstacle) => obstacle.kind === 'flock')!
}

test('a flock cannot be jumped, however the jump is timed, but can be slid under', () => {
  const flock = { ...flockOf(), x: 4_000 }
  assert.ok(flock.height > 103 - flock.y + 3, 'it reaches higher than any jump goes')
  // A jump from every distance in front of it, from far too early to far too late.
  for (let before = -300; before <= 600; before += 5) {
    const sim = new RunnerSim(new FixedCourse([flock]))
    const jumpAt = Math.round((before > 0 ? 1 : 0) + stepOfDistance(flock.x - RUNNER_WIDTH - before))
    sim.add({ n: 1, step: jumpAt, action: 'jump' })
    sim.runTo(stepAt(20_000))
    assert.notEqual(sim.state.crashedAt, null, `a jump ${before} units before it got through`)
  }
  // Standing is a crash as well.
  const standing = new RunnerSim(new FixedCourse([flock]))
  standing.runTo(stepAt(20_000))
  assert.notEqual(standing.state.crashedAt, null)
  // Sliding under it is not, for as long as it takes to pass.
  const sliding = new RunnerSim(new FixedCourse([flock]))
  sliding.add({ n: 1, step: stepOfDistance(flock.x - 300), action: 'duck' })
  sliding.add({ n: 2, step: stepOfDistance(flock.x + flock.width + 100), action: 'stand' })
  sliding.runTo(stepAt(20_000))
  assert.equal(sliding.state.crashedAt, null)
})

test('the course has flocks in it, from a few seconds in, and they come often enough that sliding is a must', () => {
  const course = new Course(11)
  const until = runDistance(stepAt(45_000))
  course.ensure(until)
  const before = course.obstacles.filter((obstacle) => obstacle.x < until)
  const flocks = before.filter((obstacle) => obstacle.kind === 'flock')
  assert.ok(flocks.length >= 8, `${flocks.length} flocks`)
  assert.ok(flocks[0].x > runDistance(stepAt(2_500)), 'but not at once')
  assert.ok(flocks.length / before.length > 0.12)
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

test('the server runs each player with their inputs, in order, by its own clock, and sooner as far as the page says, but no further than there has been time for', () => {
  const { run, timers, seed, snapshots } = play(['ann'])
  const { sim, inputs } = autoRun(seed, 20_000)
  assert.ok(inputs.length > 3)
  // Every input arrives well ahead of its step, and in the wrong order.
  timers.advance(RUN_COUNTDOWN_MS + 100)
  for (const input of [...inputs].reverse()) run.receive('ann', 'input', input)
  // The page says nothing more, and by the server's clock alone Ann has been run to a second behind (while any input
  // there might be on the way has time to come).
  timers.advance(4_900)
  let ann = snapshots.at(-1).players[0]
  assert.ok(Math.abs(ann.step * RUN_STEP_MS - (5_000 - RUN_INPUT_GRACE_MS)) <= 100, `ran to ${ann.step * RUN_STEP_MS} ms`)
  assert.equal(ann.crashedAt, null, 'with her inputs she is still running')
  // She says she has run far beyond what there has been time for: she is run as far as there has been (and a little
  // allowed for), and no further.
  run.receive('ann', 'progress', { step: sim.state.step, inputs: inputs.length })
  timers.advance(100)
  ann = snapshots.at(-1).players[0]
  assert.ok(ann.step * RUN_STEP_MS > 5_000 - RUN_INPUT_GRACE_MS + 500, 'sooner than the clock alone')
  assert.ok(ann.step * RUN_STEP_MS <= 5_100 + RUN_SLACK_MS + 100, `ran to ${ann.step * RUN_STEP_MS} ms`)
  assert.equal(ann.crashedAt, null)
  timers.advance(15_000)
  run.receive('ann', 'progress', { step: sim.state.step, inputs: inputs.length })
  timers.advance(100)
  assert.equal(snapshots.at(-1).players[0].step, sim.state.step, 'and once there has been time, as far as they say')
})

// Nobody presses anything, so the first obstacle is where each crashes. Returns the step.
function lazyCrash(seed: number): number {
  const lazy = new RunnerSim(new Course(seed))
  lazy.runTo(stepAt(60_000))
  return lazy.state.crashedAt!
}

test('a crash the page reports is believed once the server has run its player there, which is sooner than its own clock would', () => {
  const { run, timers, finished, seed, snapshots } = play(['ann', 'bob'])
  const crashedAt = lazyCrash(seed)
  const crashedOf = (id: string): number | null => snapshots.at(-1).players.find((player: { id: string }) => player.id === id).crashedAt
  // A moment after they crash (both press nothing), the server's own clock, which waits for inputs, has not found it.
  timers.advance(RUN_COUNTDOWN_MS + crashedAt * RUN_STEP_MS + 100)
  assert.equal(crashedOf('bob'), null)
  run.receive('bob', 'crashed', { step: crashedAt, inputs: 0 })
  timers.advance(100)
  assert.equal(crashedOf('bob'), crashedAt, 'Bob says so, and the server finds the same')
  assert.equal(finished.length, 0)
  // Ann says she has run far without a single input: she cannot have, and the server finds where she crashed.
  run.receive('ann', 'progress', { step: stepAt(25_000), inputs: 0 })
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => standing.place), [1, 1])
})

test('a page that says nothing at all (a tab in the background) crashes where a runner who presses nothing does, by the server\'s clock alone, and the run ends', () => {
  const { timers, finished, seed, snapshots } = play(['ann', 'bob'])
  const crashedAt = lazyCrash(seed)
  // Nobody sends a thing. Until the server has waited for the inputs there might be, nobody is out.
  timers.advance(RUN_COUNTDOWN_MS + crashedAt * RUN_STEP_MS + RUN_INPUT_GRACE_MS - 200)
  assert.deepEqual(snapshots.at(-1).players.map((player: { crashedAt: number | null }) => player.crashedAt), [null, null])
  assert.equal(finished.length, 0)
  timers.advance(400)
  assert.deepEqual(snapshots.at(-1).players.map((player: { crashedAt: number | null }) => player.crashedAt), [crashedAt, crashedAt])
  assert.equal(finished.length, 1, 'with everyone out the run is over: it does not wait for a page to say so')
  assert.deepEqual(finished[0].standings.map((standing) => [standing.place, standing.detail]), [[1, `${metres(crashedAt)} m`], [1, `${metres(crashedAt)} m`]])
})

test('a player whose page goes quiet part way through crashes at the first thing in their way, exactly where their inputs so far put them, and is not still running at the end', () => {
  const { run, timers, finished, seed, snapshots } = play(['ann'])
  // Ann runs well for six seconds, and then her page says nothing more.
  const { inputs } = autoRun(seed, 6_000)
  const expected = new RunnerSim(new Course(seed))
  for (const input of inputs) expected.add(input)
  expected.runTo(stepAt(60_000))
  const crashedAt = expected.state.crashedAt!
  assert.ok(crashedAt > stepAt(5_000), `she lasted until ${(crashedAt * RUN_STEP_MS) / 1000} s`)
  // Her inputs reach the server as she makes them, over the first six seconds.
  timers.advance(RUN_COUNTDOWN_MS)
  let heard = 0
  for (let ms = 0; ms < 6_000; ms += 100) {
    timers.advance(100)
    while (heard < inputs.length && inputs[heard].step * RUN_STEP_MS <= ms + 100) {
      run.receive('ann', 'input', inputs[heard])
      heard += 1
    }
  }
  assert.equal(heard, inputs.length)
  assert.equal(snapshots.at(-1).players[0].crashedAt, null, 'still running')
  timers.advance(Math.max(0, crashedAt * RUN_STEP_MS - 6_000) + RUN_INPUT_GRACE_MS + 500)
  assert.equal(finished.length, 1, 'the run is over, though her page never said she crashed')
  assert.equal(snapshots.at(-1).players[0].crashedAt, crashedAt)
  assert.equal(finished[0].standings[0].detail, `${metres(crashedAt)} m`)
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
