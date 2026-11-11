import {
  RING_CENTER,
  RING_MAX_SPEED,
  RING_PLAYER_RADIUS,
  RING_REVEAL_MS,
  RING_SHRINK_MS,
  RING_SIZE,
  RING_START_RADIUS,
  RING_STEP_SECONDS,
  outMoments,
  ringOut,
  simulateTurn,
  type TurnRun,
} from '../../../../packages/shared/src/minigames/ring-out.ts'
import type { ToClient } from '../../../../packages/shared/src/index.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, createBoard, createPlayerStrip } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Message = ToClient<typeof ringOut.protocol>
type TurnNews = Extract<Message, { type: 'turn' }>['data']
type LaunchNews = Extract<Message, { type: 'launch' }>['data']
type Point = { x: number; y: number }

// How far a drag goes for a full-power launch, and how long the arrow is drawn at full power.
const AIM_RANGE = 170
const ARROW_LENGTH = 150
// How long a fall takes to show.
const FALL_MS = 600
// The last seconds of aiming tick.
const TICK_SECONDS = 3
// A knock slower than this (players pressed together) makes no sound.
const MIN_KNOCK_SPEED = 40

const VOID = '#070b14'
const PLATFORM = '#5b6b82'
const PLATFORM_EDGE = '#8ea4bd'

