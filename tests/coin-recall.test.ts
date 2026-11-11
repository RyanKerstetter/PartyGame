import assert from 'node:assert/strict'
import test from 'node:test'
import coinRecallServer from '../apps/server/src/minigames/coin-recall.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  coinCells,
  rankRecall,
  RECALL_CELLS,
  RECALL_COINS,
  RECALL_COUNTDOWN_MS,
  RECALL_GUESS_MS,
  RECALL_SHOW_MS,
} from '../packages/shared/src/minigames/coin-recall.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

test('the coins are the same from the same seed, all on different squares of the board', () => {
  assert.deepEqual(coinCells(12), coinCells(12))
  assert.notDeepEqual(coinCells(12), coinCells(13))
  const cells = coinCells(99)
  assert.equal(new Set(cells).size, RECALL_COINS)
  assert.ok(cells.every((cell) => Number.isInteger(cell) && cell >= 0 && cell < RECALL_CELLS))
})

test('the most coins found wins, and of those level, whoever finished sooner', () => {
  const standings = rankRecall([
    { playerId: 'slow', correct: 12, doneMs: 20_000 },
    { playerId: 'few', correct: 6, doneMs: 3_000 },
    { playerId: 'quick', correct: 12, doneMs: 9_000 },
    { playerId: 'unfinished', correct: 12, doneMs: null },
  ])
  assert.deepEqual(standings.map((standing) => standing.playerId), ['quick', 'slow', 'unfinished', 'few'])
  assert.equal(standings[0].detail, `12 of ${RECALL_COINS} coins`)
})

function play(playerIds: string[]) {
  const timers = new FakeTimers()
  const sent: Array<{ type: string; data: any }> = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: coinRecallServer,
    players: playerIds.map((id, color) => ({ id, name: id, color })),
    transport: { send: (playerId, _runId, type, data) => {
      if (playerId === playerIds[0]) sent.push({ type, data })
    }, snapshot: () => {} },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
  })
  for (const id of playerIds) run.markReady(id)
  run.start()
  const coins = coinCells(sent.find((message) => message.type === 'round')!.data.seed)
  return { run, timers, finished, sent, coins }
}

test('guesses count only once the coins are hidden, once each, and no more than there are coins', () => {
  const { run, timers, finished, coins } = play(['ann', 'bob'])
  timers.advance(RECALL_COUNTDOWN_MS + 1_000)
  run.receive('ann', 'guess', { cell: coins[0] })
  timers.advance(RECALL_SHOW_MS)
  const empty = Array.from({ length: RECALL_CELLS }, (_, cell) => cell).filter((cell) => !coins.includes(cell))
  // Ann: the first coin (again, now it counts), the same square twice, 14 more coins and 5 empty squares, then more.
  run.receive('ann', 'guess', { cell: coins[0] })
  run.receive('ann', 'guess', { cell: coins[0] })
  for (const cell of coins.slice(1, 15)) run.receive('ann', 'guess', { cell })
  for (const cell of empty.slice(0, 5)) run.receive('ann', 'guess', { cell })
  run.receive('ann', 'guess', { cell: coins[19] })
  // Bob: every coin.
  timers.advance(2_000)
  for (const cell of coins) run.receive('bob', 'guess', { cell })
  assert.equal(finished.length, 1, 'over once everyone has used every guess')
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.detail]), [
    ['bob', `${RECALL_COINS} of ${RECALL_COINS} coins`],
    ['ann', `15 of ${RECALL_COINS} coins`],
  ])
})

test('the time to guess runs out', () => {
  const { run, timers, finished, coins } = play(['ann'])
  timers.advance(RECALL_COUNTDOWN_MS + RECALL_SHOW_MS + 100)
  run.receive('ann', 'guess', { cell: coins[3] })
  timers.advance(RECALL_GUESS_MS + 1_000)
  assert.equal(finished.length, 1)
  assert.equal(finished[0].standings[0].detail, `1 of ${RECALL_COINS} coins`)
})
