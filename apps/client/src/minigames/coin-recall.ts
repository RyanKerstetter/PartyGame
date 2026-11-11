import {
  coinCells,
  coinRecall,
  RECALL_CELLS,
  RECALL_COINS,
  RECALL_SIZE,
} from '../../../../packages/shared/src/minigames/coin-recall.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, countdownBeeps, countdownNumber, createBoard, createPlayerStrip } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Phase = 'waiting' | 'countdown' | 'show' | 'guess' | 'done' | 'over'

const CELL = 46
const GAP = 4
const MARGIN = 12
const SIZE = MARGIN * 2 + RECALL_SIZE * CELL
const TICK_SECONDS = 5

const BOARD = '#101827'
const TILE = '#24344c'
const TILE_HOVER = '#2f4364'
const GOLD = '#f5c518'
const GOLD_DARK = '#a07800'
const RIGHT = '#79dfb1'
const WRONG = '#ff6b6b'

// Coin Recall on the page. It shows the board for its moment on its own clock, from when the round arrives, then
// takes the player's guesses, telling them at once whether each found a coin. At the end it shows every coin, the
// ones the player missed faintly.
// Sounds: the countdown, a chime as the board opens and a whoosh as it closes, a coin for each one found and a buzz for
// each miss, the hand-in once every guess is made, ticks in the last seconds and a whistle at time.
export default defineClientMinigame(coinRecall, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'mg-area')
  ctx.root.append(element('div', 'mg-game', strip.element, banner, area))
  const board = createBoard(area, SIZE, SIZE)
  board.canvas.classList.add('is-pointer')

  let phase: Phase = 'waiting'
  let coins = new Set<number>()
  let showFrom = 0
  let guessFrom = 0
  let guessUntil = 0
  let hover: number | undefined
  let lastTick = 0
  const guesses: number[] = []
  const beep = countdownBeeps()

  const cellAt = (clientX: number, clientY: number): number | undefined => {
    const [x, y] = board.toBoard(clientX, clientY)
    const column = Math.floor((x - MARGIN) / CELL)
    const row = Math.floor((y - MARGIN) / CELL)
    return column >= 0 && row >= 0 && column < RECALL_SIZE && row < RECALL_SIZE ? row * RECALL_SIZE + column : undefined
  }
  const found = (): number => guesses.filter((cell) => coins.has(cell)).length

  board.canvas.addEventListener('pointermove', (event) => {
    hover = cellAt(event.clientX, event.clientY)
  })
  board.canvas.addEventListener('pointerleave', () => {
    hover = undefined
  })
  board.canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    const cell = cellAt(event.clientX, event.clientY)
    if (phase !== 'guess' || cell === undefined || guesses.includes(cell)) return
    guesses.push(cell)
    ctx.send('guess', { cell })
    strip.mark(ctx.me.id, `${guesses.length}/${RECALL_COINS}`)
    if (coins.has(cell)) sfx.coin()
    else sfx.wrong()
    if (guesses.length >= RECALL_COINS) {
      phase = 'done'
      sfx.handIn()
    }
  })

  const drawCoin = (context: CanvasRenderingContext2D, x: number, y: number, faint: boolean): void => {
    context.globalAlpha = faint ? 0.35 : 1
    context.fillStyle = GOLD
    context.strokeStyle = GOLD_DARK
    context.lineWidth = 3
    context.beginPath()
    context.arc(x, y, CELL * 0.3, 0, Math.PI * 2)
    context.fill()
    context.stroke()
    context.strokeStyle = 'rgb(255 255 255 / 45%)'
    context.lineWidth = 2
    context.beginPath()
    context.arc(x, y, CELL * 0.18, Math.PI * 1.1, Math.PI * 1.7)
    context.stroke()
    context.globalAlpha = 1
  }

  const bannerText = (now: number): string => {
    if (phase === 'waiting') return 'Get ready…'
    if (phase === 'countdown') return `Remember where the coins are… ${countdownNumber(showFrom - now)}`
    if (phase === 'show') return `Remember! ${Math.max(0, Math.ceil((guessFrom - now) / 1000))}`
    const left = RECALL_COINS - guesses.length
    if (phase === 'guess') return `${left} guess${left === 1 ? '' : 'es'} left · ${Math.max(0, Math.ceil((guessUntil - now) / 1000))} s`
    return `${found()} of ${RECALL_COINS} coins found`
  }

  const stopAnimating = animate((now) => {
    if (phase === 'countdown') {
      if (now >= showFrom) {
        phase = 'show'
        sfx.show()
      } else beep(showFrom - now)
    }
    if (phase === 'show' && now >= guessFrom) {
      phase = 'guess'
      sfx.hide()
    }
    if (phase === 'guess') {
      const left = Math.ceil((guessUntil - now) / 1000)
      if (left <= TICK_SECONDS && left > 0 && left !== lastTick) {
        lastTick = left
        sfx.tick()
      }
      if (now >= guessUntil) {
        phase = 'done'
        sfx.whistle()
      }
    }
    const text = bannerText(now)
    if (banner.textContent !== text) banner.textContent = text

    const context = board.begin()
    context.fillStyle = BOARD
    context.fillRect(0, 0, SIZE, SIZE)
    for (let cell = 0; cell < RECALL_CELLS; cell += 1) {
      const x = MARGIN + (cell % RECALL_SIZE) * CELL
      const y = MARGIN + Math.floor(cell / RECALL_SIZE) * CELL
      const middleX = x + CELL / 2
      const middleY = y + CELL / 2
      const guessed = guesses.includes(cell)
      context.fillStyle = phase === 'guess' && cell === hover && !guessed ? TILE_HOVER : TILE
      context.fillRect(x + GAP / 2, y + GAP / 2, CELL - GAP, CELL - GAP)
      if (phase === 'show' && coins.has(cell)) drawCoin(context, middleX, middleY, false)
      else if (guessed && coins.has(cell)) {
        drawCoin(context, middleX, middleY, false)
        context.strokeStyle = RIGHT
        context.lineWidth = 3
        context.strokeRect(x + GAP / 2 + 1.5, y + GAP / 2 + 1.5, CELL - GAP - 3, CELL - GAP - 3)
      } else if (guessed) {
        context.strokeStyle = WRONG
        context.lineWidth = 4
        context.beginPath()
        context.moveTo(middleX - 10, middleY - 10)
        context.lineTo(middleX + 10, middleY + 10)
        context.moveTo(middleX + 10, middleY - 10)
        context.lineTo(middleX - 10, middleY + 10)
        context.stroke()
      } else if (phase === 'over' && coins.has(cell)) drawCoin(context, middleX, middleY, true)
    }
  })

  return {
    message(message) {
      switch (message.type) {
        case 'round': {
          if (phase !== 'waiting') return
          coins = new Set(coinCells(message.data.seed))
          showFrom = performance.now() + message.data.countdownMs
          guessFrom = showFrom + message.data.showMs
          guessUntil = guessFrom + message.data.guessMs
          phase = 'countdown'
          for (const player of ctx.players) strip.mark(player.id, `0/${RECALL_COINS}`)
          return
        }
        case 'guessed':
          if (message.data.playerId !== ctx.me.id) strip.mark(message.data.playerId, `${message.data.guesses}/${RECALL_COINS}`)
          return
      }
    },
    finished() {
      phase = 'over'
    },
    destroy() {
      stopAnimating()
      board.destroy()
    },
  }
})
