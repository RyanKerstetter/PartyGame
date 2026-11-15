import assert from 'node:assert/strict'
import test from 'node:test'
import { serverMinigames } from '../apps/server/src/minigames/index.ts'
import { PartySession, type SessionConnection } from '../apps/server/src/session.ts'
import { EVENTS, MinigameLink, SessionStateSchema, type SessionState } from '../packages/shared/src/index.ts'
import { FakeTimers, LoopbackChannel, silentLogger } from './fixtures.ts'

const players = [
  { id: 'ann', name: 'Ann', color: 0 },
  { id: 'bob', name: 'Bob', color: 1 },
]

// A player's page as the session sees it: a connection whose far end records what the page is told.
function page(playerId: string) {
  const [serverEnd, pageEnd] = LoopbackChannel.pair()
  const states: SessionState[] = []
  const messages: Array<{ runId: number; type: string; data: unknown }> = []
  pageEnd.on(EVENTS.state, (data) => states.push(SessionStateSchema.parse(data)))
  const pageLink = new MinigameLink(pageEnd, { message: (runId, type, data) => messages.push({ runId, type, data }) })
  const connection: SessionConnection = {
    playerId,
    emit: (event, data, options) => serverEnd.emit(event, data, options),
    link: new MinigameLink(serverEnd, { message: () => {} }),
  }
  return { connection, states, messages, pageLink, last: () => states.at(-1) }
}

function party() {
  const timers = new FakeTimers()
  const { log, lines } = silentLogger()
  const session = new PartySession({ lobbyCode: 'ABCDEF', minigames: serverMinigames, log, timers, loadTimeoutMs: 5000, random: () => 0.5 })
  const ann = page('ann')
  const bob = page('bob')
  session.start()
  session.connect(ann.connection)
  session.connect(bob.connection)
  return { session, timers, ann, bob, lines }
}

test('a party goes from the picker, through loading, to playing once everyone is ready', () => {
  const { session, ann, bob } = party()
  assert.equal(ann.last()?.phase, 'picking', 'a page is told where the party is when it connects')
  assert.equal(session.pick('exact-time', players), undefined)
  assert.equal(ann.last()?.phase, 'loading')
  const runId = ann.last()?.run?.runId ?? 0
  session.ready('ann', runId)
  assert.deepEqual(bob.last()?.readyIds, ['ann'], 'everyone sees who is ready')
  session.ready('bob', runId)
  assert.equal(session.phase, 'playing')
  assert.equal(bob.last()?.phase, 'playing')
  assert.ok(ann.messages.some((message) => message.type === 'round' && message.runId === runId), 'and the minigame began')
  session.end()
})

test('states count up, so a page can tell an old one', () => {
  const { session, ann } = party()
  session.pick('exact-time', players)
  const versions = ann.states.map((state) => state.version)
  assert.deepEqual([...versions].sort((a, b) => a - b), versions)
  assert.equal(new Set(versions).size, versions.length)
  session.end()
})

test('a minigame cannot be picked while one is on, and an unknown one never', () => {
  const { session } = party()
  assert.equal(session.pick('no-such-game', players), 'There is no such minigame.')
  session.pick('exact-time', players)
  assert.equal(session.pick('circle-draw', players), 'A minigame is already on.')
  session.end()
})

test('whoever has not loaded in time sits the minigame out, and everyone is told', () => {
  const { session, timers, ann } = party()
  session.pick('circle-draw', players)
  session.ready('ann', ann.last()?.run?.runId ?? 0)
  timers.advance(5000)
  assert.equal(session.phase, 'playing')
  assert.deepEqual(ann.last()?.run?.activeIds, ['ann'])
  assert.match(ann.last()?.notice ?? '', /Bob did not load in time/)
  session.end()
})

test('nobody loading in time goes back to the picker', () => {
  const { session, timers, ann } = party()
  session.pick('circle-draw', players)
  timers.advance(5000)
  assert.equal(session.phase, 'picking')
  assert.equal(ann.last()?.notice, 'Nobody loaded the minigame in time.')
})

