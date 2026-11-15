import assert from 'node:assert/strict'
import test from 'node:test'
import echoSequenceServer from '../apps/server/src/minigames/echo-sequence.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  ECHO_BETWEEN_MS,
  ECHO_INTRO_MS,
  ECHO_LEAD_MS,
  ECHO_PADS,
  ECHO_START_LENGTH,
  echoInputMs,
  echoPads,
  echoStepMs,
  rankEcho,
} from '../packages/shared/src/minigames/echo-sequence.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

test('each round is the last with one more on the end, never the same pad twice in a row', () => {
  const long = echoPads(5, 30)
  assert.deepEqual(echoPads(5, 7), long.slice(0, 7))
  for (const [index, pad] of long.entries()) {
    assert.ok(Number.isInteger(pad) && pad >= 0 && pad < ECHO_PADS)
    if (index > 0) assert.notEqual(pad, long[index - 1])
  }
  assert.equal(new Set(long).size, ECHO_PADS, 'every pad comes up')
})

test('longer sequences play faster, and there is more time to repeat them', () => {
  assert.ok(echoStepMs(12) < echoStepMs(3))
  assert.ok(echoStepMs(100) >= 220)
  assert.ok(echoInputMs(12) > echoInputMs(3))
})

test('the time to repeat a sequence grows faster than the sequence, and is a whole number of milliseconds', () => {
  let lastExtra = 0
  for (let length = 3; length <= 30; length += 1) {
    const time = echoInputMs(length)
    assert.ok(Number.isInteger(time), `${length} pads: ${time}`)
    // What each extra pad adds is more than what the one before it added.
    const extra = time - echoInputMs(length - 1)
    assert.ok(extra > lastExtra, `${length} pads add ${extra} ms, after ${lastExtra}`)
    lastExtra = extra
  }
})

test('the longest repeated wins, and those who got as far and took as long share a place', () => {
  const standings = rankEcho([
    { playerId: 'first-out', best: 3, out: true, ms: 2_000 },
    { playerId: 'winner', best: 6, out: false, ms: 9_000 },
    { playerId: 'later', best: 5, out: true, ms: 7_000 },
    { playerId: 'also-later', best: 5, out: true, ms: 7_000 },
  ])
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place]), [['winner', 1], ['later', 2], ['also-later', 2], ['first-out', 4]])
  assert.equal(standings[0].detail, 'Last one in (6 long, 9.00 s)')
  assert.equal(standings[1].detail, 'Repeated 5 long in 7.00 s')
})

test('of those who got equally far, whoever repeated the last sequence they got right faster is ahead', () => {
  const standings = rankEcho([
    { playerId: 'slow', best: 5, out: true, ms: 6_400 },
    { playerId: 'fast', best: 5, out: true, ms: 4_250 },
    { playerId: 'middle', best: 5, out: true, ms: 5_100 },
    { playerId: 'further-but-slower', best: 6, out: true, ms: 15_000 },
    { playerId: 'quick-but-short', best: 4, out: true, ms: 800 },
  ])
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place]), [
    ['further-but-slower', 1], ['fast', 2], ['middle', 3], ['slow', 4], ['quick-but-short', 5],
  ])
  // The time only breaks a tie: it does not beat getting further.
  assert.ok(standings[0].score! > standings[1].score!)
  // And a player still in is ahead of one who is out at the same length, however long they took.
  const still = rankEcho([{ playerId: 'out', best: 5, out: true, ms: 100 }, { playerId: 'in', best: 5, out: false, ms: 40_000 }])
  assert.deepEqual(still.map((standing) => standing.playerId), ['in', 'out'])
  // Two still in at the end (it went the distance), told apart by the same time.
  const distance = rankEcho([{ playerId: 'a', best: 28, out: false, ms: 30_500 }, { playerId: 'b', best: 28, out: false, ms: 29_900 }])
  assert.deepEqual(distance.map((standing) => [standing.playerId, standing.place]), [['b', 1], ['a', 2]])
  assert.equal(distance[0].detail, 'Repeated 28 long in 29.90 s')
})

test('those who did not get the first have no time to tell them apart, and share the place', () => {
  const standings = rankEcho([
    { playerId: 'a', best: 0, out: true, ms: null },
    { playerId: 'b', best: 0, out: true, ms: null },
    { playerId: 'c', best: 3, out: true, ms: 3_000 },
  ])
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place]), [['c', 1], ['a', 2], ['b', 2]])
  assert.equal(standings[1].detail, 'Missed the first')
})

function play(playerIds: string[]) {
  const timers = new FakeTimers()
  const sent: Array<{ type: string; data: any }> = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: echoSequenceServer,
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
  timers.advance(ECHO_INTRO_MS)
  const latest = (type: string) => sent.filter((message) => message.type === type).at(-1)?.data
  return { run, timers, finished, latest }
}

