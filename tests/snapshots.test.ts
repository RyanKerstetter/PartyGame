import assert from 'node:assert/strict'
import test from 'node:test'
import { Correction } from '../apps/client/src/minigames/prediction.ts'
import { SnapshotBuffer } from '../apps/client/src/minigames/snapshots.ts'

// ---------------------------------------------------------------------------- snapshots

test('snapshots that arrive out of order are kept in order of the server\'s time', () => {
  const buffer = new SnapshotBuffer<string>()
  assert.equal(buffer.add('b', 200, 0), true)
  assert.equal(buffer.add('a', 100, 0), false, 'an older one is not the newest')
  assert.equal(buffer.add('c', 300, 0), true)
  assert.equal(buffer.newest?.state, 'c')
  const around = buffer.around(150)!
  assert.deepEqual([around.before.state, around.after.state, around.t], ['a', 'b', 0.5])
})

test('a moment past the newest, or before them all, is the newest alone', () => {
  const buffer = new SnapshotBuffer<string>()
  assert.equal(buffer.around(100), undefined)
  buffer.add('a', 100, 0)
  buffer.add('b', 200, 0)
  for (const time of [250, 50]) {
    const around = buffer.around(time)!
    assert.deepEqual([around.before.state, around.after.state, around.t], ['b', 'b', 0])
  }
  assert.deepEqual([buffer.around(200)!.before.state, buffer.around(100)!.after.state], ['b', 'b'])
})

test('snapshots well behind the moment drawn are let go, but never the last two', () => {
  const buffer = new SnapshotBuffer<number>(1_000)
  for (let time = 0; time <= 3_000; time += 50) buffer.add(time, time, time - 100)
  // Drawing at 2 900 and keeping 1 000 ms: nothing from before 1 900 is left, so 1 850 is before them all.
  assert.equal(buffer.around(1_850)?.before.state, 3_000)
  assert.equal(buffer.around(1_925)?.before.state, 1_900)
  const late = new SnapshotBuffer<number>(1_000)
  late.add(1, 0, 10_000)
  late.add(2, 50, 10_000)
  late.add(3, 100, 10_000)
  assert.deepEqual([late.around(60)!.before.state, late.around(60)!.after.state], [2, 3])
})

// ---------------------------------------------------------------------------- easing a correction

test('a correction is drawn where the player was, and eased away', () => {
  const correction = new Correction(80)
  correction.add({ x: 100, y: 50 }, { x: 90, y: 50 })
  assert.deepEqual(correction.apply({ x: 90, y: 50 }), { x: 100, y: 50 }, 'no jump on the frame it arrives')
  correction.fade(80)
  assert.ok(Math.abs(correction.x - 10 / Math.E) < 1e-9, 'about two thirds gone in easeMs')
  for (let frame = 0; frame < 30; frame += 1) correction.fade(16)
  assert.ok(Math.abs(correction.x) < 0.01)
})

test('corrections add up, and one too far is jumped to', () => {
  const correction = new Correction(80, 50)
  correction.add({ x: 0, y: 0 }, { x: 20, y: 0 })
  correction.add({ x: 0, y: 0 }, { x: 20, y: 0 })
  assert.equal(correction.x, -40)
  correction.add({ x: 0, y: 0 }, { x: 20, y: 0 })
  assert.deepEqual([correction.x, correction.y], [0, 0], '60 is past 50')
  correction.add(undefined, { x: 5, y: 5 })
  assert.deepEqual([correction.x, correction.y], [0, 0], 'nothing to correct from')
})
