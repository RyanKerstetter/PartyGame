import assert from 'node:assert/strict'
import test from 'node:test'
import crumbleServer from '../apps/server/src/minigames/crumble.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  CRUMBLE_COLUMNS,
  CRUMBLE_COUNTDOWN_MS,
  CRUMBLE_FALL_MS,
  CRUMBLE_HEIGHT,
  CRUMBLE_PLAYER_RADIUS,
  CRUMBLE_ROWS,
  CRUMBLE_SPEED,
  CRUMBLE_TILE,
  CRUMBLE_TILES,
  CRUMBLE_WIDTH,
  rankCrumble,
  spawnTiles,
  stepCrumble,
  tileAt,
  tileCenter,
} from '../packages/shared/src/minigames/crumble.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

// ---------------------------------------------------------------------------- the floor and moving on it

test("every tile's centre is on that tile, and a point off the floor is on the nearest edge tile", () => {
  for (let tile = 0; tile < CRUMBLE_TILES; tile += 1) assert.equal(tileAt(tileCenter(tile)), tile)
  assert.equal(tileAt({ x: -5, y: -5 }), 0)
  assert.equal(tileAt({ x: CRUMBLE_WIDTH + 5, y: CRUMBLE_HEIGHT + 5 }), CRUMBLE_TILES - 1)
})

test("a player moves at full speed and no faster, and the floor's edges are walls", () => {
  assert.deepEqual(stepCrumble({ x: 100, y: 100 }, { x: 1, y: 0 }, 1000), { x: 100 + CRUMBLE_SPEED, y: 100 })
  const diagonal = stepCrumble({ x: 400, y: 240 }, { x: 1, y: -1 }, 100)
  assert.ok(Math.abs(Math.hypot(diagonal.x - 400, diagonal.y - 240) - CRUMBLE_SPEED / 10) < 1e-9)
  assert.deepEqual(stepCrumble({ x: 30, y: 30 }, { x: -1, y: -1 }, 10_000), { x: CRUMBLE_PLAYER_RADIUS, y: CRUMBLE_PLAYER_RADIUS })
})

test('players start on tiles of their own, off the edge, and apart', () => {
  let seed = 7
  const random = (): number => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  const tiles = spawnTiles(8, random)
  assert.equal(new Set(tiles).size, 8)
  for (const tile of tiles) {
    const column = tile % CRUMBLE_COLUMNS
    const row = Math.floor(tile / CRUMBLE_COLUMNS)
    assert.ok(column > 0 && column < CRUMBLE_COLUMNS - 1 && row > 0 && row < CRUMBLE_ROWS - 1, `tile ${tile} is on the edge`)
    for (const other of tiles) {
      if (other === tile) continue
      const apart = Math.max(Math.abs(column - (other % CRUMBLE_COLUMNS)), Math.abs(row - Math.floor(other / CRUMBLE_COLUMNS)))
      assert.ok(apart >= 3, `tiles ${tile} and ${other} are ${apart} apart`)
    }
  }
  assert.equal(new Set(spawnTiles(8, () => 0.5)).size, 8, 'even when every draw is the same')
})

test('whoever lasted longest wins, and the one left standing is said to be', () => {
  const standings = rankCrumble([
    { playerId: 'early', fellAt: 5_000 },
    { playerId: 'last', fellAt: null },
    { playerId: 'late', fellAt: 9_000 },
    { playerId: 'also-late', fellAt: 9_000 },
  ], 12_000)
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place]), [['last', 1], ['late', 2], ['also-late', 2], ['early', 4]])
  assert.equal(standings[0].detail, 'Last one standing')
  assert.equal(standings[3].detail, 'Fell after 2.0 s')
  // It ends on the tick the last but one falls: the one left still wins.
  const atTheEnd = rankCrumble([{ playerId: 'fell', fellAt: 9_000 }, { playerId: 'left', fellAt: null }], 9_000)
  assert.deepEqual(atTheEnd.map((standing) => [standing.playerId, standing.place]), [['left', 1], ['fell', 2]])
})

// ---------------------------------------------------------------------------- the server half

const ANN = { id: 'ann', name: 'Ann', color: 0 }
const BOB = { id: 'bob', name: 'Bob', color: 1 }

// With every random draw 0.5, the first player starts on the tile in column 10, row 6 (x 400 to 440), and the second
// on the first tile free of it: the corner.
function play(players = [ANN]) {
  const timers = new FakeTimers()
  const snapshots: Array<{ serverTime: number; data: any }> = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: crumbleServer,
    players,
    transport: { send: () => {}, snapshot: (playerId, _runId, serverTime, data) => {
      if (playerId === players[0].id) snapshots.push({ serverTime, data })
    } },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
    random: () => 0.5,
  })
  for (const player of players) run.markReady(player.id)
  run.start()
  const last = () => snapshots.at(-1)!.data
  const player = (id = players[0].id) => last().players.find((each: { id: string }) => each.id === id)
  return { run, timers, finished, last, player }
}

