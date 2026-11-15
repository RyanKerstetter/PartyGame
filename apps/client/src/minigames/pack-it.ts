import {
  checkLayout,
  makePuzzle,
  onBoard,
  packIt,
  pieceCells,
  placedCells,
  SHAPE_NAMES,
  type Placement,
  type Puzzle,
  type ShapeName,
} from '../../../../packages/shared/src/minigames/pack-it.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, countdownBeeps, countdownNumber, createBoard, createPlayerStrip, mixColor } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Spot = { x: number; y: number; rotation: number }
type Held = {
  piece: number
  rotation: number
  // Where on the piece it is held (in squares from its top left), so it stays under the pointer as it moves.
  grabX: number
  grabY: number
  // Where it was on the board, if it was picked up from there.
  from?: Spot
}

const WIDTH = 1000
const HEIGHT = 600
// The board's part of the page, and the tray's.
const AREA = { x: 20, y: 20, width: 600, height: 560 }
const TRAY = { x: 650, y: 52, width: 330, height: 528 }
// How long the last seconds tick, and how long a mouse wheel waits before it turns a piece again.
const TICK_SECONDS = 5
const WHEEL_MS = 160

// A colour for each shape (there are twenty; neighbours in the list get different colours).
const PALETTE = ['#3fc5f0', '#f5c518', '#a66cff', '#30c46c', '#e5484d', '#3e7ff7', '#f28c28', '#ff6fb5', '#2ec4b6', '#c3e14d']
const colorOf = (shape: ShapeName): string => PALETTE[SHAPE_NAMES.indexOf(shape) % PALETTE.length]
const BACKGROUND = '#121826'
const SQUARE = '#2b3550'
const SQUARE_LINE = '#3b4768'
const PANEL = '#1a2236'