test('a finished minigame shows its results, and can be played again or another picked', () => {
  const { session, ann, bob, timers } = party()
  session.pick('exact-time', players)
  const runId = ann.last()?.run?.runId ?? 0
  session.ready('ann', runId)
  session.ready('bob', runId)
  timers.advance(3000 + 1000)
  session.receive('ann', runId, 'press', { elapsedMs: 900 })
  session.receive('bob', runId, 'press', { elapsedMs: 700 })
  assert.equal(session.phase, 'results')
  const results = bob.last()?.results
  assert.ok(results)
  assert.equal(results.runId, runId)
  assert.equal(results.standings.length, 2)
  assert.ok(ann.messages.some((message) => message.type === 'reveal'))

  assert.equal(session.pick('exact-time', players), undefined, 'the same one again')
  assert.notEqual(ann.last()?.run?.runId, runId, 'as a new run')
  assert.equal(session.lastResults?.runId, runId, 'the last results stay for the lobby')
  session.backToPicking()
  assert.equal(ann.last()?.phase, 'picking')
})

test('a message for an earlier run is dropped', () => {
  const { session, ann } = party()
  session.pick('exact-time', players)
  const first = ann.last()?.run?.runId ?? 0
  session.backToPicking()
  session.pick('exact-time', players)
  const second = ann.last()?.run?.runId ?? 0
  session.ready('ann', second)
  session.ready('bob', second)
  session.receive('ann', first, 'press', { elapsedMs: 100 })
  assert.equal(session.phase, 'playing')
  session.end()
})

test('a player who leaves while it loads is not waited for', () => {
  const { session, ann } = party()
  session.pick('exact-time', players)
  session.ready('ann', ann.last()?.run?.runId ?? 0)
  session.removePlayer('bob')
  assert.equal(session.phase, 'playing')
  session.end()
})

test('a lost connection takes the player out of the minigame on, and if everyone goes, back to the picker', () => {
  const { session, ann, bob } = party()
  session.pick('circle-draw', players)
  const runId = ann.last()?.run?.runId ?? 0
  session.ready('ann', runId)
  session.ready('bob', runId)
  session.disconnect(bob.connection)
  assert.deepEqual(ann.last()?.run?.activeIds, ['ann'])
  session.disconnect(ann.connection)
  assert.equal(session.phase, 'picking')
})

test('ending the party takes everyone back to the lobby and stops what was on', () => {
  const { session, ann, timers } = party()
  session.pick('coin-rush', players)
  const runId = ann.last()?.run?.runId ?? 0
  session.ready('ann', runId)
  session.ready('bob', runId)
  timers.advance(100)
  assert.equal(session.end(), true)
  assert.equal(ann.last()?.phase, 'idle')
  assert.equal(timers.pending, 0, 'its timers are gone too')
})

test('coin rush streams snapshots, and moves a player by the direction they send', () => {
  const { session, timers } = party()
  const snapshots: unknown[] = []
  // Ann's page again, on a connection that records the snapshots it hears (it takes the place of her first).
  const [serverEnd, pageEnd] = LoopbackChannel.pair()
  pageEnd.on(EVENTS.snapshot, (data) => snapshots.push(data))
  session.connect({ playerId: 'ann', emit: (event, data, options) => serverEnd.emit(event, data, options), link: new MinigameLink(serverEnd, { message: () => {} }) })
  session.pick('coin-rush', players)
  const runId = session.state().run?.runId ?? 0
  session.ready('ann', runId)
  session.ready('bob', runId)
  timers.advance(3000)
  const before = (snapshots.at(-1) as { data: { players: Array<{ id: string; x: number }> } }).data.players.find((player) => player.id === 'ann')
  session.receive('ann', runId, 'input', { seq: 1, x: 1, y: 0 })
  timers.advance(1000)
  const after = (snapshots.at(-1) as { data: { players: Array<{ id: string; x: number }> } }).data.players.find((player) => player.id === 'ann')
  // On ice a player speeds up gradually: about 117 units in the first second of a push from rest.
  assert.ok(before && after && after.x > before.x + 80, `${before?.x} → ${after?.x}`)
  assert.ok(snapshots.length >= 70, `${snapshots.length} snapshots in four seconds`)
  session.end()
})
