import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'
import { seededRandom } from '../random.js'

// Pack It: everyone gets the same awkwardly shaped board and the same pile of pieces of four, five and six blocks
// (tetrominoes, pentominoes and hexominoes), and has PACK_TIME_MS to cover as much of the board as they can. The pile
// is dealt from a shuffled bag of every shape, so no shape comes twice until every one has come once. Pieces can be
// turned, and picked up and moved again as often as you like; they may not overlap, or hang off the board. There are more pieces than fit,
// and the board's size and its cut-out corners are random, so there is no set answer: the most covered wins, and of
// those level, whoever got there first.
//
// The board and the pieces are made on both sides from a seed (`makePuzzle`). Each page sends its whole layout every
// time it changes; the server checks it (`checkLayout`), keeps the newest that is allowed, and scores it. It tells
// everyone how much each player has covered as it goes. A player can lock in early: their layout then stands, and once
// everyone has locked in the round is over, without waiting for the time to run out. At the end everyone is shown
// everyone's finished board.

export const PACK_COUNTDOWN_MS = 3_000
export const PACK_TIME_MS = 90_000
// Allowance for a layout sent at the last moment.
export const PACK_SLACK_MS = 400
// The board's size, in squares, is picked from these.
const MIN_WIDTH = 9
const MAX_WIDTH = 13
const MIN_HEIGHT = 7
const MAX_HEIGHT = 10
// How many more pieces than would cover the board there are.
const EXTRA_PIECES = 3
export const PACK_MAX_PIECES = 32

export type Cell = [number, number]
type Shape = readonly (readonly [number, number])[]

// Five tetrominoes (one of each, not mirrored), the twelve pentominoes, and eight of the hexominoes, as squares (x
// across, y down). Each block is one square of the board.
const TETROMINOES = {
  I4: [[0, 0], [1, 0], [2, 0], [3, 0]],
  O4: [[0, 0], [1, 0], [0, 1], [1, 1]],
  T4: [[0, 0], [1, 0], [2, 0], [1, 1]],
  S4: [[1, 0], [2, 0], [0, 1], [1, 1]],
  L4: [[0, 0], [0, 1], [0, 2], [1, 2]],
} as const satisfies Record<string, Shape>
const PENTOMINOES = {
  F: [[1, 0], [2, 0], [0, 1], [1, 1], [1, 2]],
  I: [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]],
  L: [[0, 0], [0, 1], [0, 2], [0, 3], [1, 3]],
  N: [[1, 0], [1, 1], [0, 2], [1, 2], [0, 3]],
  P: [[0, 0], [1, 0], [0, 1], [1, 1], [0, 2]],
  T: [[0, 0], [1, 0], [2, 0], [1, 1], [1, 2]],
  U: [[0, 0], [2, 0], [0, 1], [1, 1], [2, 1]],
  V: [[0, 0], [0, 1], [0, 2], [1, 2], [2, 2]],
  W: [[0, 0], [0, 1], [1, 1], [1, 2], [2, 2]],
  X: [[1, 0], [0, 1], [1, 1], [2, 1], [1, 2]],
  Y: [[1, 0], [0, 1], [1, 1], [1, 2], [1, 3]],
  Z: [[0, 0], [1, 0], [1, 1], [1, 2], [2, 2]],
} as const satisfies Record<string, Shape>
const HEXOMINOES = {
  H1: [[0, 0], [1, 0], [2, 0], [3, 0], [0, 1], [1, 1]],
  H2: [[0, 0], [1, 0], [2, 0], [1, 1], [2, 1], [3, 1]],
  H3: [[0, 0], [1, 0], [2, 0], [3, 0], [1, 1], [2, 1]],
  H4: [[0, 0], [1, 0], [1, 1], [2, 1], [2, 2], [3, 2]],
  H5: [[0, 0], [3, 0], [0, 1], [1, 1], [2, 1], [3, 1]],
  H6: [[1, 0], [0, 1], [1, 1], [2, 1], [1, 2], [1, 3]],
  H7: [[0, 0], [1, 0], [2, 0], [0, 1], [0, 2], [1, 2]],
  H8: [[0, 0], [1, 0], [1, 1], [2, 1], [1, 2], [2, 2]],
} as const satisfies Record<string, Shape>

