import assert from 'node:assert/strict'
import test from 'node:test'
import ringOutServer from '../apps/server/src/minigames/ring-out.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  launchVelocity,
  outMoments,
  outTime,
  rankRing,
  RING_AIM_MS,
  RING_CENTER,
  RING_INTRO_MS,
  RING_MAX_SPEED,
  RING_MIN_RADIUS,
  RING_PLAYER_RADIUS,
  RING_SLACK_MS,
  RING_START_RADIUS,
  ringRadius,
  simulateTurn,
} from '../packages/shared/src/minigames/ring-out.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

test('an aim is at most full power, and the platform shrinks each turn to its smallest', () => {
  const full = launchVelocity({ x: 3, y: 4 })
  assert.ok(Math.abs(full.vx - 0.6 * RING_MAX_SPEED) < 1e-9 && Math.abs(full.vy - 0.8 * RING_MAX_SPEED) < 1e-9)
  assert.deepEqual(launchVelocity({ x: 0.5, y: 0 }), { vx: 0.5 * RING_MAX_SPEED, vy: 0 })
  assert.deepEqual(launchVelocity(undefined), { vx: 0, vy: 0 })
  assert.equal(ringRadius(1), RING_START_RADIUS)
  assert.ok(ringRadius(2) < ringRadius(1))
  assert.equal(ringRadius(1000), RING_MIN_RADIUS)
})

test('a turn comes out the same every time from the same start, and everyone stops', () => {
  const start = [
    { id: 'a', x: 250, y: 350, vx: 700, vy: 30, },
    { id: 'b', x: 450, y: 352, vx: -200, vy: 0 },
    { id: 'c', x: 350, y: 200, vx: 0, vy: 600 },
  ]
  const one = simulateTurn(start, RING_START_RADIUS)
  const two = simulateTurn(start.map((body) => ({ ...body })), RING_START_RADIUS)
  assert.deepEqual(one, two)
  assert.ok(one.knocks.length > 0, 'they knock into each other')
  for (const [index, body] of one.bodies.entries()) {
    if (one.fellAt[index] === null) assert.deepEqual([body.vx, body.vy], [0, 0])
  }
  assert.deepEqual(start[0], { id: 'a', x: 250, y: 350, vx: 700, vy: 30 }, 'what it was given is not changed')
})

test('a hard knock sends a player off the edge, and the one knocked off falls', () => {
  const run = simulateTurn([
    { id: 'hitter', x: RING_CENTER - 100, y: RING_CENTER, vx: RING_MAX_SPEED, vy: 0 },
    { id: 'target', x: RING_CENTER + 100, y: RING_CENTER, vx: 0, vy: 0 },
  ], 200)
  assert.equal(run.fellAt[0], null, 'the hitter stops at the knock')
  assert.notEqual(run.fellAt[1], null, 'the target goes off')
  assert.ok(run.bodies[0].x < RING_CENTER + 200 - RING_PLAYER_RADIUS)
})

test('the last one standing wins, and the rest rank by when they went out, to the step', () => {
  const standings = rankRing([
    { playerId: 'early', outAt: outTime(1, 40) },
    { playerId: 'last', outAt: null },
    { playerId: 'late', outAt: outTime(3, 90) },
    { playerId: 'a-little-sooner', outAt: outTime(3, 60) },
    { playerId: 'same-moment', outAt: outTime(3, 60) },
  ])
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place]), [
    ['last', 1], ['late', 2], ['a-little-sooner', 3], ['same-moment', 3], ['early', 5],
  ])
  assert.equal(standings[0].detail, 'Last one standing')
  assert.equal(standings[1].detail, 'Out in turn 3')
})

test('if the last ones all go out in the same turn, the last of them to fall wins', () => {
  const standings = rankRing([{ playerId: 'first', outAt: outTime(4, 30) }, { playerId: 'second', outAt: outTime(4, 75) }])
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place, standing.detail]), [
    ['second', 1, 'Last to fall (turn 4)'],
    ['first', 2, 'Out in turn 4'],
  ])
})

test('those left beyond the shrinking edge go out as it reaches them: the nearer the middle, the later', () => {
  const run = simulateTurn([
    { id: 'far', x: RING_CENTER + 250, y: RING_CENTER, vx: 0, vy: 0 },
    { id: 'near', x: RING_CENTER - 220, y: RING_CENTER, vx: 0, vy: 0 },
    { id: 'safe', x: RING_CENTER, y: RING_CENTER, vx: 0, vy: 0 },
    { id: 'slid-off', x: RING_CENTER, y: RING_CENTER + 200, vx: 0, vy: RING_MAX_SPEED },
  ], 260)
  const [far, near, safe, slidOff] = outMoments(run, 260, 200)
  assert.equal(safe, null)
  assert.ok(slidOff !== null && slidOff <= run.frames.length, 'off the edge in the slide, at its step')
  assert.ok(far !== null && near !== null && far >= run.frames.length && near > far)
})

test('the server runs a turn once everyone has aimed, and ends it when one is left', () => {
  const timers = new FakeTimers()
  const sent: Array<{ playerId: string; type: string; data: any }> = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: ringOutServer,
    players: [{ id: 'ann', name: 'Ann', color: 0 }, { id: 'bob', name: 'Bob', color: 1 }],
    transport: { send: (playerId, _runId, type, data) => sent.push({ playerId, type, data }), snapshot: () => {} },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
  })
  run.markReady('ann')
  run.markReady('bob')
  run.start()
  timers.advance(RING_INTRO_MS)
  const turn = sent.find((message) => message.type === 'turn')!.data
  assert.equal(turn.turn, 1)
  const ann = turn.players.find((player: { id: string }) => player.id === 'ann')
  const bob = turn.players.find((player: { id: string }) => player.id === 'bob')
  // Ann flies straight at Bob at full power, and Bob sits still: Bob goes over the edge.
  const length = Math.hypot(bob.x - ann.x, bob.y - ann.y)
  run.receive('ann', 'aim', { turn: 1, n: 1, x: (bob.x - ann.x) / length, y: (bob.y - ann.y) / length })
  assert.equal(sent.filter((message) => message.type === 'launch').length, 0, 'Bob has not aimed')
  run.receive('bob', 'aim', { turn: 1, n: 1, x: 0, y: 0 })
  const launch = sent.find((message) => message.type === 'launch')!.data
  assert.deepEqual(launch.ended.map((player: { out: boolean }) => player.out), [false, true])
  timers.advance(20_000)
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place]), [['ann', 1], ['bob', 2]])
})

test('a turn goes ahead when the time to aim is up, with whoever has not aimed standing still', () => {
  const timers = new FakeTimers()
  const launches: any[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: ringOutServer,
    players: [{ id: 'ann', name: 'Ann', color: 0 }, { id: 'bob', name: 'Bob', color: 1 }],
    transport: { send: (playerId, _runId, type, data) => {
      if (type === 'launch' && playerId === 'ann') launches.push(data)
    }, snapshot: () => {} },
    onFinish: () => {},
    onError: (error) => { throw error },
    timers,
  })
  run.markReady('ann')
  run.markReady('bob')
  run.start()
  timers.advance(RING_INTRO_MS + RING_AIM_MS + RING_SLACK_MS)
  assert.equal(launches.length, 1)
  assert.deepEqual(launches[0].players.map((player: { vx: number; vy: number }) => [player.vx, player.vy]), [[0, 0], [0, 0]])
})
