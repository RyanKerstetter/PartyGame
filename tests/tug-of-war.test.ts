import assert from 'node:assert/strict'
import test from 'node:test'
import tugOfWarServer from '../apps/server/src/minigames/tug-of-war.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  ropeOf,
  TUG_BRACKET_MS,
  TUG_COUNTDOWN_MS,
  TUG_MATCH_MS,
  TUG_PULL,
  TUG_WIN,
  tugWinner,
} from '../packages/shared/src/minigames/tug-of-war.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

test('the rope goes towards whoever has clicked more, and no further than the lines', () => {
  assert.equal(ropeOf([10, 10]), 0)
  assert.equal(ropeOf([12, 10]), -2 * TUG_PULL, 'towards the first player')
  assert.equal(ropeOf([10, 15]), 5 * TUG_PULL)
  assert.equal(ropeOf([500, 0]), -TUG_WIN)
})

test('past a line wins; at the end of time, the side the rope is on, then more clicks, then a coin', () => {
  const lead = Math.ceil(TUG_WIN / TUG_PULL)
  const never = (): 0 | 1 => {
    throw new Error('no coin needed')
  }
  assert.equal(tugWinner([lead, 0], false, never), 0)
  assert.equal(tugWinner([3, 3 + lead], false, never), 1)
  assert.equal(tugWinner([5, 4], false, never), null, 'nobody yet')
  assert.equal(tugWinner([5, 4], true, never), 0)
  assert.equal(tugWinner([0, 0], true, () => 1), 1)
})

function tournament(playerIds: string[]) {
  const timers = new FakeTimers()
  const brackets: any[] = []
  const snapshots: any[] = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: tugOfWarServer,
    players: playerIds.map((id, color) => ({ id, name: id, color })),
    transport: {
      send: (playerId, _runId, type, data) => {
        if (type === 'bracket' && playerId === playerIds[0]) brackets.push(data)
      },
      snapshot: (playerId, _runId, _time, data) => {
        if (playerId === playerIds[0]) snapshots.push(data)
      },
    },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
  })
  for (const id of playerIds) run.markReady(id)
  run.start()
  timers.advance(TUG_BRACKET_MS + 40)
  return { run, timers, brackets, snapshots, finished }
}

test('clicking faster pulls the rope over and wins the match, and the tournament', () => {
  const { run, timers, brackets, snapshots, finished } = tournament(['ann', 'bob'])
  assert.equal(brackets.at(-1).phase, 'playing')
  const annSide = brackets.at(-1).bracket.rounds[0].slots[0].players.indexOf('ann')
  timers.advance(TUG_COUNTDOWN_MS)
  // Ann clicks 10 a second, Bob 6, for as long as it takes.
  for (let second = 1; second <= 12 && !snapshots.at(-1)?.matches[0]?.winner; second += 1) {
    timers.advance(1_000)
    run.receive('ann', 'pull', { round: 1, count: second * 10 })
    run.receive('bob', 'pull', { round: 1, count: second * 6 })
  }
  timers.advance(100)
  assert.equal(snapshots.at(-1).matches[0].winner, 'ann')
  assert.ok(Math.abs(ropeOf(snapshots.at(-1).matches[0].pulls)) >= TUG_WIN)
  assert.equal(snapshots.at(-1).matches[0].pulls[annSide] > snapshots.at(-1).matches[0].pulls[1 - annSide], true)
  timers.advance(5_000)
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.detail]), [['ann', 'Champion'], ['bob', 'Runner-up']])
})

test('every click counts, however fast: there is no limit on the rate', () => {
  const { run, timers, snapshots } = tournament(['ann', 'bob'])
  timers.advance(TUG_COUNTDOWN_MS + 500)
  // 20 clicks in the half second since GO is 40 a second, and all of them are counted (the rope is 60 out, not yet won).
  run.receive('ann', 'pull', { round: 1, count: 20 })
  timers.advance(50)
  const pulls = snapshots.at(-1).matches[0].pulls
  assert.equal(Math.max(...pulls), 20, `counted ${pulls}`)
  assert.equal(Math.abs(ropeOf(pulls)), 20 * TUG_PULL)
  assert.equal(snapshots.at(-1).matches[0].winner, null)
  // A count that is lower than the last is ignored: it never goes back.
  run.receive('ann', 'pull', { round: 1, count: 5 })
  timers.advance(50)
  assert.equal(Math.max(...snapshots.at(-1).matches[0].pulls), 20)
})

test('a flurry of clicks that takes the rope past the line wins at once, and time runs out otherwise', () => {
  const quick = tournament(['ann', 'bob'])
  quick.timers.advance(TUG_COUNTDOWN_MS + 500)
  quick.run.receive('ann', 'pull', { round: 1, count: Math.ceil(TUG_WIN / TUG_PULL) })
  quick.timers.advance(50)
  assert.equal(quick.snapshots.at(-1).matches[0].winner, 'ann', 'a lead of 34 in half a second, 68 clicks a second, is allowed')
  const slow = tournament(['ann', 'bob'])
  slow.timers.advance(TUG_COUNTDOWN_MS + 500)
  slow.run.receive('ann', 'pull', { round: 1, count: 12 })
  slow.run.receive('bob', 'pull', { round: 1, count: 4 })
  slow.timers.advance(TUG_MATCH_MS)
  assert.equal(slow.snapshots.at(-1).matches[0].winner, 'ann', 'ahead when time ran out')
  slow.timers.advance(5_000)
  assert.equal(slow.finished.length, 1)
})
