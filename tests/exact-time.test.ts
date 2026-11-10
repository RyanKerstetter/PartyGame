import assert from 'node:assert/strict'
import test from 'node:test'
import {
  EXACT_TIME_COUNTDOWN_MS,
  EXACT_TIME_MAX_TARGET_MS,
  EXACT_TIME_MIN_TARGET_MS,
  EXACT_TIME_SLACK_MS,
  formatOffset,
  latestPossibleMs,
  pickTarget,
  rankPresses,
} from '../packages/shared/src/minigames/exact-time.ts'

test('the target is a whole number of hundredths in its range, its ends included', () => {
  assert.equal(pickTarget(() => 0), EXACT_TIME_MIN_TARGET_MS)
  assert.equal(pickTarget(() => 0.999999), EXACT_TIME_MAX_TARGET_MS)
  for (let index = 0; index < 200; index += 1) {
    const target = pickTarget(Math.random)
    assert.ok(target % 10 === 0 && target >= EXACT_TIME_MIN_TARGET_MS && target <= EXACT_TIME_MAX_TARGET_MS)
  }
})

test('the closest press wins, early or late, and equally close presses share a place', () => {
  const standings = rankPresses(4000, [
    { playerId: 'late', elapsedMs: 4100 },
    { playerId: 'early', elapsedMs: 3950 },
    { playerId: 'also-late', elapsedMs: 4050 },
    { playerId: 'asleep', elapsedMs: null },
  ])
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place, standing.score]), [
    ['early', 1, 50],
    ['also-late', 1, 50],
    ['late', 3, 100],
    ['asleep', 4, null],
  ])
  assert.equal(standings[0].detail, '3.950 s (−0.050)')
  assert.equal(standings[3].detail, 'Did not press')
})

test('a press cannot be later than the server has waited since it sent the round, less the countdown', () => {
  assert.equal(latestPossibleMs(EXACT_TIME_COUNTDOWN_MS + 4000), 4000 + EXACT_TIME_SLACK_MS)
  assert.ok(latestPossibleMs(1000) < 0, 'before GO, nobody can have pressed')
})

test('how far off a press was is signed', () => {
  assert.equal(formatOffset(42), '+0.042')
  assert.equal(formatOffset(-1500), '−1.500')
  assert.equal(formatOffset(0), '±0.000')
})
