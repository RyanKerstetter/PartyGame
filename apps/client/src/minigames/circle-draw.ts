import {
  CIRCLE_BOARD_SIZE,
  CIRCLE_MAX_POINTS,
  circleDraw,
  rankCircles,
  resampleStroke,
  type CircleScore,
  type Point,
} from '../../../../packages/shared/src/minigames/circle-draw.ts'
import { sfx, type ContinuousSound } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { placeName } from '../ui/standings.ts'
import { animate, countdownBeeps, countdownNumber, createBoard, createPlayerStrip } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Phase = 'waiting' | 'countdown' | 'showing' | 'drawing' | 'done' | 'revealed'
type Round = { radius: number; center: Point }
type Drawing = { playerId: string; points: Point[]; score: CircleScore | null }

const BOARD_COLOR = '#0d1726'
const TARGET_COLOR = '#f4f7fb'
// How fast (board units a ms) a pen has to move for its scratch to be at its loudest.
const PEN_FULL_SPEED = 1.2
// Drawing time's last seconds tick.
const TICK_SECONDS = 3

// Perfect Circle on the page: a countdown, the circle shown for a moment, then one stroke drawn on the board and
// handed in when the pointer comes up (or drawing time is over). The reveal draws everyone's over the real circle.
// Sounds: the countdown, a bell as the circle shows and a whoosh as it goes, the pen's scratch while drawing (louder
// the faster it moves), a pop on handing in, ticks as time runs out, and a buzzer if it does.
export default defineClientMinigame(circleDraw, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  banner.setAttribute('aria-live', 'polite')
  const area = element('div', 'cd-area')
  const scores = element('ol', 'cd-scores')
  scores.hidden = true
  ctx.root.append(element('div', 'cd', strip.element, banner, area, scores))
  const board = createBoard(area, CIRCLE_BOARD_SIZE, CIRCLE_BOARD_SIZE)
  board.canvas.classList.add('cd-board')
  const myColor = ctx.colorOf(ctx.me.id)

  let phase: Phase = 'waiting'
  let round: Round | undefined
  let showAt = 0
  let drawAt = 0
  let drawEnd = 0
  let stroke: Point[] = []
  let penDown = false
  let revealed: Drawing[] = []
  const beep = countdownBeeps()
  let pen: ContinuousSound | undefined
  // How far the pen has moved since the last frame, in board units, for how loud it scratches.
  let moved = 0
  let lastFrame: number | undefined
  let lastTick = 0

  const liftPen = (): void => {
    penDown = false
    pen?.stop()
    pen = undefined
  }

  const setPhase = (next: Phase, text: string): void => {
    phase = next
    banner.textContent = text
  }

  // The stroke goes as evenly spaced points, kept on (or just off) the board.
  const handIn = (): void => {
    liftPen()
    if (phase !== 'drawing') return
    if (stroke.length < 2) {
      stroke = []
      return
    }
    const limit = (value: number): number => Math.round(Math.min(CIRCLE_BOARD_SIZE + 100, Math.max(-100, value)) * 10) / 10
    const points = resampleStroke(stroke, CIRCLE_MAX_POINTS).map(([x, y]): Point => [limit(x), limit(y)])
    ctx.send('stroke', { points })
    sfx.handIn()
    strip.mark(ctx.me.id, '✓')
    setPhase('done', 'Handed in. Waiting for the others…')
  }

  const addPoint = (event: PointerEvent): void => {
    const events = event.getCoalescedEvents?.() ?? []
    for (const each of events.length > 0 ? events : [event]) {
      const point = board.toBoard(each.clientX, each.clientY)
      const last = stroke.at(-1)
      if (last) moved += Math.hypot(point[0] - last[0], point[1] - last[1])
      stroke.push(point)
    }
  }
  board.canvas.addEventListener('pointerdown', (event) => {
    if (phase !== 'drawing' || penDown) return
    event.preventDefault()
    board.canvas.setPointerCapture(event.pointerId)
    penDown = true
    stroke = [board.toBoard(event.clientX, event.clientY)]
    pen?.stop()
    pen = sfx.pen()
  })
  board.canvas.addEventListener('pointermove', (event) => {
    if (penDown) addPoint(event)
  })
  board.canvas.addEventListener('pointerup', handIn)
  board.canvas.addEventListener('pointercancel', handIn)

  const drawStroke = (context: CanvasRenderingContext2D, points: readonly Point[], color: string, width: number): void => {
    if (points.length < 2) return
    context.strokeStyle = color
    context.lineWidth = width
    context.lineCap = 'round'
    context.lineJoin = 'round'
    context.beginPath()
    context.moveTo(points[0][0], points[0][1])
    for (const [x, y] of points.slice(1)) context.lineTo(x, y)
    context.stroke()
  }

  const drawTarget = (context: CanvasRenderingContext2D, dashed: boolean): void => {
    if (!round) return
    context.strokeStyle = TARGET_COLOR
    context.lineWidth = dashed ? 3 : 5
    context.setLineDash(dashed ? [12, 10] : [])
    context.beginPath()
    context.arc(round.center[0], round.center[1], round.radius, 0, Math.PI * 2)
    context.stroke()
    context.setLineDash([])
  }

  const stopAnimating = animate((now) => {
    if (phase === 'countdown' && now >= showAt) {
      setPhase('showing', 'Remember this circle!')
      sfx.show()
    } else if (phase === 'countdown') {
      banner.textContent = `Get ready… ${countdownNumber(showAt - now)}`
      beep(showAt - now)
    }
    if (phase === 'showing' && now >= drawAt) {
      setPhase('drawing', 'Draw it! One stroke.')
      sfx.hide()
    }
    if (phase === 'drawing' && now >= drawEnd) {
      if (penDown) handIn()
      else {
        setPhase('done', 'Time is up.')
        sfx.buzzer()
      }
    }
    if (phase === 'drawing') {
      const secondsLeft = Math.ceil((drawEnd - now) / 1000)
      if (secondsLeft <= TICK_SECONDS && secondsLeft !== lastTick) {
        lastTick = secondsLeft
        sfx.tick()
      }
    }
    const frameMs = lastFrame === undefined ? 16 : Math.max(1, now - lastFrame)
    lastFrame = now
    pen?.set(moved / frameMs / PEN_FULL_SPEED)
    moved = 0

    const context = board.begin()
    context.fillStyle = BOARD_COLOR
    context.fillRect(0, 0, CIRCLE_BOARD_SIZE, CIRCLE_BOARD_SIZE)
    if (phase === 'showing') drawTarget(context, false)
    if (phase === 'drawing' || phase === 'done') drawStroke(context, stroke, myColor, 6)
    if (phase === 'drawing') {
      // How much drawing time is left, along the top.
      const left = Math.max(0, (drawEnd - now) / (drawEnd - drawAt))
      context.fillStyle = myColor
      context.fillRect(0, 0, CIRCLE_BOARD_SIZE * left, 6)
    }
    if (phase === 'revealed') {
      drawTarget(context, true)
      for (const drawing of revealed) {
        if (drawing.playerId !== ctx.me.id) drawStroke(context, drawing.points, ctx.colorOf(drawing.playerId), 4)
      }
      const mine = revealed.find((drawing) => drawing.playerId === ctx.me.id)
      if (mine) drawStroke(context, mine.points, myColor, 6)
    }
  })

  const percent = (share: number): string => `${Math.round(share * 100)}%`
  const showReveal = (drawings: Drawing[]): void => {
    revealed = drawings
    liftPen()
    const mine = drawings.find((drawing) => drawing.playerId === ctx.me.id)?.score
    setPhase('revealed', mine ? `You scored ${mine.score.toFixed(1)}` : 'The circle was:')
    const standings = rankCircles(drawings.map((drawing) => ({ ...drawing, drew: drawing.points.length > 0 })))
    scores.replaceChildren(...standings.map((standing) => {
      const score = drawings.find((drawing) => drawing.playerId === standing.playerId)?.score
      const swatch = element('span', 'mg-swatch')
      swatch.style.background = ctx.colorOf(standing.playerId)
      return element('li', standing.playerId === ctx.me.id ? 'is-me' : '',
        element('span', 'cd-place', placeName(standing.place)),
        swatch,
        element('span', 'cd-name', ctx.nameOf(standing.playerId)),
        element('strong', '', standing.detail),
        element('span', 'cd-breakdown', score
          ? `round ${percent(score.roundness)} · size ${percent(score.size)} · closed ${percent(score.coverage)}`
          : ''),
      )
    }))
    scores.hidden = false
  }

  return {
    message(message) {
      switch (message.type) {
        case 'round': {
          if (phase !== 'waiting') return
          const { radius, center, countdownMs, showMs, drawMs } = message.data
          round = { radius, center }
          showAt = performance.now() + countdownMs
          drawAt = showAt + showMs
          drawEnd = drawAt + drawMs
          setPhase('countdown', 'Get ready…')
          return
        }
        case 'submitted':
          strip.mark(message.data.playerId, '✓')
          if (message.data.playerId !== ctx.me.id) sfx.otherDone()
          return
        case 'reveal':
          round = { radius: message.data.radius, center: message.data.center }
          showReveal(message.data.drawings)
          return
      }
    },
    destroy() {
      stopAnimating()
      liftPen()
      board.destroy()
    },
  }
})