test('the server checks every answer: a mistake puts a player out, and the last one in wins', () => {
  const { run, timers, finished, latest } = play(['ann', 'bob'])
  const first = latest('round')
  assert.equal(first.length, ECHO_START_LENGTH)
  const pads = echoPads(first.seed, first.length)
  // The sequence plays, and then Ann takes 1.8 s to repeat it and Bob 2.1 s (their pages time it; the server's clock
  // has to have got that far).
  timers.advance(ECHO_LEAD_MS + first.stepMs * first.length + 1_800)
  run.receive('ann', 'answer', { round: 1, pads, ms: 1_800 })
  timers.advance(300)
  run.receive('bob', 'answer', { round: 1, pads, ms: 2_100 })
  assert.deepEqual(latest('result'), { round: 1, passed: ['ann', 'bob'], failed: [] })
  timers.advance(ECHO_BETWEEN_MS)
  const second = latest('round')
  assert.equal(second.length, ECHO_START_LENGTH + 1)
  const longer = echoPads(second.seed, second.length)
  timers.advance(ECHO_LEAD_MS + second.stepMs * second.length + 900)
  run.receive('bob', 'answer', { round: 2, pads: [...longer.slice(0, 2), (longer[2] + 1) % ECHO_PADS], ms: 900 })
  timers.advance(1_500)
  run.receive('ann', 'answer', { round: 2, pads: longer, ms: 2_400 })
  assert.deepEqual(latest('result'), { round: 2, passed: ['ann'], failed: ['bob'] })
  timers.advance(ECHO_BETWEEN_MS)
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place, standing.detail]), [
    ['ann', 1, `Last one in (${ECHO_START_LENGTH + 1} long, 2.40 s)`],
    ['bob', 2, `Repeated ${ECHO_START_LENGTH} long in 2.10 s`],
  ])
})

test('when the last players both get it wrong in the same round, whoever was faster on the last one they got right wins', () => {
  const { run, timers, finished, latest } = play(['ann', 'bob'])
  const first = latest('round')
  const pads = echoPads(first.seed, first.length)
  // Each takes their own time over round 1 (the page's own timing), and Bob is the quicker.
  timers.advance(ECHO_LEAD_MS + first.stepMs * first.length + 1_700)
  run.receive('bob', 'answer', { round: 1, pads, ms: 1_700 })
  timers.advance(900)
  run.receive('ann', 'answer', { round: 1, pads, ms: 2_600 })
  timers.advance(ECHO_BETWEEN_MS)
  const second = latest('round')
  const longer = echoPads(second.seed, second.length)
  const wrong = [longer[0], (longer[1] + 1) % ECHO_PADS]
  run.receive('ann', 'answer', { round: 2, pads: wrong, ms: 300 })
  run.receive('bob', 'answer', { round: 2, pads: wrong, ms: 200 })
  assert.deepEqual(latest('result'), { round: 2, passed: [], failed: ['ann', 'bob'] })
  timers.advance(ECHO_BETWEEN_MS)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place, standing.detail]), [
    ['bob', 1, `Repeated ${ECHO_START_LENGTH} long in 1.70 s`],
    ['ann', 2, `Repeated ${ECHO_START_LENGTH} long in 2.60 s`],
  ])
})

test('the time a page claims is cut down to what there has been, and a time that is not a time is refused', () => {
  const { run, timers, finished, latest } = play(['ann', 'bob'])
  const first = latest('round')
  const pads = echoPads(first.seed, first.length)
  // Ann claims a minute over a sequence that has not yet finished playing, so she cannot have taken any time at all.
  run.receive('ann', 'answer', { round: 1, pads, ms: 60_000 })
  // Bob sends times that are not times: the answers are not taken at all.
  run.receive('bob', 'answer', { round: 1, pads, ms: Number.NaN })
  run.receive('bob', 'answer', { round: 1, pads, ms: -5 })
  assert.equal(latest('result'), undefined, 'still waiting for Bob')
  // Bob answers properly, after the whole sequence has played and some time to repeat it.
  timers.advance(ECHO_LEAD_MS + first.stepMs * first.length + 1_500)
  run.receive('bob', 'answer', { round: 1, pads: [...pads], ms: 1_400 })
  assert.deepEqual(latest('result'), { round: 1, passed: ['ann', 'bob'], failed: [] })
  timers.advance(ECHO_BETWEEN_MS)
  // Both fail round 2 at once.
  const second = latest('round')
  const wrong = [(echoPads(second.seed, second.length)[0] + 1) % ECHO_PADS]
  run.receive('ann', 'answer', { round: 2, pads: wrong, ms: 100 })
  run.receive('bob', 'answer', { round: 2, pads: wrong, ms: 100 })
  timers.advance(ECHO_BETWEEN_MS)
  // Ann's minute was cut to nothing, which puts her ahead of Bob's real 1.4 s (and not a minute behind him).
  assert.deepEqual(finished[0].standings.map((standing) => standing.playerId), ['ann', 'bob'])
  assert.equal(finished[0].standings[0].detail, `Repeated ${ECHO_START_LENGTH} long in 0.00 s`)
  assert.equal(finished[0].standings[1].detail, `Repeated ${ECHO_START_LENGTH} long in 1.40 s`)
})

test('running out of time is a mistake too', () => {
  const { timers, finished, latest } = play(['ann'])
  const round = latest('round')
  timers.advance(ECHO_LEAD_MS + round.stepMs * round.length + round.inputMs + 1_000)
  assert.deepEqual(latest('result').failed, ['ann'])
  timers.advance(ECHO_BETWEEN_MS)
  assert.equal(finished[0].standings[0].detail, 'Missed the first')
})
