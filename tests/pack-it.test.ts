import assert from 'node:assert/strict'
import test from 'node:test'
import packItServer from '../apps/server/src/minigames/pack-it.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  checkLayout,
  makePuzzle,
  onBoard,
  PACK_COUNTDOWN_MS,
  PACK_SLACK_MS,
  PACK_TIME_MS,
  pieceArea,
  pieceCells,
  placedCells,
  rankPack,
  SHAPE_NAMES,
  type Placement,
  type Puzzle,
  type ShapeName,
} from '../packages/shared/src/minigames/pack-it.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

const sorted = (cells: Array<[number, number]>): string => cells.map(([x, y]) => `${x},${y}`).sort().join(' ')

test('pieces are four, five or six blocks, all joined up, and four turns bring one back as it was', () => {
  const sizes = new Set<number>()
  for (const shape of SHAPE_NAMES) {
    const cells = pieceCells(shape, 0)
    sizes.add(cells.length)
    assert.ok(cells.length >= 4 && cells.length <= 6, `${shape} has ${cells.length}`)
    assert.equal(pieceArea(shape), cells.length)
    assert.equal(new Set(cells.map(([x, y]) => `${x},${y}`)).size, cells.length, 'no square twice')
    assert.ok(cells.every(([x, y]) => x >= 0 && y >= 0) && cells.some(([x]) => x === 0) && cells.some(([, y]) => y === 0), 'its top left is at 0, 0')
    // Every block touches another (it is one piece).
    const seen = new Set([`${cells[0][0]},${cells[0][1]}`])
    for (let grown = true; grown;) {
      grown = false
      for (const [x, y] of cells) {
        const key = `${x},${y}`
        if (seen.has(key)) continue
        if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => seen.has(`${x + dx},${y + dy}`))) {
          seen.add(key)
          grown = true
        }
      }
    }
    assert.equal(seen.size, cells.length, `${shape} is in one piece`)
    assert.equal(sorted(pieceCells(shape, 4)), sorted(cells))
  }
  assert.deepEqual([...sizes].sort(), [4, 5, 6], 'all three sizes')
  // The long one lies along, and stands up when turned once.
  const size = (cells: Array<[number, number]>): [number, number] => [Math.max(...cells.map(([x]) => x)) + 1, Math.max(...cells.map(([, y]) => y)) + 1]
  assert.deepEqual(size(pieceCells('I', 0)), [5, 1])
  assert.deepEqual(size(pieceCells('I', 1)), [1, 5])
  // The cross is the same whichever way it is turned.
  assert.equal(sorted(pieceCells('X', 1)), sorted(pieceCells('X', 0)))
  // No two shapes are the same shape turned.
  const forms = SHAPE_NAMES.map((shape) => [0, 1, 2, 3].map((turn) => sorted(pieceCells(shape, turn))))
  for (let a = 0; a < forms.length; a += 1) {
    for (let b = a + 1; b < forms.length; b += 1) assert.ok(!forms[a].some((form) => forms[b].includes(form)), `${SHAPE_NAMES[a]} and ${SHAPE_NAMES[b]}`)
  }
})

test('every puzzle is made the same from the same seed, awkward, and with more pieces than fit', () => {
  const shapes = new Set<string>()
  for (let seed = 1; seed <= 50; seed += 1) {
    const puzzle = makePuzzle(seed)
    assert.deepEqual(makePuzzle(seed), puzzle)
    assert.ok(puzzle.width >= 9 && puzzle.width <= 13 && puzzle.height >= 7 && puzzle.height <= 10)
    assert.equal(puzzle.area, puzzle.board.filter(Boolean).length)
    assert.ok(puzzle.area < puzzle.width * puzzle.height, 'some of the rectangle is cut away')
    assert.ok(puzzle.pieces.reduce((sum, piece) => sum + pieceArea(piece.shape), 0) > puzzle.area, 'there is more than enough to cover it')
    // Dealt from a shuffled bag: no shape twice until every shape has come once.
    const first = puzzle.pieces.slice(0, SHAPE_NAMES.length).map((piece) => piece.shape)
    assert.equal(new Set(first).size, first.length, `seed ${seed}: a shape came twice`)
    assert.ok(new Set(puzzle.pieces.map((piece) => pieceArea(piece.shape))).size >= 2, 'more than one size')
    shapes.add(`${puzzle.width}x${puzzle.height}:${puzzle.board.map((square) => (square ? 1 : 0)).join('')}`)
  }
  assert.ok(shapes.size >= 45, `${shapes.size} different boards in 50`)
})

const puzzle: Puzzle = { width: 8, height: 6, board: new Array(48).fill(true), area: 48, pieces: [{ id: 0, shape: 'P' }, { id: 1, shape: 'I' }, { id: 2, shape: 'H1' }] }

