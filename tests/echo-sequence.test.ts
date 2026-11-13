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

test('the longest repeated wins, and those out in the same round share a place', () => {
  const standings = rankEcho([
    { playerId: 'first-out', best: 3, out: true },
    { playerId: 'winner', best: 6, out: false },
    { playerId: 'later', best: 5, out: true },
    { playerId: 'also-later', best: 5, out: true },
  ])
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place]), [['winner', 1], ['later', 2], ['also-later', 2], ['first-out', 4]])
  assert.equal(standings[0].detail, 'Last one in (6 long)')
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
  run.receive('ann', 'answer', { round: 1, pads })
  run.receive('bob', 'answer', { round: 1, pads })
  assert.deepEqual(latest('result'), { round: 1, passed: ['ann', 'bob'], failed: [] })
  timers.advance(ECHO_BETWEEN_MS)
  const second = latest('round')
  assert.equal(second.length, ECHO_START_LENGTH + 1)
  const longer = echoPads(second.seed, second.length)
  run.receive('ann', 'answer', { round: 2, pads: longer })
  run.receive('bob', 'answer', { round: 2, pads: [...longer.slice(0, 2), (longer[2] + 1) % ECHO_PADS] })
  assert.deepEqual(latest('result'), { round: 2, passed: ['ann'], failed: ['bob'] })
  timers.advance(ECHO_BETWEEN_MS)
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place, standing.detail]), [
    ['ann', 1, `Last one in (${ECHO_START_LENGTH + 1} long)`],
    ['bob', 2, `Repeated ${ECHO_START_LENGTH} long`],
  ])
})

test('running out of time is a mistake too', () => {
  const { timers, finished, latest } = play(['ann'])
  const round = latest('round')
  timers.advance(ECHO_LEAD_MS + round.stepMs * round.length + round.inputMs + 1_000)
  assert.deepEqual(latest('result').failed, ['ann'])
  timers.advance(ECHO_BETWEEN_MS)
  assert.equal(finished[0].standings[0].detail, 'Missed the first')
})