export type ShapeName = keyof typeof TETROMINOES | keyof typeof PENTOMINOES | keyof typeof HEXOMINOES
export const SHAPES: Readonly<Record<ShapeName, Shape>> = { ...TETROMINOES, ...PENTOMINOES, ...HEXOMINOES }
export const SHAPE_NAMES = Object.keys(SHAPES) as ShapeName[]

export type Piece = { id: number; shape: ShapeName }
export type Puzzle = {
  width: number
  height: number
  // Whether each square (row by row) is part of the board.
  board: boolean[]
  // How many squares the board has.
  area: number
  pieces: Piece[]
}
export type Placement = { piece: number; x: number; y: number; rotation: number }

const PlacementSchema = z.object({
  piece: z.number().int().min(0).max(PACK_MAX_PIECES - 1),
  x: z.number().int().min(-50).max(50),
  y: z.number().int().min(-50).max(50),
  rotation: z.number().int().min(0).max(3),
})

export const packIt = defineMinigame({
  id: 'pack-it',
  name: 'Pack It',
  summary: 'Fit blocky pieces (four, five and six squares each, all different) onto an awkward board to cover as much of it as you can. Turn them, move them, try again. Most covered wins.',
  controls: 'Drag a piece onto the board. R, the mouse wheel or a right click turns it (the one you hold, or the one under the pointer). Drag a placed piece to move it, or off the board to take it back. Lock in (or Enter) when you are happy with it.',
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,
  protocol: {
    toServer: {
      // Every piece on the board, as it is now. `n` says which is newest; each must arrive, so the last one does.
      layout: message(z.object({ n: z.number().int().positive(), placements: z.array(PlacementSchema).max(PACK_MAX_PIECES) }), delivery.acked),
      // Locked in: this is the layout, as the newest, and nothing after it counts. It carries the layout itself, so it
      // does not matter whether it arrives before or after the last `layout`.
      done: message(z.object({ n: z.number().int().positive(), placements: z.array(PlacementSchema).max(PACK_MAX_PIECES) }), delivery.acked),
    },
    toClient: {
      // The puzzle's seed, and how long the countdown and the packing are, from when it arrives.
      round: message(z.object({
        seed: z.number().int().nonnegative(),
        countdownMs: z.number().int().nonnegative(),
        timeMs: z.number().int().positive(),
      }), delivery.reliable),
      // How much of the board a player has covered now.
      covered: message(z.object({ playerId: z.string(), covered: z.number().int().nonnegative() }), delivery.reliable),
      // A player has locked in.
      locked: message(z.object({ playerId: z.string() }), delivery.reliable),
      // The round is over: everyone's board as it ended, and how much of it they covered, to show side by side.
      reveal: message(z.object({
        players: z.array(z.object({
          playerId: z.string(),
          covered: z.number().int().nonnegative(),
          placements: z.array(PlacementSchema).max(PACK_MAX_PIECES),
        })),
      }), delivery.acked),
    },
  },
})

// ---------------------------------------------------------------------------- pieces

// A piece's squares turned `rotation` quarter turns clockwise, with its top left at 0, 0.
export function pieceCells(shape: ShapeName, rotation: number): Cell[] {
  let cells: Cell[] = SHAPES[shape].map(([x, y]) => [x, y])
  for (let turn = 0; turn < (((rotation % 4) + 4) % 4); turn += 1) cells = cells.map(([x, y]) => [-y, x])
  const minX = Math.min(...cells.map(([x]) => x))
  const minY = Math.min(...cells.map(([, y]) => y))
  // (+ 0 turns a -0 into a 0.)
  return cells.map(([x, y]) => [x - minX + 0, y - minY + 0])
}

// How many squares a piece covers.
export function pieceArea(shape: ShapeName): number {
  return SHAPES[shape].length
}

// The squares a placed piece covers on the board.
export function placedCells(puzzle: Puzzle, placement: Placement): Cell[] {
  const piece = puzzle.pieces[placement.piece]
  if (!piece) return []
  return pieceCells(piece.shape, placement.rotation).map(([x, y]) => [x + placement.x, y + placement.y])
}

// ---------------------------------------------------------------------------- the puzzle

