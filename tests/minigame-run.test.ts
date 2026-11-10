import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { defineServerMinigame, type MinigameServerContext } from '../apps/server/src/minigame.ts'
import { MinigameRun, type RunTransport } from '../apps/server/src/minigame-run.ts'
import { defineMinigame, delivery, message, rankStandings, type Delivery, type RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

// A minigame made for these tests: whoever says the highest number wins, and it ends when everyone has said one or
// after a second. It ticks, and sends a snapshot, so the run's loops can be seen.
const highest = defineMinigame({
  id: 'highest-number',
  name: 'Highest Number',
  summary: 'Say a number.',
  controls: '',
  minPlayers: 1,
  maxPlayers: 4,
  tickHz: 10,
  protocol: {
    toServer: { say: message(z.object({ value: z.number().int() }), delivery.acked) },
    toClient: { said: message(z.object({ playerId: z.string() }), delivery.reliable) },
    snapshot: { hz: 5, schema: z.object({ ticks: z.number() }) },
  },
})

type Calls = { ticks: number[]; left: string[]; ctx?: MinigameServerContext<typeof highest.protocol> }

function highestServer(calls: Calls, options: { throwOn?: number } = {}) {
  return defineServerMinigame(highest, (ctx) => {
    calls.ctx = ctx
    const said = new Map<string, number>()
    const finish = (): void => ctx.finish(rankStandings(ctx.players.map((player) => ({
      playerId: player.id,
      score: said.get(player.id) ?? null,
      detail: String(said.get(player.id) ?? '-'),
    })), 'higher'))
    return {
      start: () => {
        ctx.after(1000, finish)
      },
      message(playerId, message) {
        if (message.data.value === options.throwOn) throw new Error('the minigame broke')
        said.set(playerId, message.data.value)
        ctx.broadcast('said', { playerId })
        if (ctx.activePlayerIds().every((id) => said.has(id))) finish()
      },
      tick: (dtMs) => {
        calls.ticks.push(dtMs)
      },
      snapshot: () => ({ ticks: calls.ticks.length }),
      playerLeft: (playerId) => {
        calls.left.push(playerId)
      },
    }
  })
}

const players = [
  { id: 'ann', name: 'Ann', color: 0 },
  { id: 'bob', name: 'Bob', color: 1 },
]

function makeRun(options: { throwOn?: number } = {}) {
  const timers = new FakeTimers()
  const calls: Calls = { ticks: [], left: [] }
  const sent: Array<{ playerId: string; type: string; data: unknown; how: Delivery }> = []
  const snapshots: Array<{ playerId: string; serverTime: number; data: unknown }> = []
  const transport: RunTransport = {
    send: (playerId, _runId, type, data, how) => sent.push({ playerId, type, data, how }),
    snapshot: (playerId, _runId, serverTime, data) => snapshots.push({ playerId, serverTime, data }),
  }
  const finished: RunResults[] = []
  const errors: unknown[] = []
  const run = new MinigameRun({
    runId: 7,
    minigame: highestServer(calls, options),
    players,
    transport,
    onFinish: (results) => finished.push(results),
    onError: (error) => errors.push(error),
    timers,
  })
  return { run, timers, calls, sent, snapshots, finished, errors }
}

test('a run starts only once everyone in it is ready, and not again', () => {
  const { run } = makeRun()
  assert.equal(run.markReady('ann'), true)
  assert.equal(run.markReady('stranger'), false)
  assert.equal(run.allReady(), false)
  run.markReady('bob')
  assert.equal(run.allReady(), true)
  run.start()
  assert.equal(run.status, 'playing')
  assert.equal(run.markReady('ann'), false, 'nobody is made ready once it is on')
})

test('who has not loaded in time sits it out', () => {
  const { run } = makeRun()
  run.markReady('ann')
  assert.deepEqual(run.dropUnready().map((player) => player.id), ['bob'])
  assert.deepEqual(run.activeIds, ['ann'])
  assert.equal(run.allReady(), true)
})

test('messages are checked against the protocol before the minigame sees them, and go out the way it says', () => {
  const { run, sent } = makeRun()
  run.start()
  assert.equal(run.receive('ann', 'say', { value: 'ten' }), false, 'not what the schema says')
  assert.equal(run.receive('ann', 'shout', { value: 10 }), false, 'not a message of this minigame')
  assert.equal(run.receive('ann', 'toString', {}), false, 'nor anything else an object has')
  assert.equal(run.receive('carl', 'say', { value: 10 }), false, 'not someone in it')
  assert.equal(run.receive('ann', 'say', { value: 10 }), true)
  assert.deepEqual(sent.map(({ playerId, type, how }) => [playerId, type, how.mode]), [['ann', 'said', 'reliable'], ['bob', 'said', 'reliable']])
})

test('when the minigame finishes, the run has the results and stops everything it was running', () => {
  const { run, timers, finished, snapshots } = makeRun()
  run.start()
  run.receive('ann', 'say', { value: 3 })
  run.receive('bob', 'say', { value: 9 })
  assert.equal(run.status, 'finished')
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place]), [['bob', 1], ['ann', 2]])
  assert.equal(snapshots.length, 2, 'a last snapshot went to each player')
  assert.equal(timers.pending, 0, 'no tick, snapshot or timer is left')
  assert.equal(run.receive('ann', 'say', { value: 99 }), false)
})

