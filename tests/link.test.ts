import assert from 'node:assert/strict'
import test from 'node:test'
import { delivery, EVENTS, MinigameLink } from '../packages/shared/src/index.ts'
import { LoopbackChannel } from './fixtures.ts'

type Received = Array<{ runId: number; type: string; data: unknown }>

function linked(options: { now?: () => number; schedule?: (callback: () => void, ms: number) => () => void } = {}) {
  const [aChannel, bChannel] = LoopbackChannel.pair()
  const received: Received = []
  const snapshots: Array<{ runId: number; serverTime: number; data: unknown }> = []
  const a = new MinigameLink(aChannel, { message: () => {} }, options)
  const b = new MinigameLink(bChannel, {
    message: (runId, type, data) => received.push({ runId, type, data }),
    snapshot: (runId, serverTime, data) => snapshots.push({ runId, serverTime, data }),
  })
  return { a, b, aChannel, bChannel, received, snapshots }
}

test('an unreliable message is sent once, plainly', () => {
  const { a, aChannel, received } = linked()
  a.send(1, 'move', { x: 1 }, delivery.unreliable)
  assert.deepEqual(received, [{ runId: 1, type: 'move', data: { x: 1 } }])
  assert.deepEqual(aChannel.sent, [{ event: EVENTS.message, data: { runId: 1, type: 'move', data: { x: 1 } }, reliable: false }])
})

test('a reliable message uses Geckos\' reliable option', () => {
  const { a, aChannel, received } = linked()
  a.send(1, 'event', 'hi', delivery.reliable)
  assert.equal(received.length, 1)
  assert.equal(aChannel.sent[0].reliable, true)
})

test('an acknowledged message is handled once however many copies arrive, and acknowledged every time', () => {
  const { a, aChannel, bChannel, received } = linked()
  a.send(3, 'press', { at: 10 }, delivery.acked)
  assert.deepEqual(received, [{ runId: 3, type: 'press', data: { at: 10 } }])
  assert.equal(a.unacknowledged, 0, 'the acknowledgement came back')
  // The same message again, as a resend would be.
  bChannel.receive(EVENTS.acked, aChannel.sentOf(EVENTS.acked)[0])
  assert.equal(received.length, 1)
  assert.equal(bChannel.sentOf(EVENTS.ack).length, 2)
  a.close()
})

test('an acknowledged message whose acknowledgement does not come is still waiting', () => {
  const { a, bChannel, received } = linked()
  bChannel.held = true
  a.send(1, 'press', {}, delivery.acked)
  assert.equal(received.length, 1)
  assert.equal(a.unacknowledged, 1)
  bChannel.deliver()
  assert.equal(a.unacknowledged, 0)
  a.close()
})

test('a stream sends at once, then only the newest value at most hz times a second', () => {
  let now = 0
  const scheduled: Array<{ at: number; run: () => void }> = []
  const { a, received } = linked({
    now: () => now,
    schedule: (run, ms) => {
      const task = { at: now + ms, run }
      scheduled.push(task)
      return () => scheduled.splice(scheduled.indexOf(task), 1)
    },
  })
  const stream = delivery.latest(10)
  a.send(1, 'input', 1, stream)
  a.send(1, 'input', 2, stream)
  a.send(1, 'input', 3, stream)
  assert.deepEqual(received.map((message) => message.data), [1], 'the first goes at once')
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0].at, 100)
  now = 100
  scheduled.shift()?.run()
  assert.deepEqual(received.map((message) => message.data), [1, 3], 'then the newest, a tenth of a second later')
  now = 250
  a.send(1, 'input', 4, stream)
  assert.deepEqual(received.map((message) => message.data), [1, 3, 4], 'and at once again when it has been long enough')
})

test('streams of different types do not hold each other up', () => {
  const { a, received } = linked({ now: () => 0, schedule: () => () => {} })
  a.send(1, 'aim', 'a', delivery.latest(5))
  a.send(1, 'move', 'm', delivery.latest(5))
  assert.deepEqual(received.map((message) => message.type), ['aim', 'move'])
})

test('snapshots arrive with their time, and messages that do not read are dropped', () => {
  const { a, bChannel, received, snapshots } = linked()
  a.sendSnapshot(2, 1234.5, { players: [] })
  assert.deepEqual(snapshots, [{ runId: 2, serverTime: 1234.5, data: { players: [] } }])
  bChannel.receive(EVENTS.message, { runId: 'two', type: 'x', data: 1 })
  bChannel.receive(EVENTS.message, { runId: 1, data: 1 })
  bChannel.receive(EVENTS.acked, { runId: 1, type: 'x', data: 1 })
  assert.equal(received.length, 0)
})

test('a closed link sends nothing more and hears nothing more', () => {
  const { a, b, received } = linked()
  b.close()
  a.send(1, 'x', 1, delivery.unreliable)
  assert.equal(received.length, 0)
  a.close()
  a.send(1, 'x', 1, delivery.unreliable)
})