const SPAWN = 6 * CRUMBLE_COLUMNS + 10

test('standing still, a player falls with the tile under them, a second after play starts', () => {
  const { timers, finished, player } = play()
  timers.advance(CRUMBLE_COUNTDOWN_MS + CRUMBLE_FALL_MS - 50)
  assert.equal(player().fellAt, null)
  timers.advance(100)
  assert.ok(Math.abs(player().fellAt - (CRUMBLE_COUNTDOWN_MS + CRUMBLE_FALL_MS)) <= 17, `fell at ${player().fellAt}`)
  assert.equal(finished.length, 1, 'alone, it is over when they fall')
  assert.equal(finished[0].standings[0].detail, 'Fell after 1.0 s')
})

test('a tile crumbles from when it is first stepped on and falls a second later, and the snapshots say so', () => {
  const { run, timers, last, player } = play()
  run.receive('ann', 'input', { seq: 1, x: 1, y: 0 })
  timers.advance(CRUMBLE_COUNTDOWN_MS + 500)
  const crumbling = new Map<number, number>(last().crumbling)
  assert.ok(Math.abs(crumbling.get(SPAWN)! - CRUMBLE_COUNTDOWN_MS) <= 17, 'the start tile, from the start of play')
  assert.ok(crumbling.has(SPAWN + 1) && crumbling.has(SPAWN + 2), 'and each one walked over since')
  assert.equal(last().fallen[SPAWN], '0')
  timers.advance(600)
  assert.equal(last().fallen.length, CRUMBLE_TILES)
  assert.equal(last().fallen[SPAWN], '1', 'gone a second after it was stepped on')
  assert.ok(!new Map(last().crumbling).has(SPAWN))
  assert.equal(player().fellAt, null, 'and its player, having moved on, is still standing')
})

test('walking back onto a tile that has fallen drops you through', () => {
  const { run, timers, finished, player } = play()
  run.receive('ann', 'input', { seq: 1, x: 1, y: 0 })
  timers.advance(CRUMBLE_COUNTDOWN_MS + 1_600)
  // Now 256 units right of the start, on its 7th tile. Going back, the 5th (stepped on 1.125 s into play, so gone at
  // 2.125 s) is fine; the 4th (stepped on at 0.875 s, gone at 1.875 s) is reached at 2.075 s.
  run.receive('ann', 'input', { seq: 2, x: -1, y: 0 })
  timers.advance(300)
  assert.equal(player().fellAt, null)
  timers.advance(300)
  const fellAt = player().fellAt - CRUMBLE_COUNTDOWN_MS
  assert.ok(Math.abs(fellAt - 2_075) <= 17, `fell ${fellAt} ms into play`)
  assert.ok(Math.abs(player().x - (420 + 256 - (fellAt - 1_600) * CRUMBLE_SPEED / 1000)) <= 3, 'where they went through')
  assert.equal(tileAt(player()), SPAWN + 4)
  assert.equal(finished.length, 1)
})

test('with others, it ends when one is left standing, and they win', () => {
  const { run, timers, finished } = play([ANN, BOB])
  run.receive('ann', 'input', { seq: 1, x: 0, y: 1 })
  timers.advance(CRUMBLE_COUNTDOWN_MS + CRUMBLE_FALL_MS + 50)
  assert.equal(finished.length, 1, 'Bob stood still and fell')
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place, standing.detail]), [
    ['ann', 1, 'Last one standing'],
    ['bob', 2, 'Fell after 1.0 s'],
  ])
})

test('nothing moves during the countdown, and a player who has fallen does not move again', () => {
  const carl = { id: 'carl', name: 'Carl', color: 2 }
  const { run, timers, finished, player } = play([ANN, BOB, carl])
  run.receive('ann', 'input', { seq: 1, x: 0, y: 1 })
  run.receive('carl', 'input', { seq: 1, x: 0, y: 1 })
  timers.advance(CRUMBLE_COUNTDOWN_MS - 100)
  assert.equal(player().y, tileCenter(SPAWN).y, 'not yet')
  assert.equal(player().seq, 1, 'though the input is taken')
  timers.advance(100 + CRUMBLE_FALL_MS + 50)
  const bob = player('bob')
  assert.notEqual(bob.fellAt, null, 'Bob stood still')
  assert.equal(finished.length, 0, 'two are still standing')
  run.receive('bob', 'input', { seq: 1, x: 1, y: 0 })
  timers.advance(200)
  assert.deepEqual([player('bob').x, player('bob').y, player('bob').seq], [bob.x, bob.y, 0])
  assert.equal(CRUMBLE_TILE * CRUMBLE_COLUMNS, CRUMBLE_WIDTH)
})
