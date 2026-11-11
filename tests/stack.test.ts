import assert from 'node:assert/strict'
import test from 'node:test'
import stackServer from '../apps/server/src/minigames/stack.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  dropBlock,
  layerSpeed,
  slideLeft,
  STACK_BASE,
  STACK_COUNTDOWN_MS,
  STACK_MAX_MS,
  STACK_MAX_SPEED,
  STACK_PERFECT,
  STACK_SWING,
  STACK_WIDTH,
} from '../packages/shared/src/minigames/stack.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

test('a block slides from side to side, from the left on odd layers and the right on even ones, faster each layer', () => {
  const width = 120
  const leftmost = STACK_WIDTH / 2 - STACK_SWING - width / 2
  const rightmost = STACK_WIDTH / 2 + STACK_SWING - width / 2
  assert.equal(slideLeft(1, width, 0), leftmost)
  assert.equal(slideLeft(2, width, 0), rightmost)
  const there = ((STACK_SWING * 2) / layerSpeed(1)) * 1000
  assert.ok(Math.abs(slideLeft(1, width, there) - rightmost) < 1e-9, 'all the way across')
  assert.ok(Math.abs(slideLeft(1, width, there * 2) - leftmost) < 1e-9, 'and back')
  assert.ok(Math.abs(slideLeft(1, width, there / 2) - (STACK_WIDTH - width) / 2) < 1e-9, 'over the middle half way')
  assert.ok(layerSpeed(2) > layerSpeed(1))
  assert.equal(layerSpeed(10_000), STACK_MAX_SPEED)
  assert.ok(dropBlock(STACK_BASE, slideLeft(1, STACK_BASE.width, 0)).block === null, 'even the first block can miss')
})

test('what hangs over is cut off, a near miss lands dead on, and a miss is a miss', () => {
  const below = { left: 100, width: 200 }
  assert.deepEqual(dropBlock(below, 130), { block: { left: 130, width: 170 }, perfect: false, cut: { left: 300, width: 30 } })
  assert.deepEqual(dropBlock(below, 60), { block: { left: 100, width: 160 }, perfect: false, cut: { left: 60, width: 40 } })
  assert.deepEqual(dropBlock(below, 100 + STACK_PERFECT), { block: below, perfect: true, cut: null })
  assert.deepEqual(dropBlock(below, 320), { block: null, perfect: false, cut: { left: 320, width: 200 } })
})

function play(playerIds: string[]) {
  const timers = new FakeTimers()
  const placed: any[] = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: stackServer,
    players: playerIds.map((id, color) => ({ id, name: id, color })),
    transport: { send: (playerId, _runId, type, data) => {
      if (type === 'placed' && playerId === playerIds[0]) placed.push(data)
    }, snapshot: () => {} },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
  })
  for (const id of playerIds) run.markReady(id)
  run.start()
  return { run, timers, placed, finished }
}

// How long after it started a layer's block is at `left`, going the first way across.
function msTo(layer: number, width: number, left: number): number {
  const fromLeft = left + width / 2 - (STACK_WIDTH / 2 - STACK_SWING)
  const along = layer % 2 === 1 ? fromLeft : STACK_SWING * 2 - fromLeft
  return (along / layerSpeed(layer)) * 1000
}

test('the server drops each block where the page timed it, in order however the drops arrive', () => {
  const { run, timers, placed } = play(['ann'])
  timers.advance(STACK_COUNTDOWN_MS + 10_000)
  const first = msTo(1, STACK_BASE.width, STACK_BASE.left + 20)
  const second = msTo(2, STACK_BASE.width - 20, STACK_BASE.left + 20)
  run.receive('ann', 'drop', { layer: 2, ms: second })
  assert.equal(placed.length, 0, 'the second waits for the first')
  run.receive('ann', 'drop', { layer: 1, ms: first })
  assert.equal(placed.length, 2)
  assert.ok(Math.abs(placed[0].left - (STACK_BASE.left + 20)) < 1e-6 && Math.abs(placed[0].width - (STACK_BASE.width - 20)) < 1e-6)
  assert.equal(placed[1].perfect, true)
  run.receive('ann', 'drop', { layer: 1, ms: 0 })
  assert.equal(placed.length, 2, 'a drop for a layer already placed changes nothing')
})

test('a miss ends a tower, and the game ends when every tower has; the highest wins', () => {
  const { run, timers, placed, finished } = play(['ann', 'bob'])
  timers.advance(STACK_COUNTDOWN_MS + 5_000)
  run.receive('ann', 'drop', { layer: 1, ms: msTo(1, STACK_BASE.width, STACK_BASE.left) })
  run.receive('bob', 'drop', { layer: 1, ms: 0 })
  assert.equal(placed.find((each) => each.playerId === 'bob').width, 0, 'Bob dropped his at the far left: a miss')
  assert.equal(finished.length, 0)
  run.receive('ann', 'drop', { layer: 2, ms: msTo(2, STACK_BASE.width, STACK_BASE.left) })
  run.receive('ann', 'drop', { layer: 3, ms: 0 })
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place, standing.detail]), [
    ['ann', 1, '2 blocks'],
    ['bob', 2, '0 blocks'],
  ])
})

test('nobody can take longer than there has been, and the time runs out', () => {
  const { run, timers, placed, finished } = play(['ann'])
  timers.advance(STACK_COUNTDOWN_MS + 1_000)
  run.receive('ann', 'drop', { layer: 1, ms: 9_000 })
  // Taken as about a second, the most it can have been: the block is where it was then, not 9 s on.
  assert.ok(Math.abs(placed[0].left - slideLeft(1, STACK_BASE.width, 1_250)) < 1e-6 || placed[0].width === 0)
  timers.advance(STACK_MAX_MS)
  assert.equal(finished.length, 1)
})