// Ring Out on the page. While aiming, the player drags an arrow out from their own disc; letting go locks it in (and
// dragging again changes it). Once everyone launches, the page runs the turn itself from the server's numbers (the
// same physics, so the same result) and shows it: everyone's arrows, then the slide, then the platform shrinking.
// Sounds: a ping as each turn starts and ticks before it ends, a click when the aim is locked in, a whoosh as
// everyone launches, a thump for each knock (harder, louder), a fall, and the rumble of the platform shrinking.
export default defineClientMinigame(ringOut, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'mg-area')
  const hint = element('p', 'mg-hint', 'Drag from anywhere to aim: the arrow is where you go, and its length how hard. Let go to lock it in.')
  ctx.root.append(element('div', 'mg-game', strip.element, banner, area, hint))
  const board = createBoard(area, RING_SIZE, RING_SIZE)
  board.canvas.classList.add('is-crosshair')

  // Where everyone standing is, between turns.
  let positions = new Map<string, Point>(ctx.players.map((player) => [player.id, { x: RING_CENTER, y: RING_CENTER }]))
  let radius = RING_START_RADIUS
  let turn: TurnNews | undefined
  let aimUntil = 0
  const aimed = new Set<string>()
  let aim: Point | undefined
  let aimNumber = 0
  let dragging = false
  // The turn being shown, run here, and when it arrived.
  let shown: {
    news: LaunchNews
    run: TurnRun
    moments: Array<number | null>
    at: number
    launchHeard: boolean
    knocksHeard: number
    fallsHeard: Set<number>
    shrinkHeard: boolean
  } | undefined
  let lastKnock = 0
  // Who is out, and when they were seen to fall (for the fall to play out).
  const out = new Map<string, number>()
  let lastTick = 0

  const standingIds = (): string[] => [...positions.keys()].filter((id) => !out.has(id))

  const pointer = (event: PointerEvent): Point => {
    const [x, y] = board.toBoard(event.clientX, event.clientY)
    return { x, y }
  }
  const aimFrom = (at: Point): Point | undefined => {
    const me = positions.get(ctx.me.id)
    if (!me) return undefined
    let x = (at.x - me.x) / AIM_RANGE
    let y = (at.y - me.y) / AIM_RANGE
    const length = Math.hypot(x, y)
    if (length > 1) {
      x /= length
      y /= length
    }
    return { x, y }
  }
  const mayAim = (): boolean => turn !== undefined && !shown && performance.now() < aimUntil && standingIds().includes(ctx.me.id)

  board.canvas.addEventListener('pointerdown', (event) => {
    if (!mayAim()) return
    event.preventDefault()
    board.canvas.setPointerCapture(event.pointerId)
    dragging = true
    aim = aimFrom(pointer(event))
  })
  board.canvas.addEventListener('pointermove', (event) => {
    if (dragging) aim = aimFrom(pointer(event))
  })
  const lockIn = (): void => {
    if (!dragging) return
    dragging = false
    if (!mayAim() || !turn || !aim) return
    aimNumber += 1
    ctx.send('aim', { turn: turn.turn, n: aimNumber, x: aim.x, y: aim.y })
    aimed.add(ctx.me.id)
    strip.mark(ctx.me.id, '✓')
    sfx.aimLock()
  }
  board.canvas.addEventListener('pointerup', lockIn)
  board.canvas.addEventListener('pointercancel', lockIn)

  // ---------------------------------------------------------------- drawing

  const drawArrow = (context: CanvasRenderingContext2D, from: Point, vector: Point, color: string, outline = 0): void => {
    const length = Math.hypot(vector.x, vector.y)
    if (length < 0.02) return
    const tip = { x: from.x + vector.x * ARROW_LENGTH, y: from.y + vector.y * ARROW_LENGTH }
    const ux = vector.x / length
    const uy = vector.y / length
    context.strokeStyle = color
    context.fillStyle = color
    context.lineWidth = 6 + outline * 2
    context.lineJoin = 'round'
    context.lineCap = 'round'
    context.beginPath()
    context.moveTo(from.x + ux * RING_PLAYER_RADIUS, from.y + uy * RING_PLAYER_RADIUS)
    context.lineTo(tip.x - ux * 10, tip.y - uy * 10)
    context.stroke()
    context.lineWidth = outline * 2
    context.beginPath()
    context.moveTo(tip.x + ux * 6, tip.y + uy * 6)
    context.lineTo(tip.x - ux * 16 - uy * 12, tip.y - uy * 16 + ux * 12)
    context.lineTo(tip.x - ux * 16 + uy * 12, tip.y - uy * 16 - ux * 12)
    context.closePath()
    context.fill()
    if (outline > 0) context.stroke()
  }

  // A player, shrinking away as they fall (`falling` from 0 to 1).
  const drawPlayer = (context: CanvasRenderingContext2D, id: string, at: Point, falling: number, check: boolean): void => {
    if (falling >= 1) return
    const scale = 1 - falling
    context.globalAlpha = scale
    context.fillStyle = ctx.colorOf(id)
    context.strokeStyle = id === ctx.me.id ? '#ffffff' : '#0b1220'
    context.lineWidth = id === ctx.me.id ? 4 : 2
    context.beginPath()
    context.arc(at.x, at.y, RING_PLAYER_RADIUS * Math.max(0.05, scale), 0, Math.PI * 2)
    context.fill()
    context.stroke()
    if (falling === 0) {
      context.fillStyle = '#ffffff'
      context.fillText(ctx.nameOf(id), at.x, at.y - RING_PLAYER_RADIUS - 8)
      if (check) context.fillText('✓', at.x, at.y + 5)
    }
    context.globalAlpha = 1
  }

  const bannerText = (now: number): string => {
    if (!turn) return 'Get ready…'
    const amOut = out.has(ctx.me.id)
    if (shown && now - shown.at < RING_REVEAL_MS) return `Turn ${turn.turn}: everyone's aim…`
    if (shown) return amOut && out.get(ctx.me.id)! <= now ? 'You are out!' : `Turn ${turn.turn}: launch!`
    if (amOut) return `You are out · turn ${turn.turn}`
    const left = Math.ceil((aimUntil - now) / 1000)
    if (left <= 0) return `Turn ${turn.turn}: launching…`
    if (aimed.has(ctx.me.id)) {
      const waiting = standingIds().filter((id) => !aimed.has(id)).length
      return waiting > 0 ? `Locked in · ${left} s (waiting for ${waiting})` : 'Locked in'
    }
    return `Turn ${turn.turn}: aim! ${left} s`
  }

  const stopAnimating = animate((now) => {
    const context = board.begin()
    context.fillStyle = VOID
    context.fillRect(0, 0, RING_SIZE, RING_SIZE)
    context.font = '600 14px system-ui, sans-serif'
    context.textAlign = 'center'

    // The turn being shown: everyone's arrows, then the slide, then the shrink.
    let drawnRadius = radius
    let drawn = positions
    const falling = new Map<string, number>()
    if (shown) {
      const { news, run } = shown
      const since = now - shown.at
      const moving = since - RING_REVEAL_MS
      const frame = Math.min(run.frames.length - 1, Math.max(-1, Math.floor(moving / (RING_STEP_SECONDS * 1000))))
      const movedFor = run.frames.length * RING_STEP_SECONDS * 1000
      const shrinking = Math.min(1, Math.max(0, (moving - movedFor) / RING_SHRINK_MS))
      drawnRadius = news.radius + (news.nextRadius - news.radius) * shrinking
      drawn = new Map(news.players.map((player, index) => [player.id, frame < 0
        ? { x: player.x, y: player.y }
        : { x: run.frames[frame][index * 2], y: run.frames[frame][index * 2 + 1] }]))
      if (moving >= 0 && !shown.launchHeard) {
        shown.launchHeard = true
        if (news.players.some((player) => player.vx !== 0 || player.vy !== 0)) sfx.launch()
      }
      // Knocks as they happen (the gentle ones of players pressed together make none, and a burst makes one).
      while (shown.knocksHeard < run.knocks.length && run.knocks[shown.knocksHeard].step <= frame + 1) {
        const knock = run.knocks[shown.knocksHeard]
        shown.knocksHeard += 1
        if (knock.speed > MIN_KNOCK_SPEED && now - lastKnock > 50) {
          lastKnock = now
          sfx.bump(knock.speed / RING_MAX_SPEED)
        }
      }
      news.players.forEach((player, index) => {
        // Off the edge during the slide, or left beyond the new edge as the shrinking edge reaches them.
        const moment = shown!.moments[index]
        const fellFrom = moment === null ? undefined : shown!.at + RING_REVEAL_MS + moment * RING_STEP_SECONDS * 1000
        if (fellFrom === undefined || now < fellFrom) return
        if (!shown!.fallsHeard.has(index)) {
          shown!.fallsHeard.add(index)
          out.set(player.id, fellFrom)
          strip.mark(player.id, '✗')
          if (player.id === ctx.me.id) sfx.fall()
          else sfx.otherFall()
        }
        falling.set(player.id, Math.min(1, (now - fellFrom) / FALL_MS))
      })
      if (moving > movedFor && !shown.shrinkHeard && news.nextRadius < news.radius) {
        shown.shrinkHeard = true
        sfx.shrink()
      }
    } else if (turn && !out.has(ctx.me.id)) {
      // The last seconds of aiming tick.
      const left = Math.ceil((aimUntil - now) / 1000)
      if (left > 0 && left <= TICK_SECONDS && left !== lastTick) {
        lastTick = left
        sfx.tick()
      }
    }

    // The platform, and where its edge will be after this turn.
    context.fillStyle = PLATFORM
    context.beginPath()
    context.arc(RING_CENTER, RING_CENTER, drawnRadius, 0, Math.PI * 2)
    context.fill()
    context.strokeStyle = PLATFORM_EDGE
    context.lineWidth = 4
    context.stroke()
    if (turn && !shown && turn.nextRadius < turn.radius) {
      context.setLineDash([10, 10])
      context.strokeStyle = 'rgb(255 157 157 / 60%)'
      context.lineWidth = 2
      context.beginPath()
      context.arc(RING_CENTER, RING_CENTER, turn.nextRadius, 0, Math.PI * 2)
      context.stroke()
      context.setLineDash([])
    }

    for (const [id, at] of drawn) {
      const fall = falling.get(id) ?? (out.has(id) && !shown ? 1 : 0)
      if (id !== ctx.me.id) drawPlayer(context, id, at, fall, !shown && aimed.has(id))
    }
    const me = drawn.get(ctx.me.id)
    if (me) {
      if (!shown && aim && !out.has(ctx.me.id)) drawArrow(context, me, aim, dragging ? '#ffffff' : ctx.colorOf(ctx.me.id))
      drawPlayer(context, ctx.me.id, me, falling.get(ctx.me.id) ?? (out.has(ctx.me.id) && !shown ? 1 : 0), false)
    }

    // Everyone's arrow, on top of everything, for the moment before they go.
    if (shown && now - shown.at < RING_REVEAL_MS) {
      for (const player of shown.news.players) {
        const vector = { x: player.vx / RING_MAX_SPEED, y: player.vy / RING_MAX_SPEED }
        drawArrow(context, player, vector, '#0b1220', 4)
        drawArrow(context, player, vector, ctx.colorOf(player.id))
      }
    }

    const text = bannerText(now)
    if (banner.textContent !== text) banner.textContent = text
  })

  return {
    message(message) {
      switch (message.type) {
        case 'turn': {
          if (turn && message.data.turn <= turn.turn) return
          // A turn that comes while the last is still being shown (it was late) cuts it short.
          shown = undefined
          turn = message.data
          radius = message.data.radius
          aimUntil = performance.now() + message.data.aimMs
          aimed.clear()
          aim = undefined
          dragging = false
          lastTick = 0
          const standing = new Set(message.data.players.map((player) => player.id))
          positions = new Map(message.data.players.map((player) => [player.id, { x: player.x, y: player.y }]))
          for (const player of ctx.players) {
            if (!standing.has(player.id) && !out.has(player.id)) out.set(player.id, 0)
            strip.mark(player.id, standing.has(player.id) ? '' : '✗')
          }
          if (standing.has(ctx.me.id)) sfx.go()
          return
        }
        case 'aimed':
          if (turn?.turn !== message.data.turn) return
          aimed.add(message.data.playerId)
          strip.mark(message.data.playerId, '✓')
          return
        case 'launch': {
          if (!turn || message.data.turn !== turn.turn || shown) return
          const run = simulateTurn(message.data.players.map((player) => ({ ...player })), message.data.radius)
          shown = {
            news: message.data,
            run,
            moments: outMoments(run, message.data.radius, message.data.nextRadius),
            at: performance.now(),
            launchHeard: false,
            knocksHeard: 0,
            fallsHeard: new Set(),
            shrinkHeard: false,
          }
          dragging = false
          // It stays on its last frame until the next turn, which says where everyone is.
          return
        }
      }
    },
    destroy() {
      stopAnimating()
      board.destroy()
    },
  }
})
