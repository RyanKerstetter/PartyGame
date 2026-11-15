import assert from 'node:assert/strict'
import test from 'node:test'
import chaosCircuitServer from '../apps/server/src/minigames/chaos-circuit.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  CAR_DRAFT_TOP_SPEED,
  CAR_LENGTH,
  CAR_RADIUS,
  CAR_TOP_SPEED,
  CAR_WIDTH,
  carCorners,
  CIRCUIT_COUNTDOWN_MS,
  CIRCUIT_HALF_WIDTH,
  CIRCUIT_LAPS,
  crashCars,
  DRAFT_MIN_SPEED,
  DRAFT_RANGE,
  DRAFT_WIDTH,
  draftOf,
  gridPositions,
  hasFinished,
  lapOf,
  nearestOnTrack,
  rankRace,
  stepCar,
  TRACK,
  TRACK_SAMPLES,
  trackHeading,
  type Car,
  type CarInput,
} from '../packages/shared/src/minigames/chaos-circuit.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

// Every corner of a car is on the track (to a rounding error).
const bodyOnTrack = (car: Car): boolean =>
  carCorners(car).every((corner) => nearestOnTrack(corner.x, corner.y, car.index).distance <= CIRCUIT_HALF_WIDTH + 1e-6)

const still = (x: number, y: number, angle = 0, speed = 0): Car => ({
  x, y, angle, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, spin: 0, index: 0, progress: 0,
})

test('everyone starts on the track, behind the line, facing round it, with no cars touching', () => {
  const grid = gridPositions(8)
  for (const car of grid) {
    assert.ok(bodyOnTrack(car))
    assert.ok(car.progress < 0)
  }
  for (let a = 0; a < grid.length; a += 1) {
    for (let b = a + 1; b < grid.length; b += 1) assert.equal(crashCars({ ...grid[a] }, { ...grid[b] }), 0)
  }
})

test('a car speeds up to its top speed, and the barriers keep all of it on the track', () => {
  let car = gridPositions(1)[0]
  for (let step = 0; step < 120; step += 1) {
    car = stepCar(car, { throttle: 1, steer: 0.4 }, 50)
    assert.ok(bodyOnTrack(car), `step ${step}: a corner is off the track`)
  }
  assert.ok(Math.hypot(car.vx, car.vy) <= CAR_TOP_SPEED + 1)
})

test('the barrier is met by whatever part of the car reaches it first: a car lying along it gets closer than one nose on', () => {
  const index = 30
  const heading = trackHeading(index)
  // Where a car is when it is `offset` from the middle line, to its left.
  const at = (offset: number, angle: number): Car => ({
    ...still(TRACK[index].x - Math.sin(heading) * offset, TRACK[index].y + Math.cos(heading) * offset, angle), index,
  })
  // Along the track, its side is what is nearest the barrier: 55 out and 9 wide, it only just touches it.
  const along = stepCar(at(CIRCUIT_HALF_WIDTH - CAR_WIDTH / 2 - 1, heading), { throttle: 0, steer: 0 }, 1)
  assert.ok(nearestOnTrack(along.x, along.y, index).distance > CIRCUIT_HALF_WIDTH - CAR_RADIUS + 2, 'it was not pushed in as far as a round car would be')
  assert.ok(bodyOnTrack(along))
  // Across the track, its end reaches the barrier: 55 out and 16 long, it is through it, and is pushed back in.
  const across = stepCar(at(CIRCUIT_HALF_WIDTH - CAR_WIDTH / 2 - 1, heading + Math.PI / 2), { throttle: 0, steer: 0 }, 1)
  const out = nearestOnTrack(across.x, across.y, index).distance
  assert.ok(out < CIRCUIT_HALF_WIDTH - CAR_LENGTH / 2 + 1, `its middle is ${out} from the line`)
  assert.ok(bodyOnTrack(across))
})

