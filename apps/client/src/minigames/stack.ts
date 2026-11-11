import {
  dropBlock,
  slideLeft,
  STACK_BASE,
  STACK_LAYER,
  STACK_WIDTH,
  stack,
  type Block,
} from '../../../../packages/shared/src/minigames/stack.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, countdownBeeps, countdownNumber, createBoard, createHeldKeys, createPlayerStrip, mixColor } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Phase = 'waiting' | 'countdown' | 'go' | 'out' | 'over'
// A piece cut off (or a whole block that missed), falling away: where it was, and when it was cut.
type Falling = { block: Block; layer: number; at: number; drift: number }

const HEIGHT = 600
// The board's ground, and how high above it the sliding block is kept once the tower is tall.
const GROUND = HEIGHT - 40
const KEEP_BELOW = 220
// Everyone else's tower, small, to the right of the page's own.
const MINI_WIDTH = 64
const MINI_GAP = 28
const MINI_SCALE = (MINI_WIDTH - 10) / STACK_WIDTH
const GRAVITY = 1800
const TICK_SECONDS = 5

const BACKGROUND = '#0b1220'
const GROUND_COLOR = '#24344c'

// Tower Stack on the page. It times its own player, from GO to each drop (the event's time stamp), and drops each
// block at once with the same rules the server uses, so the tower grows the moment the player clicks. The server's
// word on each block comes back and stands. Everyone else's tower is drawn small beside it.
// Sounds: the countdown and GO, a knock for each block, a chop when some is cut off, a chime (a step higher each time)
// for a perfect drop, a crash for a miss, ticks in the last seconds and a whistle at the end.
export default defineClientMinigame(stack, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'mg-area')
  ctx.root.append(element('div', 'mg-game', strip.element, banner, area))
  const others = ctx.players.filter((player) => player.id !== ctx.me.id)
  const width = STACK_WIDTH + (others.length > 0 ? MINI_GAP + others.length * MINI_WIDTH : 0)
  const board = createBoard(area, width, HEIGHT)
  board.canvas.classList.add('is-pointer')

  let phase: Phase = 'waiting'
  let goTime = 0
  let maxMs = 0
  // The page's own tower, as dropped here, and when the block sliding now started.
  let blocks: Block[] = [STACK_BASE]
  let slidingSince = 0
  let streak = 0
  const falling: Falling[] = []
  let camera = 0
  let lastFrame: number | undefined
  let lastTick = 0
  // Everyone's towers as the server has them, by layer (the page's own too, to check its drops against).
  const towers = new Map<string, Block[]>(ctx.players.map((player) => [player.id, [STACK_BASE]]))
  const out = new Set<string>()
  const beep = countdownBeeps()

  const colorOf = (playerId: string, layer: number): string =>
    mixColor(ctx.colorOf(playerId), layer % 2 === 0 ? '#000000' : '#ffffff', 0.12 + (layer % 3) * 0.06)

  const height = (): number => blocks.length - 1

  const drop = (at: number): void => {
    if (phase !== 'go') return
    const layer = blocks.length
    const below = blocks[blocks.length - 1]
    const ms = Math.max(0, at - slidingSince)
    ctx.send('drop', { layer, ms })
    const result = dropBlock(below, slideLeft(layer, below.width, ms))
    slidingSince = at
    if (result.cut) falling.push({ block: result.cut, layer, at: performance.now(), drift: result.cut.left < below.left ? -60 : 60 })
    if (!result.block) {
      phase = 'out'
      sfx.stackTopple()
      return
    }
    blocks.push(result.block)
    if (result.perfect) {
      streak += 1
      sfx.stackPerfect(streak)
    } else {
      streak = 0
      sfx.stackCut()
    }
    strip.mark(ctx.me.id, String(height()))
  }

  board.canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    drop(event.timeStamp)
  })
  const keys = createHeldKeys(['Space', 'Enter'], (_code, event) => drop(event.timeStamp))

  // A block of a tower with its top at `y`, drawn at `scale` (1 for the page's own tower) from `x0`.
  const drawBlock = (context: CanvasRenderingContext2D, block: Block, y: number, color: string, x0 = 0, scale = 1): void => {
    context.fillStyle = color
    context.fillRect(x0 + block.left * scale, y, block.width * scale, STACK_LAYER * scale)
  }

  const bannerText = (now: number): string => {
    if (phase === 'waiting') return 'Get ready…'
    if (phase === 'countdown') return `Get ready… ${countdownNumber(goTime - now)}`
    const blocksText = `${height()} block${height() === 1 ? '' : 's'}`
    if (phase === 'out') return `Missed! ${blocksText}`
    if (phase === 'over') return `Time! ${blocksText}`
    return `${blocksText} · ${Math.max(0, Math.ceil((goTime + maxMs - now) / 1000))} s left`
  }

  const stopAnimating = animate((now) => {
    const frameMs = lastFrame === undefined ? 0 : Math.min(250, now - lastFrame)
    lastFrame = now
    if (phase === 'countdown') {
      if (now >= goTime) {
        phase = 'go'
        slidingSince = goTime
        sfx.go()
      } else beep(goTime - now)
    }
    if (phase === 'go') {
      const left = goTime + maxMs - now
      const seconds = Math.ceil(left / 1000)
      if (left <= 0) {
        phase = 'over'
        sfx.whistle()
      } else if (seconds <= TICK_SECONDS && seconds !== lastTick) {
        lastTick = seconds
        sfx.tick()
      }
    }
    const text = bannerText(now)
    if (banner.textContent !== text) banner.textContent = text

    const context = board.begin()
    context.fillStyle = BACKGROUND
    context.fillRect(0, 0, width, HEIGHT)

    // The page's own tower, with the camera following its top, kept to its own part of the board.
    context.save()
    context.beginPath()
    context.rect(0, 0, STACK_WIDTH, HEIGHT)
    context.clip()
    const sliding = phase === 'go' || phase === 'countdown' || phase === 'waiting'
    const top = blocks.length + (sliding ? 1 : 0)
    const target = Math.max(0, top * STACK_LAYER - (GROUND - KEEP_BELOW))
    camera += (target - camera) * Math.min(1, frameMs / 120)
    const yOf = (layer: number): number => GROUND - (layer + 1) * STACK_LAYER + camera
    context.fillStyle = GROUND_COLOR
    context.fillRect(0, GROUND + camera, STACK_WIDTH, HEIGHT)
    blocks.forEach((block, layer) => {
      const y = yOf(layer)
      if (y < HEIGHT && y > -STACK_LAYER) drawBlock(context, block, y, layer === 0 ? '#3a4d68' : colorOf(ctx.me.id, layer))
    })
    if (sliding) {
      const layer = blocks.length
      const below = blocks[blocks.length - 1]
      const ms = phase === 'go' ? now - slidingSince : 0
      drawBlock(context, { left: slideLeft(layer, below.width, ms), width: below.width }, yOf(layer), colorOf(ctx.me.id, layer))
    }
    for (let index = falling.length - 1; index >= 0; index -= 1) {
      const piece = falling[index]
      const seconds = (now - piece.at) / 1000
      const y = yOf(piece.layer) + (GRAVITY * seconds * seconds) / 2
      if (y > HEIGHT + 50) {
        falling.splice(index, 1)
        continue
      }
      context.globalAlpha = Math.max(0.2, 1 - seconds)
      drawBlock(context, { left: piece.block.left + piece.drift * seconds, width: piece.block.width }, y, colorOf(ctx.me.id, piece.layer))
      context.globalAlpha = 1
    }
    context.restore()

    // Everyone else's, small, each from the ground up (or its top part, once it is too tall to fit).
    context.font = '600 11px system-ui, sans-serif'
    context.textAlign = 'center'
    others.forEach((player, index) => {
      const x0 = STACK_WIDTH + MINI_GAP + index * MINI_WIDTH + 5
      const tower = towers.get(player.id) ?? [STACK_BASE]
      const layerHeight = STACK_LAYER * MINI_SCALE
      const shift = Math.max(0, tower.length * layerHeight - (GROUND - 60))
      context.fillStyle = GROUND_COLOR
      context.fillRect(x0 - 3, GROUND, MINI_WIDTH - 4, 3)
      tower.forEach((block, layer) => {
        const y = GROUND - (layer + 1) * layerHeight + shift
        if (y < GROUND) drawBlock(context, block, y, layer === 0 ? '#3a4d68' : colorOf(player.id, layer), x0, MINI_SCALE)
      })
      context.fillStyle = out.has(player.id) ? '#8ea4bd' : '#e8f4ff'
      context.fillText(String(tower.length - 1), x0 + (MINI_WIDTH - 10) / 2, GROUND + 18)
      context.fillText(player.name.slice(0, 9), x0 + (MINI_WIDTH - 10) / 2, GROUND + 32)
    })
  })

  return {
    message(message) {
      switch (message.type) {
        case 'round':
          if (phase !== 'waiting') return
          goTime = performance.now() + message.data.countdownMs
          maxMs = message.data.maxMs
          phase = 'countdown'
          for (const player of ctx.players) strip.mark(player.id, '0')
          return
        case 'placed': {
          const { playerId, layer, left, width: blockWidth } = message.data
          const tower = towers.get(playerId)
          if (!tower) return
          if (blockWidth === 0) out.add(playerId)
          else tower[layer] = { left, width: blockWidth }
          if (playerId !== ctx.me.id) {
            strip.mark(playerId, String(tower.length - 1))
            return
          }
          // The server's word stands: if it has the page's own block somewhere else (it took the drop as later than
          // the page did, say), the tower is put right from there.
          const mine = blocks[layer]
          const same = blockWidth === 0 ? mine === undefined : mine !== undefined && Math.abs(mine.left - left) < 0.01 && Math.abs(mine.width - blockWidth) < 0.01
          if (same) return
          blocks = blocks.slice(0, layer)
          if (blockWidth > 0) {
            blocks.push({ left, width: blockWidth })
            // The page had it missing, but it did not: the tower goes on.
            if (phase === 'out') {
              phase = 'go'
              slidingSince = performance.now()
            }
          } else if (phase === 'go') phase = 'out'
          strip.mark(ctx.me.id, String(height()))
          return
        }
      }
    },
    finished() {
      if (phase === 'go' || phase === 'countdown' || phase === 'waiting') phase = 'over'
    },
    destroy() {
      stopAnimating()
      keys.destroy()
      board.destroy()
    },
  }
})
