import {
  HAMMER_FIELD_DIRECTION,
  HAMMER_MAX_DISTANCE,
  HAMMER_MAX_HOLD_MS,
  HAMMER_METRES_PER_SPEED,
  HAMMER_SECTOR,
  HAMMER_THROWS,
  hammerThrow,
  spinAngle,
  spinRate,
  throwOf,
  throwStart,
  type Throw,
} from '../../../../packages/shared/src/minigames/hammer-throw.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, countdownBeeps, countdownNumber, createBoard, createPlayerStrip, mixColor } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Phase = 'waiting' | 'countdown' | 'ready' | 'spinning' | 'flying' | 'done'
type Landing = { playerId: string; n: number; result: Throw }

const WIDTH = 700
const HEIGHT = 720
// The throwing circle, and how many board units a metre is (the field reaches a little past the longest throw).
const CIRCLE_X = WIDTH / 2
const CIRCLE_Y = HEIGHT - 70
const METRE = (CIRCLE_Y - 40) / (HAMMER_MAX_DISTANCE + 5)
const CIRCLE_RADIUS = 22
// How far from the thrower the hammer whirls, as drawn.
const WIRE = 40
// A throw's flight, then a moment before the next can start.
const FLIGHT_MS = 1_100
const PAUSE_MS = 700
// A fair throw this long or more gets applause (as does beating the player's best).
const CHEER_METRES = 65
// The fastest the hammer goes, for how loud its whoosh is.
const TOP_SPEED = spinRate(HAMMER_MAX_HOLD_MS)

const SPACE_KEYS = ['Space', 'Enter']

const GRASS = '#1f3d2a'
const GRASS_OUT = '#16291e'
const LINES = '#e8f4ff'
const ARCS = 'rgb(232 244 255 / 18%)'

// A small cross centred on a point, as a path stroked with whatever the context is set to.
function drawCross(context: CanvasRenderingContext2D, x: number, y: number): void {
  context.beginPath()
  context.moveTo(x - 6, y - 6)
  context.lineTo(x + 6, y + 6)
  context.moveTo(x + 6, y - 6)
  context.lineTo(x - 6, y + 6)
  context.stroke()
}

// A point `metres` out from the circle along `direction` (radians, anticlockwise from the right), on the board.
function onField(direction: number, metres: number): { x: number; y: number } {
  return { x: CIRCLE_X + Math.cos(direction) * metres * METRE, y: CIRCLE_Y - Math.sin(direction) * metres * METRE }
}

