import assert from 'node:assert/strict'
import test from 'node:test'
import colorClashServer from '../apps/server/src/minigames/color-clash.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  CLASH_COLORS,
  COLOR_CLASH_COUNTDOWN_MS,
  COLOR_CLASH_TIMEOUT_MS,
  COLOR_CLASH_WORDS,
  isMatch,
  makeCards,
  rankClash,
} from '../packages/shared/src/minigames/color-clash.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

test('the words are the same from the same seed, about half match, and none is the same as the one before', () => {
  assert.deepEqual(makeCards(1234), makeCards(1234))
  assert.notDeepEqual(makeCards(1234), makeCards(4321))
  let matches = 0
  for (let seed = 0; seed < 50; seed += 1) {
    const cards = makeCards(seed)
    assert.equal(cards.length, COLOR_CLASH_WORDS)
    cards.forEach((card, index) => {
      assert.ok(card.word >= 0 && card.word < CLASH_COLORS.length && card.ink >= 0 && card.ink < CLASH_COLORS.length)
      if (index > 0) assert.notDeepEqual(card, cards[index - 1])
      if (isMatch(card)) matches += 1
    })
  }
  const share = matches / (50 * COLOR_CLASH_WORDS)
  assert.ok(share > 0.4 && share < 0.6, `${share} of the words match`)
})

test('fewest mistakes wins, then the fastest, and anyone who did not finish comes after', () => {
  const standings = rankClash([
    { playerId: 'fast-sloppy', answered: 24, mistakes: 3, ms: 9_000 },
    { playerId: 'slow-careful', answered: 24, mistakes: 0, ms: 20_000 },
    { playerId: 'quick-careful', answered: 24, mistakes: 0, ms: 15_000 },
    { playerId: 'unfinished', answered: 20, mistakes: 0, ms: null },
    { playerId: 'idle', answered: 0, mistakes: 0, ms: null },
  ])
  assert.deepEqual(standings.map((standing) => standing.playerId), ['quick-careful', 'slow-careful', 'fast-sloppy', 'unfinished', 'idle'])
  assert.equal(standings[0].detail, '0 mistakes · 15.00 s')
  assert.equal(standings[4].detail, 'Did not answer')
})

function play(playerIds: string[]) {
  const timers = new FakeTimers()
  const sent: Array<{ playerId: string; type: string; data: any }> = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: colorClashServer,
    players: playerIds.map((id, color) => ({ id, name: id, color })),
    transport: { send: (playerId, _runId, type, data) => sent.push({ playerId, type, data }), snapshot: () => {} },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
    random: () => 0.25,
  })
  for (const id of playerIds) run.markReady(id)
  run.start()
  const seed = sent.find((message) => message.type === 'round')!.data.seed
  return { run, timers, finished, cards: makeCards(seed), sent }
}

test('the server counts mistakes itself, takes the last answer as the time, and ends when everyone is done', () => {
  const { run, timers, finished, cards } = play(['ann', 'bob'])
  timers.advance(COLOR_CLASH_COUNTDOWN_MS + 12_000)
  cards.forEach((card, index) => {
    run.receive('ann', 'answer', { index, accept: isMatch(card), ms: 500 * (index + 1) })
    // Bob gets the first two wrong, and answers them last.
    const order = (index + 2) % COLOR_CLASH_WORDS
    run.receive('bob', 'answer', { index: order, accept: order < 2 ? !isMatch(cards[order]) : isMatch(cards[order]), ms: 300 * (index + 1) })
  })
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place, standing.detail]), [
    ['ann', 1, '0 mistakes · 12.00 s'],
    ['bob', 2, '2 mistakes · 7.20 s'],
  ])
})

test('an answer cannot be later than the server could have seen, and the time runs out', () => {
  const { run, timers, finished, cards } = play(['ann'])
  timers.advance(COLOR_CLASH_COUNTDOWN_MS + 2_000)
  run.receive('ann', 'answer', { index: 0, accept: isMatch(cards[0]), ms: 50_000 })
  timers.advance(COLOR_CLASH_TIMEOUT_MS)
  assert.equal(finished.length, 1)
  assert.equal(finished[0].standings[0].detail, `1/${COLOR_CLASH_WORDS} answered, 0 mistakes`)
})