test('a running minigame ticks and sends snapshots as often as it says, until its own timer ends it', () => {
  const { run, timers, calls, snapshots, finished } = makeRun()
  run.start()
  timers.advance(500)
  assert.equal(calls.ticks.length, 5)
  assert.ok(calls.ticks.every((dt) => dt === 100))
  assert.equal(snapshots.length, 2 * 2, 'two snapshots in half a second, to each of two players')
  assert.equal(calls.ctx?.now(), 500)
  timers.advance(600)
  assert.equal(finished.length, 1)
  const ticks = calls.ticks.length
  timers.advance(1000)
  assert.equal(calls.ticks.length, ticks, 'and no tick after it ended')
})

test('a ticking minigame\'s snapshot is taken just after a tick, with that tick\'s time, so it shows the state at its time', () => {
  const { run, timers, snapshots } = makeRun()
  run.start()
  timers.advance(250)
  // Ticks at 100 and 200; one snapshot is due at 200, just after that tick.
  assert.deepEqual(snapshots.map(({ serverTime, data }) => [serverTime, data]), [[200, { ticks: 2 }], [200, { ticks: 2 }]])
  // Finishing between ticks, at 250: the last snapshot shows the state as of the last tick, and says so.
  run.receive('ann', 'say', { value: 1 })
  run.receive('bob', 'say', { value: 2 })
  assert.deepEqual(snapshots.slice(2).map(({ serverTime, data }) => [serverTime, data]), [[200, { ticks: 2 }], [200, { ticks: 2 }]])
})

test('a minigame cannot send snapshots more often than it ticks', () => {
  assert.throws(() => defineMinigame({ ...highest, id: 'too-many', protocol: { ...highest.protocol, snapshot: { hz: 20, schema: z.object({}) } } }))
})

test('a player who leaves is out of it, and the minigame is told', () => {
  const { run, calls, sent } = makeRun()
  run.start()
  assert.equal(run.removePlayer('bob'), true)
  assert.equal(run.removePlayer('bob'), false)
  assert.deepEqual(calls.left, ['bob'])
  run.receive('ann', 'say', { value: 1 })
  assert.equal(run.status, 'finished', 'everyone still in it has said one')
  assert.ok(sent.every((message) => message.playerId === 'ann'), 'nothing goes to someone who left')
})

test('a minigame that throws stops the run and says why, without taking anything else down', () => {
  const { run, timers, errors } = makeRun({ throwOn: 13 })
  run.start()
  run.receive('ann', 'say', { value: 13 })
  assert.equal(run.status, 'stopped')
  assert.equal((errors[0] as Error).message, 'the minigame broke')
  assert.equal(timers.pending, 0)
})

test('a run that is stopped does nothing more', () => {
  const { run, timers, calls } = makeRun()
  run.start()
  run.stop()
  timers.advance(5000)
  assert.equal(calls.ticks.length, 0)
  assert.equal(run.status, 'stopped')
})
