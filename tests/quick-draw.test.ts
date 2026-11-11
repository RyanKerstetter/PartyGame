import assert from 'node:assert/strict'
import test from 'node:test'
import quickDrawServer from '../apps/server/src/minigames/quick-draw.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  isFalseStart,
  pickWait,
  QUICK_DRAW_BRACKET_MS,
  QUICK_DRAW_GRACE_MS,
  QUICK_DRAW_INTRO_MS,
  QUICK_DRAW_MAX_WAIT_MS,
  QUICK_DRAW_MIN_REACTION_MS,
  QUICK_DRAW_MIN_WAIT_MS,
  QUICK_DRAW_PRESS_MS,
  QUICK_DRAW_RESULT_MS,
  QUICK_DRAW_WINS,
  roundWinner,
} from '../packages/shared/src/minigames/quick-draw.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

test('the wait is a whole number of ms in its range, and too soon after DRAW is a false start', () => {
  assert.equal(pickWait(() => 0), QUICK_DRAW_MIN_WAIT_MS)
  assert.equal(pickWait(() => 0.9999999), QUICK_DRAW_MAX_WAIT_MS)
  assert.equal(isFalseStart(true, 0), true)
  assert.equal(isFalseStart(false, QUICK_DRAW_MIN_REACTION_MS - 1), true, 'nobody reacts that fast: a guess')
  assert.equal(isFalseStart(false, QUICK_DRAW_MIN_REACTION_MS), false)
})

test('the first to fire after DRAW wins the round; a false start gives it to the other; otherwise it is played again', () => {
  const fired = (playerId: string, reactionMs: number) => ({ playerId, reactionMs, falseStart: false })
  const early = (playerId: string) => ({ playerId, reactionMs: null, falseStart: true })
  const missed = (playerId: string) => ({ playerId, reactionMs: null, falseStart: false })
  assert.equal(roundWinner([fired('a', 250), fired('b', 210)]), 'b')
  assert.equal(roundWinner([fired('a', 250), missed('b')]), 'a')
  assert.equal(roundWinner([early('a'), fired('b', 400)]), 'b')
  assert.equal(roundWinner([early('a'), missed('b')]), 'b', 'the other did not even have to fire')
  assert.equal(roundWinner([early('a'), early('b')]), null)
  assert.equal(roundWinner([missed('a'), missed('b')]), null)
  assert.equal(roundWinner([fired('a', 200), fired('b', 200)]), null)
})

function tournament(playerIds: string[]) {
  const timers = new FakeTimers()
  const sent: Array<{ type: string; data: any; at: number }> = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: quickDrawServer,
    players: playerIds.map((id, color) => ({ id, name: id, color })),
    transport: { send: (playerId, _runId, type, data) => {
      if (playerId === playerIds[0]) sent.push({ type, data, at: timers.now() })
    }, snapshot: () => {} },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
  })
  for (const id of playerIds) run.markReady(id)
  run.start()
  const latest = (type: string) => sent.filter((message) => message.type === type).at(-1)?.data
  // On to DRAW of the duel's round on, as the server has it. Returns the round.
  const toDraw = (): number => {
    const duel = sent.filter((message) => message.type === 'duel').at(-1)!
    timers.advance(Math.max(0, duel.at + duel.data.readyMs + duel.data.waitMs - timers.now()))
    return duel.data.round
  }
  const results = () => sent.filter((message) => message.type === 'result').length
  return { run, timers, finished, latest, toDraw, results }
}

test('a duel: the first to fire wins each round, a false start gives one away, and the first to three takes it', () => {
  const { run, timers, finished, latest, toDraw } = tournament(['ann', 'bob'])
  assert.equal(latest('bracket').phase, 'bracket')
  timers.advance(QUICK_DRAW_BRACKET_MS + QUICK_DRAW_INTRO_MS)
  assert.equal(latest('bracket').phase, 'playing')
  // Round 1: Bob false-starts, and the round is Ann's at once.
  run.receive('bob', 'press', { round: latest('duel').round, early: true, reactionMs: 0 })
  assert.equal(latest('result').winner, 'ann')
  assert.equal(latest('result').score.reduce((sum: number, wins: number) => sum + wins, 0), 1)
  // Rounds 2 and 3 to Bob, 4 and 5 to Ann.
  for (const quicker of ['bob', 'bob', 'ann', 'ann']) {
    timers.advance(QUICK_DRAW_RESULT_MS)
    const round = toDraw()
    timers.advance(300)
    run.receive(quicker, 'press', { round, early: false, reactionMs: 200 })
    run.receive(quicker === 'ann' ? 'bob' : 'ann', 'press', { round, early: false, reactionMs: 260 })
    assert.equal(latest('result').winner, quicker)
  }
  assert.equal(latest('result').duelWinner, 'ann')
  timers.advance(QUICK_DRAW_RESULT_MS * 2)
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.detail]), [['ann', 'Champion'], ['bob', 'Runner-up']])
  assert.equal(QUICK_DRAW_WINS, 3)
})

