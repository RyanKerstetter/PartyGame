import assert from 'node:assert/strict'
import test from 'node:test'
import estimationServer from '../apps/server/src/minigames/estimation.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  DOT_RADIUS,
  dotLayout,
  ESTIMATE_GUESS_MS,
  ESTIMATE_HEIGHT,
  ESTIMATE_RANGES,
  ESTIMATE_REVEAL_MS,
  ESTIMATE_ROUNDS,
  ESTIMATE_WIDTH,
  ESTIMATE_WORST,
  lineLayout,
  percentOff,
  pickRounds,
  rankEstimates,
} from '../packages/shared/src/minigames/estimation.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

test('a game has one round of each kind, each answer in its range', () => {
  for (let seed = 1; seed < 30; seed += 1) {
    let state = seed
    const random = () => ((state = (state * 16807) % 2147483647) / 2147483647)
    const rounds = pickRounds(random)
    assert.deepEqual(rounds.map((round) => round.kind).sort(), ['angle', 'dots', 'length'])
    for (const round of rounds) {
      const { min, max } = ESTIMATE_RANGES[round.kind]
      assert.ok(Number.isInteger(round.truth) && round.truth >= min && round.truth <= max)
    }
  }
})

test('how far off is a share of the answer, at most the worst, and no guess is the worst', () => {
  assert.equal(percentOff(110, 100), 10)
  assert.equal(percentOff(80, 100), 20)
  assert.equal(percentOff(1000, 100), ESTIMATE_WORST)
  assert.equal(percentOff(null, 100), ESTIMATE_WORST)
})

test('every dot is drawn, on the board, none touching another, the same from the same seed', () => {
  const dots = dotLayout(42, ESTIMATE_RANGES.dots.max)
  assert.equal(dots.length, ESTIMATE_RANGES.dots.max)
  assert.deepEqual(dotLayout(42, 30), dotLayout(42, 30))
  for (const [index, [x, y]] of dots.entries()) {
    assert.ok(x > DOT_RADIUS && x < ESTIMATE_WIDTH - DOT_RADIUS && y > DOT_RADIUS && y < ESTIMATE_HEIGHT - DOT_RADIUS)
    for (const [ox, oy] of dots.slice(index + 1)) assert.ok(Math.hypot(ox - x, oy - y) > DOT_RADIUS * 2)
  }
})

test('a line is as long as it says and fits on the board', () => {
  for (let seed = 0; seed < 50; seed += 1) {
    const { x1, y1, x2, y2 } = lineLayout(seed, ESTIMATE_RANGES.length.max)
    assert.ok(Math.abs(Math.hypot(x2 - x1, y2 - y1) - ESTIMATE_RANGES.length.max) < 1e-9)
    for (const [x, y] of [[x1, y1], [x2, y2]]) assert.ok(x >= 0 && x <= ESTIMATE_WIDTH && y >= 0 && y <= ESTIMATE_HEIGHT)
  }
})

test('the least off, all told, wins, and a round not guessed counts as the worst', () => {
  const standings = rankEstimates([
    { playerId: 'far', offs: [40, 50, 60] },
    { playerId: 'near', offs: [5, 10, 15] },
    // 5 + 10 + 100 for the round missed: still less off than 150.
    { playerId: 'missed-one', offs: [5, 10] },
  ], 3)
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.score]), [['near', 30], ['missed-one', 115], ['far', 150]])
  assert.equal(standings[0].detail, '10.0% off on average')
})

test('the server takes one guess each, shows them as soon as everyone has, and ranks after the last round', () => {
  const timers = new FakeTimers()
  const sent: Array<{ type: string; data: any }> = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: estimationServer,
    players: [{ id: 'ann', name: 'Ann', color: 0 }, { id: 'bob', name: 'Bob', color: 1 }],
    transport: { send: (playerId, _runId, type, data) => {
      if (playerId === 'ann') sent.push({ type, data })
    }, snapshot: () => {} },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
  })
  run.markReady('ann')
  run.markReady('bob')
  run.start()
  const bobOffs: number[] = []
  for (let round = 1; round <= ESTIMATE_ROUNDS; round += 1) {
    const news = sent.filter((message) => message.type === 'round').at(-1)!.data
    assert.equal(news.round, round)
    run.receive('ann', 'guess', { round, value: news.truth })
    run.receive('ann', 'guess', { round, value: 1 })
    if (round === 1) {
      timers.advance(ESTIMATE_GUESS_MS + 5_000)
    } else run.receive('bob', 'guess', { round, value: Math.round(news.truth / 2) })
    const reveal = sent.filter((message) => message.type === 'reveal').at(-1)!.data
    assert.equal(reveal.round, round)
    bobOffs.push(round === 1 ? ESTIMATE_WORST : percentOff(Math.round(news.truth / 2), news.truth))
    assert.deepEqual(reveal.guesses.map((guess: { off: number }) => guess.off), [0, bobOffs.at(-1)])
    timers.advance(ESTIMATE_REVEAL_MS)
  }
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.detail]), [
    ['ann', '0.0% off on average'],
    ['bob', `${(bobOffs.reduce((sum, off) => sum + off, 0) / ESTIMATE_ROUNDS).toFixed(1)}% off on average`],
  ])
})
