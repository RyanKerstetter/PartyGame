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
  QUICK_DRAW_MAX_RTT_MS,
  QUICK_DRAW_MAX_WAIT_MS,
  QUICK_DRAW_MIN_REACTION_MS,
  QUICK_DRAW_MIN_WAIT_MS,
  QUICK_DRAW_PRESS_MS,
  QUICK_DRAW_RESULT_MS,
  QUICK_DRAW_SLACK_MS,
  QUICK_DRAW_WINS,
  roundWinner,
  shotDeadlineMs,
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
  // On to DRAW of the duel's round on, as the server has it. Returns the round. Each page answers the round (`seen`) as
  // it arrives, which the server hears a round trip after it sent it: `rtts` says how long that is for each player (20
  // ms if not said, or null for a page that never answers). A shot, then, reaches the server `rtt + reaction` after DRAW.
  const toDraw = (rtts: Record<string, number | null> = {}): number => {
    const duel = sent.filter((message) => message.type === 'duel').at(-1)!
    const answers = playerIds
      .flatMap((id) => (rtts[id] === null ? [] : [[id, rtts[id] ?? 20] as const]))
      .sort((a, b) => a[1] - b[1])
    for (const [id, rtt] of answers) {
      timers.advance(Math.max(0, duel.at + rtt - timers.now()))
      run.receive(id, 'seen', { round: duel.data.round })
    }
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
  const round = toDraw({ ann: 20, bob: 100 })
  // Ann reacts in 290 ms and is heard 310 ms after DRAW; Bob, further away, reacts in 230 and is heard at 330.
  timers.advance(310)
  run.receive('ann', 'press', { round, early: false, reactionMs: 290 })
  timers.advance(20)
  run.receive('bob', 'press', { round, early: false, reactionMs: 230 })
  assert.equal(latest('result').winner, 'bob')
})

test('a high ping is no disadvantage: the quicker reaction wins, however much later it is heard', () => {
  const { run, timers, latest, toDraw, results } = tournament(['ann', 'bob'])
  timers.advance(QUICK_DRAW_BRACKET_MS + QUICK_DRAW_INTRO_MS)
  const round = toDraw({ ann: 20, bob: 400 })
  // Ann is heard 270 ms after DRAW. Bob, 380 ms further away, is heard at 640 ms: long after a fixed wait would have
  // given the round to Ann, though he reacted 10 ms quicker.
  timers.advance(270)
  run.receive('ann', 'press', { round, early: false, reactionMs: 250 })
  timers.advance(QUICK_DRAW_GRACE_MS + 100)
  assert.equal(results(), 0, 'Bob could still be quicker')
  timers.advance(640 - 270 - QUICK_DRAW_GRACE_MS - 100)
  run.receive('bob', 'press', { round, early: false, reactionMs: 240 })
  assert.equal(latest('result').winner, 'bob')
  const reaction = (playerId: string) => latest('result').shots.find((shot: { playerId: string }) => shot.playerId === playerId).reactionMs
  assert.deepEqual([reaction('ann'), reaction('bob')], [250, 240])
})

test('how long a shot can be waited for is the other\'s round trip, DRAW, the reaction and the grace, at most the longest', () => {
  assert.equal(shotDeadlineMs(100, 3_000, 250), 100 + 3_000 + 250 + QUICK_DRAW_GRACE_MS)
  assert.equal(shotDeadlineMs(undefined, 3_000, 250), QUICK_DRAW_MAX_RTT_MS + 3_000 + 250 + QUICK_DRAW_GRACE_MS)
  assert.equal(shotDeadlineMs(QUICK_DRAW_MAX_RTT_MS * 5, 3_000, 250), QUICK_DRAW_MAX_RTT_MS + 3_000 + 250 + QUICK_DRAW_GRACE_MS)
})

