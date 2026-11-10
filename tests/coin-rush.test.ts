import assert from 'node:assert/strict'
import test from 'node:test'
import coinRushServer from '../apps/server/src/minigames/coin-rush.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  COIN_RUSH_COUNTDOWN_MS,
  COIN_RUSH_DURATION_MS,
  COIN_RUSH_HEIGHT,
  COIN_RUSH_PLAYER_RADIUS,
  COIN_RUSH_SPEED,
  COIN_RUSH_WIDTH,
  rankCoins,
  startPositions,
  stepPlayer,
  touchesCoin,
} from '../packages/shared/src/minigames/coin-rush.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

test('a player moves at full speed and no faster, even pushing two ways at once', () => {
  assert.deepEqual(stepPlayer({ x: 100, y: 100 }, { x: 1, y: 0 }, 1000), { x: 100 + COIN_RUSH_SPEED, y: 100 })
  const diagonal = stepPlayer({ x: 400, y: 240 }, { x: 1, y: 1 }, 100)
  assert.ok(Math.abs(Math.hypot(diagonal.x - 400, diagonal.y - 240) - COIN_RUSH_SPEED / 10) < 1e-9)
})

test('a player never leaves the arena', () => {
  assert.deepEqual(stepPlayer({ x: 30, y: 30 }, { x: -1, y: -1 }, 10_000), { x: COIN_RUSH_PLAYER_RADIUS, y: COIN_RUSH_PLAYER_RADIUS })
  assert.deepEqual(stepPlayer({ x: 30, y: 30 }, { x: 1, y: 1 }, 10_000), {
    x: COIN_RUSH_WIDTH - COIN_RUSH_PLAYER_RADIUS,
    y: COIN_RUSH_HEIGHT - COIN_RUSH_PLAYER_RADIUS,
  })
})

test('everyone starts inside the arena, apart', () => {
  const starts = startPositions(8)
  for (const start of starts) assert.ok(start.x > 0 && start.x < COIN_RUSH_WIDTH && start.y > 0 && start.y < COIN_RUSH_HEIGHT)
  for (let a = 0; a < starts.length; a += 1) {
    for (let b = a + 1; b < starts.length; b += 1) {
      assert.ok(Math.hypot(starts[a].x - starts[b].x, starts[a].y - starts[b].y) > COIN_RUSH_PLAYER_RADIUS * 2)
    }
  }
})

test('a coin is picked up when the player touches it, and most coins wins', () => {
  assert.equal(touchesCoin({ x: 0, y: 0 }, { x: 27, y: 0 }), true)
  assert.equal(touchesCoin({ x: 0, y: 0 }, { x: 29, y: 0 }), false)
  assert.deepEqual(rankCoins([{ playerId: 'a', score: 2 }, { playerId: 'b', score: 5 }]).map((standing) => standing.playerId), ['b', 'a'])
})

// ---------------------------------------------------------------------------- the server half

function playAlone() {
  const timers = new FakeTimers()
  const snapshots: Array<{ serverTime: number; data: any }> = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: coinRushServer,
    players: [{ id: 'ann', name: 'Ann', color: 0 }],
    transport: { send: () => {}, snapshot: (_playerId, _runId, serverTime, data) => snapshots.push({ serverTime, data }) },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
    // Every coin in the middle, out of Ann's way.
    random: () => 0.5,
  })
  run.markReady('ann')
  run.start()
  const ann = () => snapshots.at(-1)!.data.players[0]
  return { run, timers, snapshots, finished, ann }
}

test('the server moves a player by their newest input, only once the countdown is over, and says how long it has', () => {
  const { run, timers, snapshots, ann } = playAlone()
  const start = startPositions(1)[0]
  run.receive('ann', 'input', { seq: 1, x: 1, y: 0 })
  timers.advance(COIN_RUSH_COUNTDOWN_MS - 100)
  assert.equal(ann().x, start.x, 'not during the countdown')
  timers.advance(600)
  const played = snapshots.at(-1)!.serverTime - COIN_RUSH_COUNTDOWN_MS
  assert.ok(Math.abs(ann().x - (start.x + (COIN_RUSH_SPEED * played) / 1000)) < 0.01, `x ${ann().x} after ${played} ms`)
  assert.equal(ann().seq, 1)
  assert.ok(Math.abs(ann().ms - played) <= 0.5)

  // A stream sends the same input over and over, and an old one can arrive late: neither changes anything.
  run.receive('ann', 'input', { seq: 1, x: -1, y: 0 })
  run.receive('ann', 'input', { seq: 0, x: 0, y: 1 })
  const x = ann().x
  timers.advance(100)
  assert.ok(ann().x > x && ann().y === start.y, 'still going right')

  run.receive('ann', 'input', { seq: 2, x: 0, y: 0 })
  timers.advance(100)
  assert.equal(ann().seq, 2)
  const stopped = ann().x
  timers.advance(100)
  assert.equal(ann().x, stopped)
})

test('it ends on the first tick at the end, with exactly the play time played', () => {
  const { run, timers, finished, ann } = playAlone()
  run.receive('ann', 'input', { seq: 1, x: 0, y: 1 })
  const endsAt = COIN_RUSH_COUNTDOWN_MS + COIN_RUSH_DURATION_MS
  timers.advance(endsAt - 10)
  assert.equal(finished.length, 0)
  timers.advance(20)
  assert.equal(finished.length, 1)
  assert.equal(ann().ms, COIN_RUSH_DURATION_MS, 'the last snapshot has all of it')
})
