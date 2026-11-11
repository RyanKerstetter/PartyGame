import assert from 'node:assert/strict'
import test from 'node:test'
import hammerThrowServer from '../apps/server/src/minigames/hammer-throw.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  HAMMER_COUNTDOWN_MS,
  HAMMER_EDGE_LOSS,
  HAMMER_MAX_DISTANCE,
  HAMMER_MAX_HOLD_MS,
  HAMMER_METRES_PER_SPEED,
  HAMMER_SECTOR,
  HAMMER_SPIN_UP,
  HAMMER_THROWS,
  rankThrows,
  spinAngle,
  spinRate,
  throwOf,
  throwStart,
} from '../packages/shared/src/minigames/hammer-throw.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

// The hold times from `from` to `to` that make a fair throw, a millisecond apart.
function fairHolds(seed: number, n: number, from: number, to: number): number[] {
  const holds: number[] = []
  for (let hold = from; hold <= to; hold += 1) if (throwOf(seed, n, hold).fair) holds.push(hold)
  return holds
}

// The same, in runs: each moment of a turn when a throw would land fair, the whole of it (not one cut off where the
// search started or stopped).
function fairWindows(seed: number, n: number, from: number, to: number): number[][] {
  const windows: number[][] = []
  for (const hold of fairHolds(seed, n, from, to)) {
    const last = windows.at(-1)
    if (last && hold === last.at(-1)! + 1) last.push(hold)
    else windows.push([hold])
  }
  return windows.filter((window) => window[0] > from && window.at(-1)! < to)
}

test('the hammer keeps speeding up for as long as it is held, and is let go of before long', () => {
  assert.equal(spinRate(0), 0)
  assert.equal(spinRate(1_000), HAMMER_SPIN_UP)
  assert.equal(spinRate(4_000), HAMMER_SPIN_UP * 4)
  assert.ok(spinAngle(1, 500) > 1, 'it goes anticlockwise')
  assert.equal(HAMMER_MAX_DISTANCE, HAMMER_METRES_PER_SPEED * spinRate(HAMMER_MAX_HOLD_MS))
})

test('the longer the spin, the further a throw can go, but the shorter the moment to let go', () => {
  const early = fairWindows(7, 1, 3_500, 4_500)[0]
  const late = fairWindows(7, 1, 5_500, 6_500)[0]
  assert.ok(early.length > 45 && early.length < 65, `about 4 s in, a window of ${early.length} ms`)
  assert.ok(late.length > 28 && late.length < 42, `about 6 s in, a window of ${late.length} ms`)
  const best = (window: number[]): number => Math.max(...window.map((hold) => throwOf(7, 1, hold).distance))
  assert.ok(best(late) > best(early) + 20, `${best(early)} m then ${best(late)} m`)
})

test('only a throw let go of dead centre goes its full distance: at the edge of the sector it loses some', () => {
  const window = fairWindows(7, 1, 4_000, 5_000)[0]
  const throws = window.map((hold) => ({ hold, ...throwOf(7, 1, hold) }))
  const middle = throws.reduce((best, each) => (each.distance > best.distance ? each : best))
  const edge = throws[0]
  const off = Math.abs(Math.atan2(Math.sin(edge.direction - Math.PI / 2), Math.cos(edge.direction - Math.PI / 2)))
  assert.ok(off > (HAMMER_SECTOR / 2) * 0.9, 'the first of the window is at the edge')
  assert.ok(middle.distance > edge.distance * (1 + HAMMER_EDGE_LOSS * 0.6), `${middle.distance} m in the middle, ${edge.distance} m at the edge`)
  assert.ok(Math.abs(middle.distance - HAMMER_METRES_PER_SPEED * spinRate(middle.hold)) < 0.5)
  assert.ok(new Set(throws.map((each) => each.distance)).size > 20, 'throws in the same window come out different')
})

test('each throw starts from a different place, so there is no one hold to learn', () => {
  const starts = [1, 2, 3].map((n) => throwStart(99, n))
  assert.equal(new Set(starts).size, 3)
})

test('the longest fair throw wins, and fouls count for nothing', () => {
  const standings = rankThrows([
    { playerId: 'fouls', throws: [{ direction: 0, distance: 79, fair: false }] },
    { playerId: 'short', throws: [{ direction: 1.5, distance: 40, fair: true }] },
    { playerId: 'long', throws: [{ direction: 1.5, distance: 30, fair: true }, { direction: 1.6, distance: 65.5, fair: true }] },
  ])
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place, standing.detail]), [
    ['long', 1, '65.50 m'],
    ['short', 2, '40.00 m'],
    ['fouls', 3, 'No fair throw'],
  ])
})

test('the server takes the throws in order, from how long each was held, and no longer than there has been time', () => {
  const timers = new FakeTimers()
  const sent: Array<{ type: string; data: any }> = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: hammerThrowServer,
    players: [{ id: 'ann', name: 'Ann', color: 0 }],
    transport: { send: (_playerId, _runId, type, data) => sent.push({ type, data }), snapshot: () => {} },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
  })
  run.markReady('ann')
  run.start()
  const { seed } = sent.find((message) => message.type === 'begin')!.data
  const holds = [1, 2].map((n) => fairWindows(seed, n, 4_000, 5_000)[0][10])
  // Just long enough since GO for the first two holds and a little more.
  timers.advance(HAMMER_COUNTDOWN_MS + holds[0] + holds[1] + 1_000)
  run.receive('ann', 'throw', { n: 2, holdMs: holds[1] })
  assert.equal(sent.filter((message) => message.type === 'thrown').length, 0, 'the second waits for the first')
  run.receive('ann', 'throw', { n: 1, holdMs: holds[0] })
  // Held for 6 s, says the page: there has only been time for about a second of it.
  run.receive('ann', 'throw', { n: 3, holdMs: 6_000 })
  const thrown = sent.filter((message) => message.type === 'thrown').map((message) => message.data)
  assert.deepEqual(thrown.map((each) => each.n), [1, 2, 3])
  assert.deepEqual(thrown.slice(0, 2).map((each) => [each.fair, each.distance]), holds.map((hold, index) => {
    const expected = throwOf(seed, index + 1, hold)
    return [true, expected.distance]
  }))
  assert.ok(thrown[2].distance < 20, `the third went ${thrown[2].distance} m`)
  assert.equal(finished.length, 1, `done after ${HAMMER_THROWS} throws`)
  assert.equal(finished[0].standings[0].detail, `${Math.max(thrown[0].distance, thrown[1].distance).toFixed(2)} m`)
})