// Pack It on the page. The puzzle is made here from the server's seed, the same as the server's. The player drags the
// pieces about; every change that lands (a piece put down, moved, turned or taken back) sends the whole layout, which
// the page has already checked, so the server only ever sees layouts it will take. A piece held when the time runs out
// goes back where it was.
// Sounds: the countdown and GO, a pick-up, a put-down, a click for each turn, a buzz for a spot it will not fit, ticks
// in the last seconds and the buzzer at the end.
export default defineClientMinigame(packIt, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'mg-area')
  const hint = element('p', 'mg-hint', 'Drag pieces onto the board. R, the mouse wheel or a right click turns a piece. Drag a placed piece to move it, or back to the tray to take it off. Cover as much as you can, and lock in (or press Enter) when you are happy.')
  const lockButton = element('button', '', 'Lock in')
  lockButton.type = 'button'
  lockButton.disabled = true
  const controls = element('div', 'es-controls', lockButton)
  ctx.root.append(element('div', 'mg-game', strip.element, banner, controls, area, hint))
  const board = createBoard(area, WIDTH, HEIGHT)
  board.canvas.classList.add('is-pointer')

  let puzzle: Puzzle | undefined
  let cell = 30
  let originX = 0
  let originY = 0
  let goAt = Number.POSITIVE_INFINITY
  let endAt = Number.POSITIVE_INFINITY
  const placed = new Map<number, Spot>()
  const trayTurns = new Map<number, number>()
  let held: Held | undefined
  let pointer = { x: 0, y: 0 }
  let sent = 0
  let lastWheel = 0
  let lastTick = 0
  let buzzed = false
  const beep = countdownBeeps()
  const covered = new Map<string, number>()
  // Who has locked in (the page's own player too): their layout stands.
  const locked = new Set<string>()
  // Everyone's finished board, once the round is over.
  let finalBoards: Array<{ playerId: string; covered: number; placements: Placement[] }> | undefined

  const playing = (now = performance.now()): boolean => puzzle !== undefined && now >= goAt && now < endAt && !locked.has(ctx.me.id)

  const layout = (): Placement[] => [...placed].map(([piece, spot]) => ({ piece, ...spot }))
  const coveredNow = (): number => {
    if (!puzzle) return 0
    const checked = checkLayout(puzzle, layout())
    return checked.ok ? checked.covered : 0
  }

  const send = (): void => {
    sent += 1
    ctx.send('layout', { n: sent, placements: layout() })
    markMine()
  }

  const markMine = (): void => {
    if (!puzzle) return
    mark(ctx.me.id, coveredNow())
  }

  // A player's share covered by their name, with a tick once they have locked in.
  const mark = (playerId: string, squares: number): void => {
    if (!puzzle) return
    strip.mark(playerId, `${locked.has(playerId) ? '✓ ' : ''}${Math.round((squares / puzzle.area) * 100)}%`)
  }

  // Locks in: the layout as it is (a piece in the hand goes back where it was) is sent as the last, and nothing more can
  // be changed. Once everyone has, the round is over.
  const lockIn = (): void => {
    if (!playing()) return
    if (held?.from) placed.set(held.piece, held.from)
    held = undefined
    sent += 1
    ctx.send('done', { n: sent, placements: layout() })
    locked.add(ctx.me.id)
    lockButton.disabled = true
    lockButton.textContent = 'Locked in'
    markMine()
    sfx.handIn()
  }
  lockButton.addEventListener('click', lockIn)

  // ---------------------------------------------------------------- where things are

  const toCell = (x: number, y: number): [number, number] => [(x - originX) / cell, (y - originY) / cell]

  const size = (piece: number, rotation: number): [number, number] => {
    const cells = pieceCells(puzzle!.pieces[piece].shape, rotation)
    return [Math.max(...cells.map(([x]) => x)) + 1, Math.max(...cells.map(([, y]) => y)) + 1]
  }

  // The placed piece covering a square, if any.
  const pieceAt = (cx: number, cy: number): number | undefined => {
    if (!puzzle) return undefined
    for (const [piece, spot] of placed) {
      if (placedCells(puzzle, { piece, ...spot }).some(([x, y]) => x === cx && y === cy)) return piece
    }
    return undefined
  }

  // Each piece has its own place in the tray, two or three to a row.
  const slot = (piece: number): { x: number; y: number; width: number; height: number } => {
    const count = puzzle?.pieces.length ?? 1
    const columns = count > 14 ? 3 : 2
    const rows = Math.ceil(count / columns)
    const height = TRAY.height / rows
    const width = TRAY.width / columns
    return { x: TRAY.x + (piece % columns) * width, y: TRAY.y + Math.floor(piece / columns) * height, width, height }
  }

  const inTray = (piece: number): boolean => !placed.has(piece) && held?.piece !== piece

  const trayPieceAt = (x: number, y: number): number | undefined => {
    if (!puzzle) return undefined
    for (const piece of puzzle.pieces) {
      const box = slot(piece.id)
      if (inTray(piece.id) && x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height) return piece.id
    }
    return undefined
  }

  // Where the held piece would go if it were let go now: the square its top left is nearest.
  const dropSpot = (): Spot | undefined => {
    if (!held) return undefined
    const [cx, cy] = toCell(pointer.x, pointer.y)
    return { x: Math.round(cx - held.grabX), y: Math.round(cy - held.grabY), rotation: held.rotation }
  }

  const fits = (piece: number, spot: Spot): boolean => {
    if (!puzzle) return false
    const others = layout().filter((placement) => placement.piece !== piece)
    return checkLayout(puzzle, [...others, { piece, ...spot }]).ok
  }

  const overBoard = (x: number, y: number): boolean => x >= AREA.x && x < AREA.x + AREA.width && y >= AREA.y && y < AREA.y + AREA.height

  // ---------------------------------------------------------------- handling

  const pickUp = (): void => {
    if (!puzzle || !playing()) return
    const [cx, cy] = toCell(pointer.x, pointer.y)
    const onPiece = pieceAt(Math.floor(cx), Math.floor(cy))
    if (onPiece !== undefined) {
      const from = placed.get(onPiece)!
      placed.delete(onPiece)
      held = { piece: onPiece, rotation: from.rotation, grabX: cx - from.x, grabY: cy - from.y, from }
      sfx.grab()
      return
    }
    const fromTray = trayPieceAt(pointer.x, pointer.y)
    if (fromTray === undefined) return
    const rotation = trayTurns.get(fromTray) ?? 0
    const [w, h] = size(fromTray, rotation)
    held = { piece: fromTray, rotation, grabX: w / 2, grabY: h / 2 }
    sfx.grab()
  }

  const letGo = (): void => {
    if (!held) return
    const { piece, from } = held
    const spot = dropSpot()
    held = undefined
    if (spot && overBoard(pointer.x, pointer.y) && fits(piece, spot)) {
      placed.set(piece, spot)
      sfx.place()
      send()
      return
    }
    if (overBoard(pointer.x, pointer.y)) {
      // It does not fit there: back where it came from.
      sfx.wrong()
      if (from) placed.set(piece, from)
      return
    }
    // Off the board: back to the tray, as it is turned now.
    trayTurns.set(piece, spot?.rotation ?? 0)
    if (from) send()
  }

  // Turns the held piece; or else the placed piece under the pointer, about its middle, if it fits turned; or else the
  // one in the tray under the pointer.
  const turn = (): void => {
    if (!puzzle || !playing()) return
    if (held) {
      held.rotation = (held.rotation + 1) % 4
      const [w, h] = size(held.piece, held.rotation)
      held.grabX = w / 2
      held.grabY = h / 2
      sfx.slide()
      return
    }
    const [cx, cy] = toCell(pointer.x, pointer.y)
    const onPiece = pieceAt(Math.floor(cx), Math.floor(cy))
    if (onPiece !== undefined) {
      const spot = placed.get(onPiece)!
      const [w, h] = size(onPiece, spot.rotation)
      const rotation = (spot.rotation + 1) % 4
      const [nw, nh] = size(onPiece, rotation)
      const turned = { x: spot.x + Math.round((w - nw) / 2), y: spot.y + Math.round((h - nh) / 2), rotation }
      if (fits(onPiece, turned)) {
        placed.set(onPiece, turned)
        sfx.slide()
        send()
      } else sfx.wrong()
      return
    }
    const inTheTray = trayPieceAt(pointer.x, pointer.y)
    if (inTheTray !== undefined) {
      trayTurns.set(inTheTray, ((trayTurns.get(inTheTray) ?? 0) + 1) % 4)
      sfx.slide()
    }
  }

  const point = (event: PointerEvent | WheelEvent | MouseEvent): void => {
    const [x, y] = board.toBoard(event.clientX, event.clientY)
    pointer = { x, y }
  }
  board.canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    point(event)
    if (event.button === 2) {
      turn()
      return
    }
    if (event.button !== 0) return
    board.canvas.setPointerCapture(event.pointerId)
    pickUp()
  })
  board.canvas.addEventListener('pointermove', point)
  board.canvas.addEventListener('pointerup', (event) => {
    if (event.button !== 0) return
    point(event)
    letGo()
  })
  board.canvas.addEventListener('pointercancel', () => {
    if (held?.from) placed.set(held.piece, held.from)
    held = undefined
  })
  board.canvas.addEventListener('contextmenu', (event) => event.preventDefault())
  board.canvas.addEventListener('wheel', (event) => {
    event.preventDefault()
    point(event)
    if (event.timeStamp - lastWheel < WHEEL_MS) return
    lastWheel = event.timeStamp
    turn()
  }, { passive: false })
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.repeat) return
    if (event.code === 'Enter' || event.code === 'NumpadEnter') {
      event.preventDefault()
      lockIn()
      return
    }
    if (event.code !== 'KeyR') return
    event.preventDefault()
    turn()
  }
  window.addEventListener('keydown', onKeyDown)

  // ---------------------------------------------------------------- drawing

  // A piece's blocks at `x`, `y` with squares `size` across: each block a bevelled tile, one square of the board.
  const drawPiece = (context: CanvasRenderingContext2D, shape: ShapeName, rotation: number, x: number, y: number, size: number, alpha = 1): void => {
    const color = colorOf(shape)
    const block = size
    context.globalAlpha = alpha
    for (const [cx, cy] of pieceCells(shape, rotation)) {
      const left = x + cx * size
      const top = y + cy * size
      context.fillStyle = color
      context.fillRect(left + 1, top + 1, block - 2, block - 2)
      context.fillStyle = mixColor(color, '#ffffff', 0.35)
      context.fillRect(left + 1, top + 1, block - 2, block * 0.16)
      context.fillStyle = mixColor(color, '#000000', 0.3)
      context.fillRect(left + 1, top + block * 0.84 - 1, block - 2, block * 0.16)
      context.strokeStyle = mixColor(color, '#000000', 0.45)
      context.lineWidth = 1.5
      context.strokeRect(left + 1, top + 1, block - 2, block - 2)
    }
    context.globalAlpha = 1
  }

  // The board with `x`, `y` its top left and squares `size` across, and the pieces of a layout on it.
  const drawBoardAt = (context: CanvasRenderingContext2D, x0: number, y0: number, size: number, placements: Iterable<Placement>): void => {
    if (!puzzle) return
    for (let y = 0; y < puzzle.height; y += 1) {
      for (let x = 0; x < puzzle.width; x += 1) {
        if (!onBoard(puzzle, x, y)) continue
        context.fillStyle = SQUARE
        context.fillRect(x0 + x * size, y0 + y * size, size, size)
        context.strokeStyle = SQUARE_LINE
        context.lineWidth = 1
        context.strokeRect(x0 + x * size + 0.5, y0 + y * size + 0.5, size - 1, size - 1)
      }
    }
    for (const placement of placements) {
      const piece = puzzle.pieces[placement.piece]
      if (piece) drawPiece(context, piece.shape, placement.rotation, x0 + placement.x * size, y0 + placement.y * size, size)
    }
  }

  const drawBoard = (context: CanvasRenderingContext2D): void => drawBoardAt(context, originX, originY, cell, layout())

  // At the end: everyone's finished board side by side, most covered first, each with its player's name (in their
  // colour), how many squares it covers and what share of the board that is. The page's own has a frame round it.
  const drawFinalBoards = (context: CanvasRenderingContext2D): void => {
    if (!puzzle || !finalBoards) return
    const boards = [...finalBoards].sort((a, b) => b.covered - a.covered)
    const count = boards.length
    const columns = count <= 2 ? count : count <= 4 ? 2 : count <= 6 ? 3 : 4
    const rows = Math.ceil(count / columns)
    const cellWidth = (WIDTH - 20) / columns
    const cellHeight = (HEIGHT - 20) / rows
    const labelHeight = 46
    const size = Math.floor(Math.min((cellWidth - 24) / puzzle.width, (cellHeight - labelHeight - 16) / puzzle.height))
    boards.forEach((entry, index) => {
      const left = 10 + (index % columns) * cellWidth
      const top = 10 + Math.floor(index / columns) * cellHeight
      const boardX = left + (cellWidth - puzzle!.width * size) / 2
      const boardY = top + labelHeight
      const share = Math.round((entry.covered / puzzle!.area) * 100)
      const place = boards.findIndex((other) => other.covered === entry.covered) + 1
      if (entry.playerId === ctx.me.id) {
        context.strokeStyle = 'rgb(255 255 255 / 70%)'
        context.lineWidth = 2
        context.beginPath()
        context.roundRect(left + 4, top + 2, cellWidth - 8, labelHeight + puzzle!.height * size + 12, 10)
        context.stroke()
      }
      context.textAlign = 'center'
      context.font = '800 18px system-ui, sans-serif'
      context.fillStyle = ctx.colorOf(entry.playerId)
      context.fillText(`${place}. ${ctx.nameOf(entry.playerId)}`, left + cellWidth / 2, top + 22)
      context.font = '600 14px system-ui, sans-serif'
      context.fillStyle = '#c9d4ea'
      context.fillText(`${entry.covered} of ${puzzle!.area} squares · ${share}%`, left + cellWidth / 2, top + 40)
      drawBoardAt(context, boardX, boardY, size, entry.placements)
    })
  }

  const drawTray = (context: CanvasRenderingContext2D): void => {
    if (!puzzle) return
    context.fillStyle = PANEL
    context.fillRect(TRAY.x - 10, TRAY.y - 40, TRAY.width + 20, TRAY.height + 50)
    context.fillStyle = '#c9d4ea'
    context.font = '700 15px system-ui, sans-serif'
    context.textAlign = 'left'
    context.fillText('Pieces', TRAY.x, TRAY.y - 16)
    const hovered = held ? undefined : trayPieceAt(pointer.x, pointer.y)
    for (const piece of puzzle.pieces) {
      if (!inTray(piece.id)) continue
      const box = slot(piece.id)
      const rotation = trayTurns.get(piece.id) ?? 0
      const [w, h] = size(piece.id, rotation)
      const scale = Math.min(cell * 0.55, (box.width - 12) / w, (box.height - 8) / h)
      if (hovered === piece.id) {
        context.fillStyle = 'rgb(255 255 255 / 8%)'
        context.fillRect(box.x + 2, box.y + 2, box.width - 4, box.height - 4)
      }
      drawPiece(context, piece.shape, rotation, box.x + (box.width - w * scale) / 2, box.y + (box.height - h * scale) / 2, scale)
    }
  }

  // The held piece: where it would land on the board (green if it fits there, red if not), and the piece itself under
  // the pointer.
  const drawHeld = (context: CanvasRenderingContext2D): void => {
    if (!held || !puzzle) return
    const spot = dropSpot()
    if (spot && overBoard(pointer.x, pointer.y)) {
      const ok = fits(held.piece, spot)
      context.fillStyle = ok ? 'rgb(80 220 140 / 35%)' : 'rgb(255 90 90 / 35%)'
      for (const [x, y] of placedCells(puzzle, { piece: held.piece, ...spot })) context.fillRect(originX + x * cell, originY + y * cell, cell, cell)
    }
    drawPiece(context, puzzle.pieces[held.piece].shape, held.rotation, pointer.x - held.grabX * cell, pointer.y - held.grabY * cell, cell, 0.85)
  }

  const bannerText = (now: number): string => {
    if (!puzzle) return 'Get ready…'
    if (now < goAt) return `Get ready… ${countdownNumber(goAt - now)}`
    const mine = coveredNow()
    const share = `${mine} of ${puzzle.area} squares covered (${Math.round((mine / puzzle.area) * 100)}%)`
    if (now >= endAt) return `${ctx.players.every((player) => locked.has(player.id)) ? 'Everyone locked in!' : 'Time!'} ${share}`
    if (locked.has(ctx.me.id)) {
      const waiting = ctx.players.filter((player) => !locked.has(player.id)).length
      return `Locked in · ${share}${waiting > 0 ? ` · waiting for ${waiting}` : ''}`
    }
    return `${Math.ceil((endAt - now) / 1000)} s · ${share}`
  }

  const stopAnimating = animate((now) => {
    if (puzzle && now < goAt) beep(goAt - now)
    else if (puzzle && now >= goAt && lastTick === 0) {
      lastTick = -1
      sfx.go()
    }
    if (puzzle && now >= goAt && now < endAt) {
      const left = Math.ceil((endAt - now) / 1000)
      if (left <= TICK_SECONDS && left !== lastTick) {
        lastTick = left
        sfx.tick()
      }
    }
    if (puzzle && now >= endAt && !buzzed) {
      buzzed = true
      // Time is up: a piece in the hand goes back where it was (the server still has it there).
      if (held?.from) placed.set(held.piece, held.from)
      held = undefined
      sfx.buzzer()
    }
    const text = bannerText(now)
    if (banner.textContent !== text) banner.textContent = text
    const canLock = playing(now)
    if (lockButton.disabled === canLock) lockButton.disabled = !canLock

    const context = board.begin()
    context.fillStyle = BACKGROUND
    context.fillRect(0, 0, WIDTH, HEIGHT)
    if (finalBoards) {
      drawFinalBoards(context)
      return
    }
    drawBoard(context)
    drawTray(context)
    drawHeld(context)
    if (puzzle && now < goAt) {
      context.fillStyle = 'rgb(0 0 0 / 45%)'
      context.fillRect(0, 0, WIDTH, HEIGHT)
      context.fillStyle = '#ffffff'
      context.font = '800 80px system-ui, sans-serif'
      context.textAlign = 'center'
      context.fillText(String(countdownNumber(goAt - now)), WIDTH / 2, HEIGHT / 2 + 26)
    }
  })

  return {
    message(message) {
      if (message.type === 'covered') {
        covered.set(message.data.playerId, message.data.covered)
        if (message.data.playerId !== ctx.me.id) mark(message.data.playerId, message.data.covered)
        return
      }
      if (message.type === 'reveal') {
        finalBoards = message.data.players
        held = undefined
        lockButton.hidden = true
        hint.textContent = 'Everyone\'s finished board, most covered first.'
        for (const entry of message.data.players) {
          covered.set(entry.playerId, entry.covered)
          mark(entry.playerId, entry.covered)
        }
        return
      }
      if (message.type === 'locked') {
        locked.add(message.data.playerId)
        if (message.data.playerId === ctx.me.id) markMine()
        else {
          mark(message.data.playerId, covered.get(message.data.playerId) ?? 0)
          sfx.otherDone()
        }
        return
      }
      if (puzzle) return
      puzzle = makePuzzle(message.data.seed)
      cell = Math.floor(Math.min(AREA.width / puzzle.width, AREA.height / puzzle.height))
      originX = AREA.x + Math.floor((AREA.width - puzzle.width * cell) / 2)
      originY = AREA.y + Math.floor((AREA.height - puzzle.height * cell) / 2)
      goAt = performance.now() + message.data.countdownMs
      endAt = goAt + message.data.timeMs
      for (const player of ctx.players) strip.mark(player.id, '0%')
    },
    finished() {
      endAt = Math.min(endAt, performance.now())
    },
    destroy() {
      stopAnimating()
      window.removeEventListener('keydown', onKeyDown)
      board.destroy()
    },
  }
})