test('a corner that hits the barrier swings the car away from it: a nose turned back out, a tail turned in', () => {
  const index = 30
  const heading = trackHeading(index)
  // Near the left barrier (left is anticlockwise of the way round), at 45° to the track, moving at `speed` along its own length.
  const clip = (angle: number, speed: number): Car => stepCar({
    ...still(TRACK[index].x - Math.sin(heading) * 52, TRACK[index].y + Math.cos(heading) * 52, angle, speed), index,
  }, { throttle: 0, steer: 0 }, 1)
  // Nose first, pointing towards the barrier: swung back clockwise (negative spin) to run along it.
  const nose = clip(heading + Math.PI / 4, 300)
  assert.ok(nose.spin < -0.1, `nose first: spin ${nose.spin}`)
  // Tail first, pointing away from it (going backwards into it): swung the other way, the same amount.
  const tail = clip(heading - Math.PI / 4, -300)
  assert.ok(tail.spin > 0.1, `tail first: spin ${tail.spin}`)
  assert.ok(Math.abs(nose.spin + tail.spin) < 0.02, 'and the mirror image of the other (to a little for the track bending)')
  // A car side-on to the barrier, hitting it with both corners at once, is not swung either way.
  const flat = clip(heading + Math.PI / 2, 0)
  assert.ok(Math.abs(flat.spin) < 1e-9, 'one that is not moving into it is not knocked')
  // Barely touching, it is hardly swung at all.
  const brush = stepCar({ ...still(TRACK[index].x - Math.sin(heading) * 52, TRACK[index].y + Math.cos(heading) * 52, heading + Math.PI / 4, 20), index }, { throttle: 0, steer: 0 }, 1)
  assert.ok(Math.abs(brush.spin) < Math.abs(nose.spin) / 5)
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
  // Across the way a is going, its side 3 into a's nose.
  const b: Car = { x: 100 + CAR_LENGTH / 2 + CAR_WIDTH / 2 - 3, y: 100, angle: Math.PI / 2, vx: 0, vy: 0, spin: 0, index: 0, progress: 0 }
  const speed = crashCars(a, b)
  assert.ok(Math.abs(speed - 300) < 1e-6, `${speed}`)
  assert.ok(b.vx > 0 && a.vx < 300)
  assert.ok(Math.abs(b.spin) > 0.5, 'hit side on, it spins')
  assert.ok(Math.abs(a.spin) < 1e-6, 'hit end on, it hardly does')
  assert.equal(crashCars(a, { ...b, x: 300 }), 0, 'apart, nothing happens')
})

test('the whole of each car is what crashes: nose to tail they touch at a car length, side by side at a car width', () => {
  const crash = (dx: number, dy: number, angle = 0): number =>
    crashCars({ ...still(100, 100, 0, 200) }, { ...still(100 + dx, 100 + dy, angle) })
  // In line (a round car would touch at its width, 2 × 18.4, well short of this).
  assert.ok(crash(CAR_LENGTH - 2, 0) > 0, 'nose into tail, overlapping')
  assert.equal(crash(CAR_LENGTH + 2, 0), 0, 'a little further, clear')
  // Side by side: clear at a gap a round car would have hit across.
  assert.ok(crash(0, CAR_WIDTH - 2) > 0, 'alongside, overlapping')
  assert.equal(crash(0, CAR_WIDTH + 2), 0, 'a little further, clear (a round car would be touching)')
  // Corner to corner, with one turned: they touch where their corners reach, not at a round car's edge.
  assert.equal(crash(CAR_LENGTH / 2 + CAR_WIDTH / 2 + 4, 0, Math.PI / 2), 0, 'across, the side is further out than the nose')
})

test('two cars that touch are pushed apart, and no longer overlap', () => {
  const a = still(100, 100, 0.3, 250)
  const b = still(120, 108, -0.4, 0)
  assert.ok(crashCars(a, b) > 0)
  // Pushed apart along the least overlap, and a second look finds them touching at most.
  const again = crashCars({ ...a, vx: 0, vy: 0 }, { ...b, vx: 0, vy: 0 })
  assert.equal(again, 0)
})