// Hammer Throw on the page. It times its own player, from the press to the release (the events' own time stamps),
// and shows the throw at once with the same rules the server uses; the server's word on it comes back to everyone.
// Sounds: the countdown and GO, a whoosh each time the hammer comes round (higher and louder as it speeds up), a
// whoosh as it is let go, a thud as it lands, applause for a long throw or a new best, and an "aww" for a foul.
export default defineClientMinigame(hammerThrow, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'mg-area')
  const hint = element('p', 'mg-hint', 'Hold Space or the mouse button to spin; let go to throw. It flies off the way it is going.')
  ctx.root.append(element('div', 'mg-game', strip.element, banner, area, hint))
  const board = createBoard(area, WIDTH, HEIGHT)
  board.canvas.classList.add('is-pointer')

  let phase: Phase = 'waiting'
  let seed = 0
  let goTime = 0
  let endsAt = 0
  let holdFrom = 0
  let thrown = 0
  let flight: { result: Throw; from: { x: number; y: number }; at: number; landed: boolean } | undefined
  let readyAt = 0
  // How many times the hammer has come round this throw, for its whoosh each time.
  let turnsHeard = 0
  const landings: Landing[] = []
  // The server's word on the page's own throws, by number: it can come before the throw has landed here.
  const confirmed = new Map<number, Throw>()
  const beep = countdownBeeps()

  const best = (playerId: string): number | undefined => {
    const fair = landings.filter((landing) => landing.playerId === playerId && landing.result.fair)
    return fair.length === 0 ? undefined : Math.max(...fair.map((landing) => landing.result.distance))
  }

  // Where the hammer is on its circle now, on the board.
  const hammerAt = (angle: number): { x: number; y: number } => ({ x: CIRCLE_X + Math.cos(angle) * WIRE, y: CIRCLE_Y - Math.sin(angle) * WIRE })

  const press = (at: number): void => {
    if (phase !== 'ready') return
    phase = 'spinning'
    holdFrom = at
    turnsHeard = 0
  }

  const release = (at: number): void => {
    if (phase !== 'spinning') return
    const holdMs = Math.min(HAMMER_MAX_HOLD_MS, Math.max(0, at - holdFrom))
    thrown += 1
    ctx.send('throw', { n: thrown, holdMs })
    const result = throwOf(seed, thrown, holdMs)
    flight = { result, from: hammerAt(spinAngle(throwStart(seed, thrown), holdMs)), at: performance.now(), landed: false }
    phase = 'flying'
    sfx.release()
  }

  board.canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    board.canvas.setPointerCapture(event.pointerId)
    press(event.timeStamp)
  })
  board.canvas.addEventListener('pointerup', (event) => release(event.timeStamp))
  board.canvas.addEventListener('pointercancel', (event) => release(event.timeStamp))
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!SPACE_KEYS.includes(event.code)) return
    event.preventDefault()
    if (!event.repeat) press(event.timeStamp)
  }
  const onKeyUp = (event: KeyboardEvent): void => {
    if (SPACE_KEYS.includes(event.code)) release(event.timeStamp)
  }
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)

  // ---------------------------------------------------------------- drawing

  const drawField = (context: CanvasRenderingContext2D): void => {
    context.fillStyle = GRASS_OUT
    context.fillRect(0, 0, WIDTH, HEIGHT)
    // The sector, in brighter grass, with its lines.
    const left = HAMMER_FIELD_DIRECTION + HAMMER_SECTOR / 2
    const right = HAMMER_FIELD_DIRECTION - HAMMER_SECTOR / 2
    const reach = (HAMMER_MAX_DISTANCE + 10) * METRE
    context.fillStyle = GRASS
    context.beginPath()
    context.moveTo(CIRCLE_X, CIRCLE_Y)
    context.arc(CIRCLE_X, CIRCLE_Y, reach, -left, -right)
    context.closePath()
    context.fill()
    context.strokeStyle = ARCS
    context.lineWidth = 1
    context.fillStyle = 'rgb(232 244 255 / 45%)'
    context.font = '600 12px system-ui, sans-serif'
    context.textAlign = 'left'
    for (let metres = 10; metres <= HAMMER_MAX_DISTANCE; metres += 10) {
      context.beginPath()
      context.arc(CIRCLE_X, CIRCLE_Y, metres * METRE, -left, -right)
      context.stroke()
      const label = onField(right, metres)
      context.fillText(`${metres} m`, label.x + 6, label.y)
    }
    context.strokeStyle = LINES
    context.lineWidth = 3
    for (const side of [left, right]) {
      const end = onField(side, HAMMER_MAX_DISTANCE + 10)
      const start = onField(side, CIRCLE_RADIUS / METRE)
      context.beginPath()
      context.moveTo(start.x, start.y)
      context.lineTo(end.x, end.y)
      context.stroke()
    }
    context.fillStyle = '#3a4d68'
    context.beginPath()
    context.arc(CIRCLE_X, CIRCLE_Y, CIRCLE_RADIUS, 0, Math.PI * 2)
    context.fill()
    context.strokeStyle = LINES
    context.lineWidth = 2
    context.stroke()
  }

  // Where a throw landed: a flag in its thrower's colour with how far, or a cross for a foul. Everyone's fouls are
  // shown (a cross in the thrower's colour, with their name), not only the page's own.
  const drawLanding = (context: CanvasRenderingContext2D, landing: Landing, mine: boolean): void => {
    const { result, playerId } = landing
    const at = onField(result.direction, result.distance)
    if (!result.fair) {
      const color = mine ? '#8ea4bd' : mixColor(ctx.colorOf(playerId), '#8ea4bd', 0.35)
      context.strokeStyle = '#0b1220'
      context.lineWidth = 6
      context.lineCap = 'round'
      drawCross(context, at.x, at.y)
      context.strokeStyle = color
      context.lineWidth = 3
      drawCross(context, at.x, at.y)
      context.lineCap = 'butt'
      if (!mine) {
        context.fillStyle = mixColor(color, '#ffffff', 0.4)
        context.font = '600 12px system-ui, sans-serif'
        context.textAlign = 'left'
        context.fillText(`${ctx.nameOf(playerId)} foul`, at.x + 10, at.y + 4)
      }
      return
    }
    const color = ctx.colorOf(playerId)
    context.strokeStyle = '#e8f4ff'
    context.lineWidth = 2
    context.beginPath()
    context.moveTo(at.x, at.y)
    context.lineTo(at.x, at.y - 22)
    context.stroke()
    context.fillStyle = color
    context.beginPath()
    context.moveTo(at.x, at.y - 22)
    context.lineTo(at.x + 14, at.y - 17)
    context.lineTo(at.x, at.y - 12)
    context.fill()
    context.fillStyle = mine ? '#ffffff' : mixColor(color, '#ffffff', 0.4)
    context.font = `${mine ? 700 : 600} 12px system-ui, sans-serif`
    context.textAlign = 'left'
    context.fillText(`${mine ? '' : `${ctx.nameOf(playerId)} `}${result.distance.toFixed(1)}`, at.x + 16, at.y - 12)
  }

  const drawThrower = (context: CanvasRenderingContext2D, angle: number, showHammer: boolean): void => {
    const hammer = hammerAt(angle)
    if (showHammer) {
      context.strokeStyle = '#c9d4e2'
      context.lineWidth = 2
      context.beginPath()
      context.moveTo(CIRCLE_X, CIRCLE_Y)
      context.lineTo(hammer.x, hammer.y)
      context.stroke()
      context.fillStyle = '#c9d4e2'
      context.beginPath()
      context.arc(hammer.x, hammer.y, 7, 0, Math.PI * 2)
      context.fill()
    }
    context.fillStyle = ctx.colorOf(ctx.me.id)
    context.strokeStyle = '#ffffff'
    context.lineWidth = 2
    context.beginPath()
    context.arc(CIRCLE_X, CIRCLE_Y, 11, 0, Math.PI * 2)
    context.fill()
    context.stroke()
  }

  const bannerText = (now: number): string => {
    if (phase === 'waiting') return 'Get ready…'
    if (phase === 'countdown') return `Get ready… ${countdownNumber(goTime - now)}`
    const mine = best(ctx.me.id)
    const bestText = mine === undefined ? '' : ` · best ${mine.toFixed(2)} m`
    if (phase === 'done') return `Done${mine === undefined ? ': no fair throw' : `! Best ${mine.toFixed(2)} m`}`
    const left = Math.max(0, Math.ceil((endsAt - now) / 1000))
    const which = Math.min(HAMMER_THROWS, thrown + (phase === 'flying' ? 0 : 1))
    return `Throw ${which} of ${HAMMER_THROWS}${bestText} · ${left} s`
  }

  const stopAnimating = animate((now) => {
    if (phase === 'countdown') {
      if (now >= goTime) {
        phase = 'ready'
        sfx.go()
      } else beep(goTime - now)
    }
    if ((phase === 'ready' || phase === 'spinning') && now >= endsAt) {
      if (phase === 'spinning') release(endsAt)
      else phase = 'done'
    }
    if (phase === 'spinning') {
      const held = now - holdFrom
      // A whoosh each time it comes round.
      const turns = Math.floor((spinAngle(0, held) + Math.PI / 2) / (Math.PI * 2))
      if (turns > turnsHeard) {
        turnsHeard = turns
        sfx.swish(spinRate(held) / TOP_SPEED)
      }
      if (held >= HAMMER_MAX_HOLD_MS) release(holdFrom + HAMMER_MAX_HOLD_MS)
    }
    if (flight && !flight.landed && performance.now() - flight.at >= FLIGHT_MS) {
      flight.landed = true
      readyAt = performance.now() + PAUSE_MS
      const before = best(ctx.me.id)
      const result = confirmed.get(thrown) ?? flight.result
      landings.push({ playerId: ctx.me.id, n: thrown, result })
      sfx.thud()
      if (!result.fair) sfx.foul()
      else if (result.distance >= CHEER_METRES || (before !== undefined && result.distance > before)) sfx.applause()
      strip.mark(ctx.me.id, best(ctx.me.id) === undefined ? '—' : `${best(ctx.me.id)!.toFixed(1)} m`)
    }
    if (phase === 'flying' && flight?.landed && performance.now() >= readyAt) {
      flight = undefined
      phase = thrown >= HAMMER_THROWS || now >= endsAt ? 'done' : 'ready'
    }
    const text = bannerText(now)
    if (banner.textContent !== text) banner.textContent = text

    const context = board.begin()
    drawField(context)
    for (const landing of landings) if (landing.playerId !== ctx.me.id) drawLanding(context, landing, false)
    for (const landing of landings) if (landing.playerId === ctx.me.id) drawLanding(context, landing, true)
    // The hammer: whirling while held, resting where the next throw starts, or flying.
    const next = Math.min(HAMMER_THROWS, thrown + 1)
    const angle = phase === 'spinning' ? spinAngle(throwStart(seed, next), now - holdFrom) : throwStart(seed, next)
    drawThrower(context, angle, phase !== 'flying' && phase !== 'done')
    if (phase === 'spinning') {
      const held = now - holdFrom
      context.fillStyle = '#e8f4ff'
      context.font = '700 16px system-ui, sans-serif'
      context.textAlign = 'left'
      context.fillText(`${(HAMMER_METRES_PER_SPEED * spinRate(held)).toFixed(0)} m`, CIRCLE_X + WIRE + 18, CIRCLE_Y + 6)
      const left = Math.max(0, 1 - held / HAMMER_MAX_HOLD_MS)
      context.fillStyle = '#24344c'
      context.fillRect(CIRCLE_X - 50, CIRCLE_Y + WIRE + 14, 100, 6)
      context.fillStyle = left > 0.25 ? '#79dfb1' : '#ff9d9d'
      context.fillRect(CIRCLE_X - 50, CIRCLE_Y + WIRE + 14, 100 * left, 6)
    }
    if (flight && !flight.landed) {
      const t = (performance.now() - flight.at) / FLIGHT_MS
      const to = onField(flight.result.direction, flight.result.distance)
      const x = flight.from.x + (to.x - flight.from.x) * t
      const y = flight.from.y + (to.y - flight.from.y) * t
      // Bigger at the top of its arc, as if nearer.
      const lift = Math.sin(t * Math.PI)
      context.fillStyle = 'rgb(0 0 0 / 30%)'
      context.beginPath()
      context.arc(x, y, 6, 0, Math.PI * 2)
      context.fill()
      context.fillStyle = '#c9d4e2'
      context.beginPath()
      context.arc(x, y - lift * 40, 7 + lift * 5, 0, Math.PI * 2)
      context.fill()
    }
  })

  return {
    message(message) {
      switch (message.type) {
        case 'begin':
          if (phase !== 'waiting') return
          seed = message.data.seed
          goTime = performance.now() + message.data.countdownMs
          endsAt = goTime + message.data.timeMs
          phase = 'countdown'
          return
        case 'thrown': {
          const { playerId, n, direction, distance, fair } = message.data
          const result = { direction, distance, fair }
          if (playerId === ctx.me.id) {
            // The server's word stands, if it saw the throw differently (it took the hold as shorter, say).
            confirmed.set(n, result)
            const shown = landings.find((landing) => landing.playerId === playerId && landing.n === n)
            if (shown) shown.result = result
            return
          }
          landings.push({ playerId, n, result })
          sfx.otherDone()
          const theirs = best(playerId)
          strip.mark(playerId, theirs === undefined ? '—' : `${theirs.toFixed(1)} m`)
          return
        }
      }
    },
    finished() {
      if (phase === 'spinning') release(performance.now())
      phase = 'done'
    },
    destroy() {
      stopAnimating()
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      board.destroy()
    },
  }
})
