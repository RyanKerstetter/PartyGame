import {
  beamEnd,
  clampSpot,
  crossfire,
  CROSSFIRE_CENTER,
  CROSSFIRE_FIRE_MS,
  CROSSFIRE_MIN_AIM,
  CROSSFIRE_MIN_RADIUS,
  CROSSFIRE_MOVE_MS,
  CROSSFIRE_PLAYER_RADIUS,
  CROSSFIRE_RADIUS,
  CROSSFIRE_REVEAL_MS,
  CROSSFIRE_SIZE,
  type Point,
} from '../../../../packages/shared/src/minigames/crossfire.ts'
import type { ToClient } from '../../../../packages/shared/src/index.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, createBoard, createPlayerStrip, mixColor } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Message = ToClient<typeof crossfire.protocol>
type TurnNews = Extract<Message, { type: 'turn' }>['data']
type FireNews = Extract<Message, { type: 'fire' }>['data']

// The last seconds of planning tick.
const TICK_SECONDS = 3
// A beam is drawn growing out to the edge over this much of the firing, and then fades over the rest of it.
const BEAM_GROW = 0.22
// Someone hit goes the moment the beam has crossed, over this long.
const HIT_AT = 0.2
const DEATH_MS = 550
// When a turn starts the arena closes in over this long (and takes anyone near its edge with it).
const SHRINK_MS = 700
// A player who has placed a spot but not aimed has it aimed for them (at random) this long before the time is up.
const AUTO_AIM_LEAD_MS = 500
// A press this close to a spot that is placed but not aimed aims from it, and does not place a new one.
const GRAB = CROSSFIRE_PLAYER_RADIUS * 2.5

const VOID = '#070b14'
const FLOOR = '#16202f'
const FLOOR_LINES = 'rgb(142 164 189 / 14%)'
const EDGE = '#8ea4bd'
// The edge goes to this as the arena closes in.
const EDGE_DANGER = '#ff6b6b'

const ease = (t: number): number => t * t * (3 - 2 * t)