// A board and its pieces, from a seed: a rectangle of a random size with a few rectangles cut out of its edges and
// corners (and now and then a hole in it), so its size and shape are awkward, and a random pile of pentominoes and
// hexominoes, a few more than would cover it.
export function makePuzzle(seed: number): Puzzle {
  const random = seededRandom(seed)
  const between = (low: number, high: number): number => low + Math.floor(random() * (high - low + 1))
  const width = between(MIN_WIDTH, MAX_WIDTH)
  const height = between(MIN_HEIGHT, MAX_HEIGHT)
  const board = new Array<boolean>(width * height).fill(true)
  const cut = (x: number, y: number, w: number, h: number): void => {
    for (let row = Math.max(0, y); row < Math.min(height, y + h); row += 1) {
      for (let column = Math.max(0, x); column < Math.min(width, x + w); column += 1) board[row * width + column] = false
    }
  }
  // Notches out of the edges: each on a side picked at random, somewhere along it.
  const notches = between(2, 4)
  for (let notch = 0; notch < notches; notch += 1) {
    const w = between(1, 3)
    const h = between(1, 3)
    const side = between(0, 3)
    if (side === 0) cut(between(0, width - w), 0, w, h)
    else if (side === 1) cut(between(0, width - w), height - h, w, h)
    else if (side === 2) cut(0, between(0, height - h), w, h)
    else cut(width - w, between(0, height - h), w, h)
  }
  // Now and then a hole somewhere inside.
  if (random() < 0.5) cut(between(2, width - 4), between(2, height - 4), 1, between(1, 2))
  const area = board.filter(Boolean).length
  // Pieces until they would cover the board, and EXTRA_PIECES more, dealt from a bag of every shape, shuffled: none
  // comes twice until all have come once (and then the bag is filled and shuffled again).
  const pieces: Piece[] = []
  const bag: ShapeName[] = []
  let total = 0
  let extra = 0
  while (extra < EXTRA_PIECES && pieces.length < PACK_MAX_PIECES) {
    if (bag.length === 0) {
      bag.push(...SHAPE_NAMES)
      for (let index = bag.length - 1; index > 0; index -= 1) {
        const other = between(0, index)
        ;[bag[index], bag[other]] = [bag[other], bag[index]]
      }
    }
    const shape = bag.pop()!
    if (total >= area) extra += 1
    pieces.push({ id: pieces.length, shape })
    total += pieceArea(shape)
  }
  return { width, height, board, area, pieces }
}

// Whether a square is part of the board.
export function onBoard(puzzle: Puzzle, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < puzzle.width && y < puzzle.height && puzzle.board[y * puzzle.width + x]
}

// Whether a layout is allowed (every piece one of the puzzle's, at most once; on the board, all of it; none on top of
// another), and if it is, how many squares it covers.
export function checkLayout(puzzle: Puzzle, placements: readonly Placement[]): { ok: true; covered: number } | { ok: false; why: string } {
  const used = new Set<number>()
  const taken = new Set<number>()
  for (const placement of placements) {
    if (!puzzle.pieces[placement.piece]) return { ok: false, why: `there is no piece ${placement.piece}` }
    if (used.has(placement.piece)) return { ok: false, why: `piece ${placement.piece} is placed twice` }
    used.add(placement.piece)
    for (const [x, y] of placedCells(puzzle, placement)) {
      if (!onBoard(puzzle, x, y)) return { ok: false, why: `piece ${placement.piece} is off the board` }
      const key = y * puzzle.width + x
      if (taken.has(key)) return { ok: false, why: `piece ${placement.piece} is on another` }
      taken.add(key)
    }
  }
  return { ok: true, covered: taken.size }
}

// Most covered first; of those level, whoever got to it first. `reachedAt` is when (ms into the run) they got to the
// amount they ended on.
export function rankPack(players: ReadonlyArray<{ playerId: string; covered: number; reachedAt: number }>, area: number): Standing[] {
  return rankStandings(players.map(({ playerId, covered, reachedAt }) => ({
    playerId,
    // The time only tells apart those who covered the same: it is far less than a square.
    score: covered === 0 ? 0 : covered - reachedAt / 1e8,
    detail: covered === 0 ? 'Nothing placed' : `${covered} of ${area} squares (${Math.round((covered / area) * 100)}%)`,
  })), 'higher')
}