test('a car in the slipstream of another one drafts: right behind it, in line, going fast', () => {
  const leader = still(500, 400, 0, CAR_TOP_SPEED)
  const behind = (gap: number, aside = 0, angle = 0): number => draftOf(still(500 - CAR_LENGTH - gap, 400 + aside, angle), [leader])
  const close = behind(2)
  const far = behind(DRAFT_RANGE - 20)
  assert.ok(close > 0.8, `close behind: ${close}`)
  assert.ok(far > 0 && far < close, 'less the further back')
  assert.equal(behind(DRAFT_RANGE + 10), 0, 'too far back')
  assert.ok(behind(10, DRAFT_WIDTH / 2) < behind(10) && behind(10, DRAFT_WIDTH / 2) > 0, 'less to the side')
  assert.equal(behind(10, DRAFT_WIDTH + 2), 0, 'out of the strip')
  assert.equal(behind(10, 0, Math.PI), 0, 'facing the wrong way')
  assert.equal(draftOf(still(500 + CAR_LENGTH + 10, 400, 0), [leader]), 0, 'in front of it, there is nothing to draft')
  assert.equal(draftOf(still(500 - CAR_LENGTH - 10, 400, 0), [still(500, 400, 0, DRAFT_MIN_SPEED - 10)]), 0, 'it is going too slowly to make one')
  assert.equal(draftOf(still(500 - CAR_LENGTH - 10, 400, 0), []), 0, 'alone')
  // The strongest of several counts.
  assert.equal(draftOf(still(500 - CAR_LENGTH - 10, 400, 0), [leader, still(100, 100, 0, 400)]), behind(10))
})

test('drafting is along the way the car in front is moving, not the way it is pointing', () => {
  // A leader pointing across the track but sliding along it: the slipstream follows where it goes.
  const sliding: Car = { ...still(500, 400, Math.PI / 2), vx: CAR_TOP_SPEED, vy: 0 }
  assert.ok(draftOf(still(500 - CAR_LENGTH - 5, 400, 0), [sliding]) > 0.5)
  assert.equal(draftOf(still(500, 400 - CAR_LENGTH - 5, 0), [sliding]), 0, 'and not behind where it points')
})

test('in a slipstream a car gets up speed faster and goes on to a higher top speed', () => {
  // A second down the straight after the start line (a car never reaches a barrier in that time).
  const speedAfter = (draft: number, ms: number): number => {
    let car = gridPositions(1)[0]
    for (let step = 0; step < ms / 20; step += 1) car = stepCar(car, { throttle: 1, steer: 0 }, 20, undefined, draft)
    return Math.hypot(car.vx, car.vy)
  }
  const alone = speedAfter(0, 1000)
  const half = speedAfter(0.5, 1000)
  const full = speedAfter(1, 1000)
  assert.ok(alone < half && half < full, `${alone} < ${half} < ${full}`)
  assert.ok(full > alone * 1.08, 'a clear difference')
  assert.equal(speedAfter(-3, 1000), alone, 'nothing less than none')
  assert.equal(speedAfter(9, 1000), full, 'nor more than all of it')
  assert.ok(CAR_DRAFT_TOP_SPEED > CAR_TOP_SPEED * 1.25, 'and the most it can add is well worth having')
})