test('a round is decided just after the first shot, without waiting for the other', () => {
  const { run, timers, latest, toDraw, results } = tournament(['ann', 'bob'])
  timers.advance(QUICK_DRAW_BRACKET_MS + QUICK_DRAW_INTRO_MS)
  const round = toDraw()
  timers.advance(300)
  run.receive('ann', 'press', { round, early: false, reactionMs: 280 })
  assert.equal(results(), 0, 'a moment, in case the other fired sooner')
  timers.advance(QUICK_DRAW_GRACE_MS)
  assert.equal(results(), 1)
  assert.equal(latest('result').winner, 'ann')
  assert.equal(latest('result').shots.find((shot: { playerId: string }) => shot.playerId === 'bob').reactionMs, null)
})

test('a shot fired sooner but heard a moment later still wins', () => {
  const { run, timers, latest, toDraw } = tournament(['ann', 'bob'])
  timers.advance(QUICK_DRAW_BRACKET_MS + QUICK_DRAW_INTRO_MS)
  const round = toDraw()
  timers.advance(320)
  run.receive('ann', 'press', { round, early: false, reactionMs: 290 })
  timers.advance(QUICK_DRAW_GRACE_MS - 50)
  run.receive('bob', 'press', { round, early: false, reactionMs: 230 })
  assert.equal(latest('result').winner, 'bob')
})

test('a round where nobody fires is played again, and a shot the server hears before DRAW is a false start', () => {
  const { run, timers, latest, toDraw } = tournament(['ann', 'bob'])
  timers.advance(QUICK_DRAW_BRACKET_MS + QUICK_DRAW_INTRO_MS)
  const first = toDraw()
  timers.advance(QUICK_DRAW_PRESS_MS + 1_000)
  assert.deepEqual([latest('result').round, latest('result').winner, latest('result').score], [first, null, [0, 0]])
  timers.advance(QUICK_DRAW_RESULT_MS)
  const second = latest('duel').round
  assert.equal(second, first + 1)
  // Ann's page says it fired 200 ms after DRAW, but the server hears it before DRAW could have been shown.
  run.receive('ann', 'press', { round: second, early: false, reactionMs: 200 })
  const result = latest('result')
  assert.equal(result.shots.find((shot: { playerId: string }) => shot.playerId === 'ann').falseStart, true)
  assert.equal(result.winner, 'bob')
})

test('with three, one has a bye, and the tournament goes on to a final', () => {
  const { run, timers, finished, latest } = tournament(['ann', 'bob', 'cat'])
  timers.advance(QUICK_DRAW_BRACKET_MS + QUICK_DRAW_INTRO_MS)
  const first = latest('bracket').bracket.rounds[0].slots
  const duel = first.find((slot: { players: string[] }) => slot.players.length === 2)
  assert.equal(first.length, 2)
  // The duel's first player false-starts three times: the other wins it.
  for (let index = 0; index < QUICK_DRAW_WINS; index += 1) {
    run.receive(duel.players[0], 'press', { round: latest('duel').round, early: true, reactionMs: 0 })
    timers.advance(QUICK_DRAW_RESULT_MS)
  }
  assert.equal(latest('bracket').bracket.rounds[0].slots.find((slot: { players: string[] }) => slot.players.length === 2).winner, duel.players[1])
  timers.advance(QUICK_DRAW_RESULT_MS)
  assert.equal(latest('bracket').bracket.rounds.length, 2, 'on to the final')
  assert.equal(finished.length, 0)
})