test('a layout is allowed when every piece is on the board, once, and on no other', () => {
  assert.deepEqual(checkLayout(puzzle, []), { ok: true, covered: 0 })
  assert.deepEqual(checkLayout(puzzle, [{ piece: 0, x: 0, y: 0, rotation: 0 }]), { ok: true, covered: 5 })
  assert.deepEqual(checkLayout(puzzle, [{ piece: 0, x: 0, y: 0, rotation: 0 }, { piece: 1, x: 0, y: 4, rotation: 0 }, { piece: 2, x: 3, y: 0, rotation: 0 }]), { ok: true, covered: 16 })
  assert.equal(checkLayout(puzzle, [{ piece: 0, x: 0, y: 0, rotation: 0 }, { piece: 1, x: 0, y: 2, rotation: 0 }]).ok, false, 'on top of another')
  assert.equal(checkLayout(puzzle, [{ piece: 0, x: 7, y: 0, rotation: 0 }]).ok, false, 'hanging off the edge')
  assert.equal(checkLayout(puzzle, [{ piece: 1, x: 0, y: 2, rotation: 1 }]).ok, false, 'too tall when turned')
  assert.equal(checkLayout(puzzle, [{ piece: 1, x: 0, y: 1, rotation: 1 }]).ok, true, 'but it fits higher up')
  assert.equal(checkLayout(puzzle, [{ piece: 0, x: 0, y: 0, rotation: 0 }, { piece: 0, x: 4, y: 0, rotation: 0 }]).ok, false, 'the same piece twice')
  assert.equal(checkLayout(puzzle, [{ piece: 7, x: 0, y: 0, rotation: 0 }]).ok, false, 'a piece there is not')
  // A square cut out of the board cannot be covered.
  const holed = { ...puzzle, board: puzzle.board.map((_, index) => index !== 0) }
  assert.equal(onBoard(holed, 0, 0), false)
  assert.equal(checkLayout(holed, [{ piece: 0, x: 0, y: 0, rotation: 0 }]).ok, false)
  assert.equal(sorted(placedCells(puzzle, { piece: 0, x: 2, y: 1, rotation: 0 })), sorted(pieceCells('P', 0).map(([x, y]) => [x + 2, y + 1])))
})

// Puts each piece, in turn, at the first spot it fits (top to bottom, left to right, any way turned).
function greedy(puzzle: Puzzle): Placement[] {
  const placements: Placement[] = []
  for (const piece of puzzle.pieces) {
    found: for (let y = 0; y < puzzle.height; y += 1) {
      for (let x = 0; x < puzzle.width; x += 1) {
        for (let rotation = 0; rotation < 4; rotation += 1) {
          const trying = [...placements, { piece: piece.id, x, y, rotation }]
          if (checkLayout(puzzle, trying).ok) {
            placements.push({ piece: piece.id, x, y, rotation })
            break found
          }
        }
      }
    }
  }
  return placements
}

test('a puzzle can be well covered, but not simply filled: there is no set answer', () => {
  let full = 0
  for (let seed = 1; seed <= 30; seed += 1) {
    const puzzle = makePuzzle(seed)
    const checked = checkLayout(puzzle, greedy(puzzle))
    assert.ok(checked.ok && checked.covered >= puzzle.area * 0.5, `seed ${seed}: ${checked.ok ? checked.covered : 'not allowed'} of ${puzzle.area}`)
    if (checked.ok && checked.covered === puzzle.area) full += 1
  }
  assert.equal(full, 0, 'nothing just fills the board')
})

test('the most covered wins, and of those level, whoever got there first', () => {
  const standings = rankPack([
    { playerId: 'later', covered: 96, reachedAt: 40_000 },
    { playerId: 'none', covered: 0, reachedAt: 0 },
    { playerId: 'most', covered: 112, reachedAt: 60_000 },
    { playerId: 'sooner', covered: 96, reachedAt: 30_000 },
  ], 150)
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place]), [['most', 1], ['sooner', 2], ['later', 3], ['none', 4]])
  assert.equal(standings[0].detail, '112 of 150 squares (75%)')
  assert.equal(standings[3].detail, 'Nothing placed')
})

function play(ids: string[]) {
  const timers = new FakeTimers()
  const sent: Array<{ playerId: string; type: string; data: any }> = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: packItServer,
    players: ids.map((id, color) => ({ id, name: id, color })),
    transport: { send: (playerId, _runId, type, data) => sent.push({ playerId, type, data }), snapshot: () => {} },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
  })
  for (const id of ids) run.markReady(id)
  run.start()
  const round = sent.find((message) => message.type === 'round')!.data
  return { run, timers, sent, finished, puzzle: makePuzzle(round.seed) }
}