test('the tow works whatever the keys are doing, as long as the car is rolling forward', () => {
  // A car already going down the straight: with no key held, in a slipstream it keeps its speed better than alone.
  const start = gridPositions(1)[0]
  const rolling = { ...start, vx: Math.cos(start.angle) * 200, vy: Math.sin(start.angle) * 200 }
  const forwardOf = (car: Car): number => car.vx * Math.cos(car.angle) + car.vy * Math.sin(car.angle)
  const after = (input: { throttle: number; steer: number }, draft: number): number => {
    let car = rolling
    for (let step = 0; step < 25; step += 1) car = stepCar(car, input, 20, undefined, draft)
    return forwardOf(car)
  }
  const coastAlone = after({ throttle: 0, steer: 0 }, 0)
  const coastDrafting = after({ throttle: 0, steer: 0 }, 1)
  assert.ok(coastAlone > 0 && coastAlone < 200, 'alone, coasting, it slows down')
  assert.ok(coastDrafting > coastAlone + 30, `towed it keeps its speed much better (${coastDrafting} against ${coastAlone})`)
  assert.ok(after({ throttle: 0, steer: 0 }, 0.5) > coastAlone && after({ throttle: 0, steer: 0 }, 0.5) < coastDrafting, 'in proportion')
  // Braking and steering are towed too (it is only the car rolling forward that counts).
  assert.ok(after({ throttle: -1, steer: 0.5 }, 1) > after({ throttle: -1, steer: 0.5 }, 0))
  // A car going backwards, or not moving at all, is not towed.
  const parked = { ...start, vx: 0, vy: 0 }
  assert.ok(Math.abs(forwardOf(stepCar(parked, { throttle: 0, steer: 0 }, 100, undefined, 1))) < 1e-9)
  const reversing = { ...start, vx: -Math.cos(start.angle) * 60, vy: -Math.sin(start.angle) * 60 }
  assert.ok(forwardOf(stepCar(reversing, { throttle: 0, steer: 0 }, 100, undefined, 1)) <= forwardOf(stepCar(reversing, { throttle: 0, steer: 0 }, 100, undefined, 0)) + 1e-9)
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
  assert.equal(latest.cars[0].draft, 0, 'alone, there is no slipstream to be in')
})

test('the server drafts a car that is right behind another, and not the one in front', () => {
  const timers = new FakeTimers()
  let latest: any
  const run = new MinigameRun({
    runId: 1,
    minigame: chaosCircuitServer,
    players: [{ id: 'ann', name: 'Ann', color: 0 }, { id: 'bob', name: 'Bob', color: 1 }],
    transport: { send: () => {}, snapshot: (playerId, _runId, _time, data) => {
      if (playerId === 'ann') latest = data
    } },
    onFinish: () => {},
    onError: (error) => { throw error },
    timers,
  })
  run.markReady('ann')
  run.markReady('bob')
  run.start()
  const seq = { ann: 0, bob: 0 }
  const last: Record<string, CarInput | undefined> = {}
  // Inputs only count when they change, as the page sends them.
  const go = (id: 'ann' | 'bob', input: CarInput): void => {
    const before = last[id]
    if (before && before.throttle === input.throttle && before.steer === input.steer) return
    last[id] = input
    seq[id] += 1
    run.receive(id, 'input', { seq: seq[id], ...input })
  }
  // Steering for a point.
  const toward = (car: any, x: number, y: number): CarInput => {
    const wanted = Math.atan2(y - car.y, x - car.x)
    const off = Math.atan2(Math.sin(wanted - car.angle), Math.cos(wanted - car.angle))
    return { throttle: 1, steer: Math.max(-1, Math.min(1, off * 3)) }
  }
  timers.advance(CIRCUIT_COUNTDOWN_MS)
  let bobDrafted = 0
  let annDrafted = 0
  for (let ms = 0; ms < 2_600; ms += 1000 / 60) {
    timers.advance(1000 / 60)
    const [ann, bob] = latest.cars
    // Ann drives the start straight; Bob, a moment later, tucks in right behind her.
    const ahead = TRACK[(ann.index + 6) % TRACK_SAMPLES]
    go('ann', toward(ann, ahead.x, ahead.y))
    if (ms > 600) go('bob', toward(bob, ann.x - Math.cos(ann.angle) * 40, ann.y - Math.sin(ann.angle) * 40))
    if (ms > 1_000) {
      bobDrafted = Math.max(bobDrafted, bob.draft)
      annDrafted = Math.max(annDrafted, ann.draft)
    }
  }
  assert.ok(bobDrafted > 0, `Bob, behind her, was in her slipstream (${bobDrafted})`)
  assert.equal(annDrafted, 0, 'and she, in front, never was')
})