test('equal reactions are a tie whatever the pings, not a win for the nearer player', () => {
  const { run, timers, latest, toDraw } = tournament(['ann', 'bob'])
  timers.advance(QUICK_DRAW_BRACKET_MS + QUICK_DRAW_INTRO_MS)
  const round = toDraw({ ann: 20, bob: 400 })
  timers.advance(270)
  run.receive('ann', 'press', { round, early: false, reactionMs: 250 })
  timers.advance(380)
  run.receive('bob', 'press', { round, early: false, reactionMs: 250 })
  assert.equal(latest('result').winner, null)
  assert.deepEqual(latest('result').score, [0, 0])
})

test('a player is not kept waiting for one who is nearer and has not fired', () => {
  const { run, timers, latest, toDraw, results } = tournament(['ann', 'bob'])
  timers.advance(QUICK_DRAW_BRACKET_MS + QUICK_DRAW_INTRO_MS)
  const round = toDraw({ ann: 400, bob: 20 })
  // Ann is heard 650 ms after DRAW. By then, a nearer Bob who had reacted quicker than her 250 ms would have been heard.
  timers.advance(650)
  run.receive('ann', 'press', { round, early: false, reactionMs: 250 })
  assert.equal(results(), 1)
  assert.equal(latest('result').winner, 'ann')
})

test('the other is waited for as long as a shot of theirs could still be on its way, and no longer', () => {
  const { run, timers, latest, toDraw, results } = tournament(['ann', 'bob'])
  timers.advance(QUICK_DRAW_BRACKET_MS + QUICK_DRAW_INTRO_MS)
  const round = toDraw({ ann: 20, bob: 100 })
  timers.advance(270)
  run.receive('ann', 'press', { round, early: false, reactionMs: 250 })
  // Bob, a round trip of 100 ms away, would have to be heard by 100 + 250 + grace after DRAW to have been quicker.
  timers.advance(100 + 250 + QUICK_DRAW_GRACE_MS - 270 - 1)
  assert.equal(results(), 0)
  timers.advance(1)
  assert.equal(results(), 1)
  assert.equal(latest('result').winner, 'ann')
})

test('a page that has not answered the round, or answers very late, is waited for only as long as the longest allowed', () => {
  for (const bob of [null, 2_500]) {
    const { run, timers, latest, toDraw, results } = tournament(['ann', 'bob'])
    timers.advance(QUICK_DRAW_BRACKET_MS + QUICK_DRAW_INTRO_MS)
    const round = toDraw({ ann: 20, bob })
    timers.advance(270)
    run.receive('ann', 'press', { round, early: false, reactionMs: 250 })
    timers.advance(QUICK_DRAW_MAX_RTT_MS + 250 + QUICK_DRAW_GRACE_MS - 270 - 1)
    assert.equal(results(), 0, `bob ${bob}`)
    timers.advance(1)
    assert.equal(results(), 1, `bob ${bob}`)
    assert.equal(latest('result').winner, 'ann')
  }
})

test('a false start still gives the round away at once, whatever the pings', () => {
  const { run, timers, latest, toDraw } = tournament(['ann', 'bob'])
  timers.advance(QUICK_DRAW_BRACKET_MS + QUICK_DRAW_INTRO_MS)
  const round = toDraw({ ann: 20, bob: 400 })
  timers.advance(270)
  run.receive('ann', 'press', { round, early: false, reactionMs: 250 })
  run.receive('bob', 'press', { round, early: true, reactionMs: 0 })
  assert.equal(latest('result').winner, 'ann')
})

test('a round where nobody fires is played again, and a shot the server hears before DRAW is a false start', () => {
  const { run, timers, latest, toDraw } = tournament(['ann', 'bob'])
  timers.advance(QUICK_DRAW_BRACKET_MS + QUICK_DRAW_INTRO_MS)
  const first = toDraw()
  timers.advance(QUICK_DRAW_PRESS_MS + QUICK_DRAW_SLACK_MS * 2 + QUICK_DRAW_MAX_RTT_MS)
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