test('the server takes the newest allowed layout during the packing, tells everyone, and the most covered wins at the end', () => {
  const { run, timers, sent, finished, puzzle } = play(['ann', 'bob'])
  const best = greedy(puzzle)
  assert.ok(best.length >= 3)
  const area = (placements: Placement[]): number => placements.reduce((sum, placement) => sum + pieceArea(puzzle.pieces[placement.piece].shape), 0)
  // Too soon: not taken.
  run.receive('ann', 'layout', { n: 1, placements: best.slice(0, 1) })
  timers.advance(PACK_COUNTDOWN_MS + 1_000)
  const covered = (): Array<[string, number]> => sent.filter((message) => message.type === 'covered' && message.playerId === 'ann').map((message) => [message.data.playerId, message.data.covered])
  assert.deepEqual(covered(), [])
  run.receive('ann', 'layout', { n: 2, placements: best.slice(0, 2) })
  run.receive('bob', 'layout', { n: 1, placements: best.slice(0, 3) })
  timers.advance(1_000)
  // Ann's next is not allowed (two pieces on one spot): ignored. A stale one after it is ignored too.
  run.receive('ann', 'layout', { n: 3, placements: [best[0], { ...best[1], x: best[0].x, y: best[0].y }] })
  run.receive('ann', 'layout', { n: 1, placements: best })
  assert.deepEqual(covered(), [['ann', area(best.slice(0, 2))], ['bob', area(best.slice(0, 3))]])
  // Ann catches up, later than Bob got there: level, and Bob was first.
  timers.advance(1_000)
  run.receive('ann', 'layout', { n: 4, placements: best.slice(0, 3) })
  timers.advance(PACK_TIME_MS)
  // Too late: not taken.
  run.receive('ann', 'layout', { n: 5, placements: best })
  timers.advance(PACK_SLACK_MS * 2)
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place]), [['bob', 1], ['ann', 2]])
  const three = area(best.slice(0, 3))
  assert.equal(finished[0].standings[1].detail, `${three} of ${puzzle.area} squares (${Math.round((three / puzzle.area) * 100)}%)`)
})

test('a player can lock in early: their layout then stands, and once everyone has, the round is over at once', () => {
  const { run, timers, sent, finished, puzzle } = play(['ann', 'bob'])
  const best = greedy(puzzle)
  const area = (placements: Placement[]): number => placements.reduce((sum, placement) => sum + pieceArea(puzzle.pieces[placement.piece].shape), 0)
  timers.advance(PACK_COUNTDOWN_MS + 2_000)
  // Ann locks in with three pieces (the lock carries her layout); anything she sends after is ignored.
  run.receive('ann', 'done', { n: 1, placements: best.slice(0, 3) })
  run.receive('ann', 'layout', { n: 2, placements: best })
  assert.deepEqual(sent.filter((message) => message.type === 'locked' && message.playerId === 'bob').map((message) => message.data), [{ playerId: 'ann' }])
  assert.equal(finished.length, 0, 'Bob is still packing')
  timers.advance(5_000)
  run.receive('bob', 'layout', { n: 1, placements: best.slice(0, 2) })
  run.receive('bob', 'done', { n: 2, placements: best.slice(0, 2) })
  assert.equal(finished.length, 1, 'over without waiting for the time')
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place]), [['ann', 1], ['bob', 2]])
  assert.match(finished[0].standings[0].detail, new RegExp(`^${area(best.slice(0, 3))} of`))
})

test('at the end everyone is sent everyone\'s finished board and how much it covers', () => {
  const { run, timers, sent, finished, puzzle } = play(['ann', 'bob'])
  const best = greedy(puzzle)
  timers.advance(PACK_COUNTDOWN_MS + 1_000)
  run.receive('ann', 'layout', { n: 1, placements: best.slice(0, 2) })
  // Bob's last layout is not allowed: his board is the one before it.
  run.receive('bob', 'layout', { n: 1, placements: best.slice(0, 1) })
  run.receive('bob', 'layout', { n: 2, placements: [best[0], best[0]] })
  timers.advance(PACK_TIME_MS + PACK_SLACK_MS * 2)
  assert.equal(finished.length, 1)
  const reveals = sent.filter((message) => message.type === 'reveal')
  assert.deepEqual(reveals.map((message) => message.playerId).sort(), ['ann', 'bob'], 'to everyone')
  const covers = (placements: Placement[]): number => (checkLayout(puzzle, placements) as { covered: number }).covered
  assert.deepEqual(reveals[0].data.players, [
    { playerId: 'ann', covered: covers(best.slice(0, 2)), placements: best.slice(0, 2) },
    { playerId: 'bob', covered: covers(best.slice(0, 1)), placements: best.slice(0, 1) },
  ])
})
