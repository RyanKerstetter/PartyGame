import assert from 'node:assert/strict'
import test from 'node:test'
import dodgeballServer from '../apps/server/src/minigames/dodgeball.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  assignTeams,
  BALL_RADIUS,
  ballHits,
  ballStarts,
  DODGE_COUNTDOWN_MS,
  DODGE_HEIGHT,
  DODGE_MIDDLE,
  DODGE_WIDTH,
  DODGER_RADIUS,
  rankDodgeball,
  stepBall,
  stepDodger,
  THROW_SPEED,
  throwBall,
} from '../packages/shared/src/minigames/dodgeball.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers, streamInput } from './fixtures.ts'

test('the teams are as even as they can be', () => {
  let seed = 3
  const random = (): number => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  for (const count of [2, 3, 5, 8]) {
    const teams = assignTeams(Array.from({ length: count }, (_, index) => `p${index}`), random)
    const left = [...teams.values()].filter((team) => team === 0).length
    assert.ok(Math.abs(left - (count - left)) <= 1, `${count}: ${left} on the left`)
  }
})

test('there is a ball for every player, half on each side', () => {
  for (const count of [2, 3, 6, 8]) {
    const balls = ballStarts(count)
    assert.equal(balls.length, count)
    assert.equal(new Set(balls.map((ball) => ball.id)).size, count)
    const left = balls.filter((ball) => ball.x < DODGE_MIDDLE).length
    assert.ok(left === Math.ceil(count / 2) && balls.every((ball) => !ball.live && ball.holder === null))
  }
})

test('nobody can cross the middle line, or leave the court', () => {
  const left = stepDodger({ x: 300, y: 200 }, { x: 1, y: 0 }, 10_000, 0)
  assert.equal(left.x, DODGE_MIDDLE - DODGER_RADIUS)
  const right = stepDodger({ x: 700, y: 200 }, { x: -1, y: -1 }, 10_000, 1)
  assert.deepEqual([right.x, right.y], [DODGE_MIDDLE + DODGER_RADIUS, DODGER_RADIUS])
  const corner = stepDodger({ x: 900, y: 500 }, { x: 1, y: 1 }, 10_000, 1)
  assert.deepEqual([corner.x, corner.y], [DODGE_WIDTH - DODGER_RADIUS, DODGE_HEIGHT - DODGER_RADIUS])
})

test('a thrown ball is live until it hits a wall or slows down, and only hurts the other team', () => {
  const [ball] = ballStarts(2)
  const thrown = throwBall(ball, { x: 200, y: 270 }, 0, 'ann', 0)
  assert.ok(thrown.live && thrown.vx === THROW_SPEED && thrown.x > 200)
  assert.ok(ballHits(thrown, { x: thrown.x + 20, y: 270 }, 1), 'the other team')
  assert.ok(!ballHits(thrown, { x: thrown.x + 20, y: 270 }, 0), 'not your own')
  assert.ok(!ballHits(thrown, { x: thrown.x + DODGER_RADIUS + BALL_RADIUS + 2, y: 270 }, 1), 'not out of reach')
  // Into the far wall: dead, and back off it.
  let flying = thrown
  for (let step = 0; step < 200 && flying.live; step += 1) flying = stepBall(flying, 10)
  assert.equal(flying.live, false)
  assert.ok(flying.vx <= 0 || Math.abs(flying.vx) < 5, 'off the wall or nearly stopped')
  // A slow throw is dead before it gets far.
  const slow = stepBall({ ...thrown, vx: 320, vy: 0, x: 300 }, 400)
  assert.equal(slow.live, false)
  // A dead ball rolls to a stop.
  let rolling = { ...thrown, live: false, vx: 200, vy: 0, x: 300 }
  for (let step = 0; step < 300; step += 1) rolling = stepBall(rolling, 10)
  assert.deepEqual([rolling.vx, rolling.vy], [0, 0])
})

test('the winning team shares the win, the other the place after, and a draw is a win for everyone', () => {
  const players = [
    { playerId: 'ann', team: 0 as const, out: false, hits: 2 },
    { playerId: 'bob', team: 1 as const, out: true, hits: 0 },
    { playerId: 'cat', team: 0 as const, out: true, hits: 1 },
  ]
  const won = rankDodgeball(players, 0)
  assert.deepEqual(won.map((standing) => [standing.playerId, standing.place]), [['ann', 1], ['cat', 1], ['bob', 3]])
  assert.equal(won[0].detail, 'Won with the left team, still in · 2 hits')
  assert.equal(won[1].detail, 'Won with the left team · 1 hit')
  assert.deepEqual(rankDodgeball(players, null).map((standing) => standing.place), [1, 1, 1])
})

// Ann on the left team, Bob on the right (the dice say so), one ball each side, in the middle of the court's height.
function play() {
  const timers = new FakeTimers()
  let latest: any
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: dodgeballServer,
    players: [{ id: 'ann', name: 'Ann', color: 0 }, { id: 'bob', name: 'Bob', color: 1 }],
    transport: { send: () => {}, snapshot: (playerId, _runId, _time, data) => {
      if (playerId === 'ann') latest = data
    } },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
    random: () => 0.5,
  })
  run.markReady('ann')
  run.markReady('bob')
  run.start()
  const player = (id: string) => latest.players.find((each: { id: string }) => each.id === id)
  const ann = streamInput(timers, (data) => run.receive('ann', 'input', data))
  const bob = streamInput(timers, (data) => run.receive('bob', 'input', data))
  ann.set({ seq: 1, x: 0, y: 0 })
  bob.set({ seq: 1, x: 0, y: 0 })
  timers.advance(DODGE_COUNTDOWN_MS)
  // Ann runs to her ball and picks it up, then stops.
  ann.set({ seq: 2, x: 1, y: 0 })
  for (let step = 0; step < 100 && !player('ann').holding; step += 1) timers.advance(20)
  ann.set({ seq: 3, x: 0, y: 0 })
  timers.advance(50)
  return { run, timers, finished, player, latest: () => latest }
}

test('the server: a ball that hits someone on the other team puts them out at once, and the last team with anyone left wins', () => {
  const { run, timers, player, finished } = play()
  assert.equal(player('ann').holding, true, 'Ann has her ball')
  assert.equal(player('ann').team, 0)
  assert.equal(player('bob').team, 1)
  const at = player('bob')
  const from = player('ann')
  run.receive('ann', 'press', { n: 1, angle: Math.atan2(at.y - from.y, at.x - from.x) })
  assert.equal(player('ann').holding, true, 'the last snapshot still has it in her hand')
  for (let step = 0; step < 100 && player('bob').outAt === null; step += 1) timers.advance(10)
  assert.notEqual(player('bob').outAt, null, 'Bob was hit, and is out')
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place]), [['ann', 1], ['bob', 2]])
  assert.equal(finished[0].standings[0].detail, 'Won with the left team, still in · 1 hit')
  assert.equal(finished[0].standings[1].detail, 'Lost with the right team · 0 hits')
})

test('the server: a press with no ball in hand does nothing', () => {
  const { run, timers, player } = play()
  run.receive('bob', 'press', { n: 1, angle: Math.PI })
  timers.advance(500)
  assert.equal(player('ann').outAt, null)
  assert.equal(player('bob').holding, false)
})