// Crossfire on the page. While planning, the player presses where they want to stand (only so far from where they
// are: the dashed circle, and anywhere on the first turn) and drags to aim their beam; letting go locks it in (and
// doing it again changes it). The spot is clamped exactly as the server will, so the page shows where they will be.
// A press that is let go of without an aim places the spot but sends nothing: a player has to fire, so a plan is only
// sent with an aim (and, if the time is nearly up with a spot and no aim, one is picked for it). Once everyone is in,
// the server says what everyone did, and the page shows it: everyone's plan, then everyone moving, then the beams,
// and whoever they touch falling away. Each turn starts with the arena closing in, and the edge going red as it does.
// Sounds: a blip as a spot is placed, a click when the plan is locked in, a ping as each turn starts (a rumble when the
// arena closes in) and ticks before it ends, a whoosh as everyone moves, a zap for each beam, a burst for someone hit
// and a fall for the page's player.
export default defineClientMinigame(crossfire, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'mg-area')
  const hint = element('p', 'mg-hint', 'Press where you want to stand (inside the dashed circle), then drag to aim your beam. Let go to lock it in: everyone moves, then fires, at once. You have to fire, and the arena and the dashed circle shrink every turn.')
  ctx.root.append(element('div', 'mg-game', strip.element, banner, area, hint))
  const board = createBoard(area, CROSSFIRE_SIZE, CROSSFIRE_SIZE)
  board.canvas.classList.add('is-crosshair')

  // Where everyone standing is (null: not on the arena yet), between turns.
  let positions = new Map<string, Point | null>(ctx.players.map((player) => [player.id, null]))
  let turn: TurnNews | undefined
  let planUntil = 0
  const planned = new Set<string>()
  // What the page's player is planning: where to stand and which way to fire (null: not aimed yet, so not sent).
  let plan: { spot: Point; angle: number | null } | undefined
  // The plan that was last sent (it always has an aim), which stands until another is sent.
  let sent: { spot: Point; angle: number } | undefined
  let planNumber = 0
  let dragging = false
  // How big the arena is, and (just after a turn starts) where it was and where everyone was, as it closes in.
  let radius = CROSSFIRE_RADIUS
  let closing: { at: number; radiusFrom: number; from: Map<string, Point> } | undefined
  // Where everyone ended the turn last shown.
  let lastEnds = new Map<string, Point>()
  // The turn being shown, and when it arrived.
  let shown: {
    news: FireNews
    at: number
    moveHeard: boolean
    fireHeard: boolean
    hitHeard: boolean
    fallsHeard: Set<string>
  } | undefined
  // Who is out, so no longer drawn between turns (and when they were seen to go).
  const out = new Map<string, number>()
  let lastTick = 0

  const standingIds = (): string[] => [...positions.keys()].filter((id) => !out.has(id))
  const myPosition = (): Point | null => positions.get(ctx.me.id) ?? null
  const mayPlan = (): boolean =>
    turn !== undefined && !shown && performance.now() < planUntil && standingIds().includes(ctx.me.id)

  const pointer = (event: PointerEvent): Point => {
    const [x, y] = board.toBoard(event.clientX, event.clientY)
    return { x, y }
  }
  // The direction to fire from a spot towards a point, if the point is far enough from it to mean one.
  const angleFrom = (spot: Point, towards: Point): number | null =>
    Math.hypot(towards.x - spot.x, towards.y - spot.y) < CROSSFIRE_MIN_AIM ? null : Math.atan2(towards.y - spot.y, towards.x - spot.x)

  // Send the plan: a spot and an aim.
  const send = (spot: Point, angle: number): void => {
    if (!turn) return
    planNumber += 1
    ctx.send('plan', { turn: turn.turn, n: planNumber, x: spot.x, y: spot.y, angle })
    sent = { spot, angle }
    planned.add(ctx.me.id)
    strip.mark(ctx.me.id, '✓')
  }

  board.canvas.addEventListener('pointerdown', (event) => {
    if (!mayPlan() || !turn) return
    event.preventDefault()
    board.canvas.setPointerCapture(event.pointerId)
    dragging = true
    const at = pointer(event)
    // A spot that is placed but not aimed yet: a press on it aims from it.
    if (plan && plan.angle === null && Math.hypot(at.x - plan.spot.x, at.y - plan.spot.y) <= GRAB) return
    plan = { spot: clampSpot(myPosition(), at, turn.reach, radius), angle: null }
    sfx.place()
  })
  board.canvas.addEventListener('pointermove', (event) => {
    if (dragging && plan) plan.angle = angleFrom(plan.spot, pointer(event))
  })
  const lockIn = (event: PointerEvent): void => {
    if (!dragging) return
    dragging = false
    if (!mayPlan() || !turn || !plan) return
    if (event.type === 'pointerup') plan.angle = angleFrom(plan.spot, pointer(event))
    if (plan.angle === null) {
      // No aim: nothing is sent, and a plan that was sent before stands.
      if (sent) plan = { spot: sent.spot, angle: sent.angle }
      return
    }
    send(plan.spot, plan.angle)
    sfx.aimLock()
  }
  board.canvas.addEventListener('pointerup', lockIn)
  board.canvas.addEventListener('pointercancel', lockIn)

  // ---------------------------------------------------------------- drawing

  // The arena at this radius: its floor, rings and crosshairs (so a long beam can be read against something), and its
  // edge, which goes from grey to red the smaller it gets. Where it was, the void is.
  const drawArena = (context: CanvasRenderingContext2D, size: number): void => {
    context.fillStyle = VOID
    context.fillRect(0, 0, CROSSFIRE_SIZE, CROSSFIRE_SIZE)
    context.fillStyle = FLOOR
    context.beginPath()
    context.arc(CROSSFIRE_CENTER, CROSSFIRE_CENTER, size, 0, Math.PI * 2)
    context.fill()
    context.strokeStyle = FLOOR_LINES
    context.lineWidth = 1
    for (let ring = 80; ring < size; ring += 80) {
      context.beginPath()
      context.arc(CROSSFIRE_CENTER, CROSSFIRE_CENTER, ring, 0, Math.PI * 2)
      context.stroke()
    }
    context.beginPath()
    context.moveTo(CROSSFIRE_CENTER - size, CROSSFIRE_CENTER)
    context.lineTo(CROSSFIRE_CENTER + size, CROSSFIRE_CENTER)
    context.moveTo(CROSSFIRE_CENTER, CROSSFIRE_CENTER - size)
    context.lineTo(CROSSFIRE_CENTER, CROSSFIRE_CENTER + size)
    context.stroke()
    const danger = 1 - (size - CROSSFIRE_MIN_RADIUS) / (CROSSFIRE_RADIUS - CROSSFIRE_MIN_RADIUS)
    context.strokeStyle = mixColor(EDGE, EDGE_DANGER, Math.min(1, Math.max(0, danger)))
    context.lineWidth = 4
    context.beginPath()
    context.arc(CROSSFIRE_CENTER, CROSSFIRE_CENTER, size, 0, Math.PI * 2)
    context.stroke()
  }

  // A player: a disc in their colour, with their name over it (and a tick once they have planned).
  const drawPlayer = (context: CanvasRenderingContext2D, id: string, at: Point, options: { scale?: number; alpha?: number; check?: boolean; label?: boolean } = {}): void => {
    const { scale = 1, alpha = 1, check = false, label = true } = options
    if (scale <= 0 || alpha <= 0) return
    context.globalAlpha = alpha
    context.fillStyle = ctx.colorOf(id)
    context.strokeStyle = id === ctx.me.id ? '#ffffff' : '#0b1220'
    context.lineWidth = id === ctx.me.id ? 4 : 2
    context.beginPath()
    context.arc(at.x, at.y, CROSSFIRE_PLAYER_RADIUS * Math.max(0.05, scale), 0, Math.PI * 2)
    context.fill()
    context.stroke()
    if (label && scale >= 1) {
      context.fillStyle = '#ffffff'
      context.fillText(ctx.nameOf(id), at.x, at.y - CROSSFIRE_PLAYER_RADIUS - 8)
      if (check) context.fillText('✓', at.x, at.y + 5)
    }
    context.globalAlpha = 1
  }

  // Where a player will be, as a faint disc with a dashed outline.
  const drawGhost = (context: CanvasRenderingContext2D, id: string, at: Point, alpha: number): void => {
    if (alpha <= 0) return
    context.globalAlpha = alpha * 0.55
    context.fillStyle = ctx.colorOf(id)
    context.beginPath()
    context.arc(at.x, at.y, CROSSFIRE_PLAYER_RADIUS, 0, Math.PI * 2)
    context.fill()
    context.globalAlpha = alpha
    context.setLineDash([5, 4])
    context.strokeStyle = id === ctx.me.id ? '#ffffff' : mixColor(ctx.colorOf(id), '#ffffff', 0.5)
    context.lineWidth = 2
    context.stroke()
    context.setLineDash([])
    context.globalAlpha = 1
  }

  // A beam from a spot across to the arena's edge: a band `width` either side of its line, with a bright core. `grow`
  // (0 to 1) is how much of its length has been drawn; `alpha` how strongly.
  const drawBeam = (context: CanvasRenderingContext2D, from: Point, angle: number, width: number, color: string, grow: number, alpha: number): void => {
    if (grow <= 0 || alpha <= 0) return
    const end = beamEnd(from, angle, radius)
    const length = Math.hypot(end.x - from.x, end.y - from.y) * Math.min(1, grow)
    context.save()
    context.translate(from.x, from.y)
    context.rotate(angle)
    context.globalAlpha = alpha * 0.4
    context.fillStyle = color
    context.fillRect(0, -width, length, width * 2)
    context.globalAlpha = alpha
    context.fillStyle = mixColor(color, '#ffffff', 0.7)
    // A glow in its colour, so even the narrowest beam is seen as it fires.
    context.shadowColor = color
    context.shadowBlur = 14
    const core = Math.max(1.5, width * 0.3)
    context.fillRect(0, -core, length, core * 2)
    context.restore()
    context.globalAlpha = 1
  }

  // Where a beam would go, before it is fired: a dashed line, and the band it will cover, faintly.
  const drawAim = (context: CanvasRenderingContext2D, from: Point, angle: number, width: number, color: string): void => {
    drawBeam(context, from, angle, width, color, 1, 0.28)
    const end = beamEnd(from, angle, radius)
    context.setLineDash([9, 7])
    context.strokeStyle = color
    context.lineWidth = 2
    context.beginPath()
    context.moveTo(from.x, from.y)
    context.lineTo(end.x, end.y)
    context.stroke()
    context.setLineDash([])
  }

  const bannerText = (now: number): string => {
    if (!turn) return 'Get ready…'
    const amOut = out.has(ctx.me.id)
    if (shown) {
      const since = now - shown.at
      if (since < CROSSFIRE_REVEAL_MS) return `Turn ${turn.turn}: everyone's plan…`
      if (since < CROSSFIRE_REVEAL_MS + CROSSFIRE_MOVE_MS) return `Turn ${turn.turn}: moving…`
      const me = shown.news.players.find((player) => player.id === ctx.me.id)
      if (me?.out && since >= CROSSFIRE_REVEAL_MS + CROSSFIRE_MOVE_MS + CROSSFIRE_FIRE_MS * HIT_AT) return 'You are out!'
      return `Turn ${turn.turn}: fire!`
    }
    if (amOut) return `You are out · turn ${turn.turn}`
    const left = Math.ceil((planUntil - now) / 1000)
    if (left <= 0) return `Turn ${turn.turn}: moving…`
    if (planned.has(ctx.me.id)) {
      const waiting = standingIds().filter((id) => !planned.has(id)).length
      return waiting > 0 ? `Locked in · ${left} s (waiting for ${waiting})` : 'Locked in'
    }
    if (plan && plan.angle === null) return `Turn ${turn.turn}: now drag from your spot to aim! You have to fire · ${left} s`
    return `Turn ${turn.turn}: ${turn.reach === null ? 'pick a spot anywhere and aim' : 'move and aim'}! ${left} s`
  }

  const stopAnimating = animate(() => {
    const now = performance.now()
    const context = board.begin()
    // The arena closing in at the start of a turn: how far it has got, and where everyone is as it takes them in.
    const closeT = closing ? Math.min(1, (now - closing.at) / SHRINK_MS) : 1
    if (closing && (closeT >= 1 || shown)) closing = undefined
    const drawnRadius = closing ? closing.radiusFrom + (radius - closing.radiusFrom) * ease(closeT) : radius
    const slid = (id: string, at: Point): Point => {
      const from = closing?.from.get(id)
      if (!from) return at
      const t = ease(closeT)
      return { x: from.x + (at.x - from.x) * t, y: from.y + (at.y - from.y) * t }
    }
    drawArena(context, drawnRadius)
    context.font = '600 14px system-ui, sans-serif'
    context.textAlign = 'center'

    // A spot placed but not aimed when the time is nearly up has an aim picked for it, and a plan being dragged is
    // sent as it is: a player has to fire.
    if (turn && mayPlan() && plan && now >= planUntil - AUTO_AIM_LEAD_MS && !(sent && sent.spot === plan.spot && sent.angle === plan.angle)) {
      plan.angle ??= (Math.random() * 2 - 1) * Math.PI
      dragging = false
      send(plan.spot, plan.angle)
    }

    if (shown) {
      // The turn being shown: everyone's plan, then everyone moving, then the beams.
      const { news } = shown
      const since = now - shown.at
      const moving = Math.min(1, Math.max(0, (since - CROSSFIRE_REVEAL_MS) / CROSSFIRE_MOVE_MS))
      const firing = (since - CROSSFIRE_REVEAL_MS - CROSSFIRE_MOVE_MS) / CROSSFIRE_FIRE_MS
      const ghosts = since < CROSSFIRE_REVEAL_MS + CROSSFIRE_MOVE_MS ? 1 - moving : 0
      if (moving > 0 && !shown.moveHeard) {
        shown.moveHeard = true
        if (news.players.some((player) => player.fromX !== null && (player.fromX !== player.x || player.fromY !== player.y))) sfx.launch()
      }
      if (firing >= 0 && !shown.fireHeard) {
        shown.fireHeard = true
        // One zap for the page's own beam, and a quieter one for everyone else's together.
        if (news.players.some((player) => player.id === ctx.me.id)) sfx.zap()
        else sfx.zap(0.5)
      }
      if (firing >= HIT_AT && !shown.hitHeard && news.players.some((player) => player.out)) {
        shown.hitHeard = true
        sfx.zapHit()
      }
      const wasAt = (player: FireNews['players'][number]): Point => player.fromX === null || player.fromY === null
        ? { x: player.x, y: player.y }
        : { x: player.fromX + (player.x - player.fromX) * ease(moving), y: player.fromY + (player.y - player.fromY) * ease(moving) }

      for (const player of news.players) {
        const dying = player.out && firing >= HIT_AT ? Math.min(1, ((firing - HIT_AT) * CROSSFIRE_FIRE_MS) / DEATH_MS) : 0
        if (player.out && firing >= HIT_AT && !shown.fallsHeard.has(player.id)) {
          shown.fallsHeard.add(player.id)
          out.set(player.id, now)
          strip.mark(player.id, '✗')
          if (player.id === ctx.me.id) sfx.fall()
          else sfx.otherFall()
        }
        const at = wasAt(player)
        const first = player.fromX === null
        // On the first turn nobody is on the arena until they move in.
        const alpha = first ? ease(moving) : 1
        if (player.id !== ctx.me.id) {
          drawGhost(context, player.id, { x: player.x, y: player.y }, ghosts)
          drawPlayer(context, player.id, at, { scale: 1 - dying, alpha: alpha * (1 - dying * 0.6) })
        }
      }
      const mine = news.players.find((player) => player.id === ctx.me.id)
      if (mine) {
        drawGhost(context, ctx.me.id, { x: mine.x, y: mine.y }, ghosts)
        const dying = mine.out && firing >= HIT_AT ? Math.min(1, ((firing - HIT_AT) * CROSSFIRE_FIRE_MS) / DEATH_MS) : 0
        drawPlayer(context, ctx.me.id, wasAt(mine), { scale: 1 - dying, alpha: (mine.fromX === null ? ease(moving) : 1) * (1 - dying * 0.6) })
      }

      // Everyone's aim, shown for the moment before they move.
      if (since < CROSSFIRE_REVEAL_MS + CROSSFIRE_MOVE_MS) {
        for (const player of news.players) drawAim(context, { x: player.x, y: player.y }, player.angle, news.beamWidth, ctx.colorOf(player.id))
      } else if (firing >= 0) {
        // The beams: out across the arena, then fading.
        const grow = Math.min(1, firing / BEAM_GROW)
        const fade = firing < BEAM_GROW ? 1 : Math.max(0, 1 - (firing - BEAM_GROW) / (1 - BEAM_GROW))
        for (const player of news.players) drawBeam(context, { x: player.x, y: player.y }, player.angle, news.beamWidth, ctx.colorOf(player.id), grow, fade)
        // A ring flares where each one is hit.
        for (const player of news.players) {
          if (!player.out || firing < HIT_AT) continue
          const p = Math.min(1, ((firing - HIT_AT) * CROSSFIRE_FIRE_MS) / DEATH_MS)
          context.strokeStyle = `rgb(255 255 255 / ${Math.round((1 - p) * 90)}%)`
          context.lineWidth = 3
          context.beginPath()
          context.arc(player.x, player.y, CROSSFIRE_PLAYER_RADIUS + p * 46, 0, Math.PI * 2)
          context.stroke()
        }
      }
    } else if (turn) {
      // Planning: where everyone is, and the page's own plan.
      const amOut = out.has(ctx.me.id)
      const me = myPosition()
      // Where the page's player may go.
      if (!amOut && me && turn.reach !== null) {
        // Only the part of it on the arena: nobody can stand off it.
        context.save()
        context.beginPath()
        context.arc(CROSSFIRE_CENTER, CROSSFIRE_CENTER, drawnRadius, 0, Math.PI * 2)
        context.clip()
        context.setLineDash([10, 9])
        context.strokeStyle = 'rgb(232 244 255 / 40%)'
        context.fillStyle = 'rgb(232 244 255 / 5%)'
        context.lineWidth = 2
        context.beginPath()
        context.arc(me.x, me.y, turn.reach, 0, Math.PI * 2)
        context.fill()
        context.stroke()
        context.restore()
      }
      for (const id of standingIds()) {
        const at = positions.get(id)
        if (id !== ctx.me.id && at) drawPlayer(context, id, slid(id, at), { check: planned.has(id) })
      }
      if (plan && !amOut) {
        const colour = ctx.colorOf(ctx.me.id)
        if (me) {
          context.setLineDash([4, 6])
          context.strokeStyle = 'rgb(255 255 255 / 45%)'
          context.lineWidth = 2
          context.beginPath()
          context.moveTo(me.x, me.y)
          context.lineTo(plan.spot.x, plan.spot.y)
          context.stroke()
          context.setLineDash([])
        }
        if (plan.angle !== null) drawAim(context, plan.spot, plan.angle, turn.beamWidth, colour)
        drawGhost(context, ctx.me.id, plan.spot, 1)
        if (plan.angle === null) {
          context.fillStyle = 'rgb(255 255 255 / 75%)'
          context.fillText(dragging ? 'drag to aim' : 'press here and drag to aim', plan.spot.x, plan.spot.y + CROSSFIRE_PLAYER_RADIUS + 20)
        }
      }
      if (me && !amOut) drawPlayer(context, ctx.me.id, slid(ctx.me.id, me), { check: planned.has(ctx.me.id), alpha: plan ? 0.6 : 1 })
      if (!amOut && !me && !plan) {
        context.fillStyle = 'rgb(255 255 255 / 70%)'
        context.font = '600 18px system-ui, sans-serif'
        context.fillText('Press anywhere to place yourself,', CROSSFIRE_CENTER, CROSSFIRE_CENTER - 6)
        context.fillText('then drag to aim your beam', CROSSFIRE_CENTER, CROSSFIRE_CENTER + 20)
      }
      // The last seconds of planning tick.
      const left = Math.ceil((planUntil - now) / 1000)
      if (!amOut && left > 0 && left <= TICK_SECONDS && left !== lastTick) {
        lastTick = left
        sfx.tick()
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
          planUntil = performance.now() + message.data.aimMs
          planned.clear()
          plan = undefined
          sent = undefined
          dragging = false
          lastTick = 0
          // The arena has closed in since the last turn: it shrinks to the new size, taking in anyone at its edge.
          const closed = message.data.radius < radius
          closing = closed ? { at: performance.now(), radiusFrom: radius, from: new Map(lastEnds) } : undefined
          radius = message.data.radius
          const standing = new Set(message.data.players.map((player) => player.id))
          positions = new Map(message.data.players.map((player) => [player.id, player.x === null || player.y === null ? null : { x: player.x, y: player.y }]))
          for (const player of ctx.players) {
            if (!standing.has(player.id) && !out.has(player.id)) out.set(player.id, 0)
            strip.mark(player.id, standing.has(player.id) ? '' : '✗')
          }
          if (standing.has(ctx.me.id)) sfx.go()
          if (closed && standing.has(ctx.me.id)) sfx.shrink()
          return
        }
        case 'planned':
          if (turn?.turn !== message.data.turn) return
          planned.add(message.data.playerId)
          strip.mark(message.data.playerId, '✓')
          return
        case 'fire':
          if (!turn || message.data.turn !== turn.turn || shown) return
          shown = { news: message.data, at: performance.now(), moveHeard: false, fireHeard: false, hitHeard: false, fallsHeard: new Set() }
          dragging = false
          lastEnds = new Map(message.data.players.map((player) => [player.id, { x: player.x, y: player.y }]))
          // It stays on its last frame until the next turn, which says where everyone is.
          return
      }
    },
    destroy() {
      stopAnimating()
      board.destroy()
    },
  }
})
