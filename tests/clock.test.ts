import assert from 'node:assert/strict'
import test from 'node:test'
import { ClockSync } from '../apps/client/src/clock.ts'

test('the server clock is taken to be read halfway through the round trip', () => {
  const clock = new ClockSync()
  assert.equal(clock.synced, false)
  // Sent at 100, the server read 5050, back at 120: the server read it at the page's 110.
  clock.addSample(100, 5050, 120)
  assert.equal(clock.synced, true)
  assert.equal(clock.offset, 4940)
  assert.equal(clock.rttMs, 20)
  assert.equal(clock.serverNow(200), 5140)
})

test('the quickest round trip is trusted most, and only the last few are kept', () => {
  const clock = new ClockSync(3)
  clock.addSample(0, 1010, 20) // quick: offset 1000
  clock.addSample(100, 1300, 300) // slow, and held up on the way back: offset 1100
  assert.equal(clock.offset, 1000)
  clock.addSample(400, 1450, 500)
  clock.addSample(600, 1650, 700)
  assert.equal(clock.offset, 1000, 'the quick one has gone, and the quickest left says 1000')
  assert.equal(clock.rttMs, 100)
})
