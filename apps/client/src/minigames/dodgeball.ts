import {
  BALL_RADIUS,
  DODGE_COUNTDOWN_MS,
  DODGE_HEIGHT,
  DODGE_MAX_MS,
  DODGE_MIDDLE,
  DODGE_WIDTH,
  DODGER_RADIUS,
  dodgeball,
  stepDodger,
  type Team,
  type Vector,
} from '../../../../packages/shared/src/minigames/dodgeball.ts'
import type { SnapshotOut } from '../../../../packages/shared/src/index.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, countdownBeeps, countdownNumber, createBoard, createDirectionKeys, createHeldKeys, createPlayerStrip } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'
import { Correction, InputTimeline } from './prediction.ts'
import { lerp, SnapshotBuffer, type Timed } from './snapshots.ts'

type State = SnapshotOut<typeof dodgeball.protocol>
type Snapshot = Timed<State>
type Player = State['players'][number]

const INTERPOLATION_MS = 100
// How long a player who goes out is still seen, fading.
const OUT_FADE_MS = 900
// The last seconds tick.
const TICK_SECONDS = 5

const FLOOR = '#c9925a'
const FLOOR_LINE = 'rgb(120 72 34 / 35%)'
const TEAM_COLORS: readonly [string, string] = ['#ff8a3d', '#2ec4b6']
const BALL = '#e5484d'
const BALL_DEAD = '#a8423f'
const INK = '#1c1208'

const sameDirection = (a: Vector, b: Vector): boolean => a.x === b.x && a.y === b.y

// Dodgeball on the page. Its own player is predicted (as in Coin Rush: they move the moment a key is pressed), and
// everyone else and the balls are drawn a moment behind the snapshots, between them. A held ball is drawn in its
// holder's hand. Each player is a disc in their own colour; which team they are on is which side they are on.
// Sounds: the countdown and GO, a pick-up, a throw, a smack and a fall when someone is hit and out (louder for the page's
// own player), and ticks in the last seconds.
export default defineClientMinigame(dodgeball, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'mg-area')
  const hint = element('p', 'mg-hint', 'Move with WASD or the arrow keys. Run over a ball to pick it up; aim with the mouse and press Space (or click) to throw. Get hit and you are out.')
  ctx.root.append(element('div', 'mg-game', strip.element, banner, area, hint))
  const board = createBoard(area, DODGE_WIDTH, DODGE_HEIGHT)
  board.canvas.classList.add('is-crosshair')

  const snapshots = new SnapshotBuffer<State>()
  const keys = createDirectionKeys()
  const inputs = new InputTimeline<Vector>({ x: 0, y: 0 }, sameDirection)
  const correction = new Correction(80, 140)
  let base: Snapshot | undefined
  let startAt: number | undefined
  let over = false
  let lastFrame: number | undefined
  let aim: Vector = { x: DODGE_MIDDLE, y: DODGE_HEIGHT / 2 }
  let presses = 0
  let drawnMe: Vector | undefined
  const beep = countdownBeeps()
  let wentGo = false
  let lastTick = 0
  // What the newest snapshot said last time, to hear what has changed.
  let heard: State | undefined

  const goAt = (): number | undefined => (startAt === undefined ? undefined : startAt + DODGE_COUNTDOWN_MS)
  const mine = (snapshot: Snapshot | undefined): Player | undefined => snapshot?.state.players.find((player) => player.id === ctx.me.id)

  const predictFrom = (snapshot: Snapshot, now: number): Vector | undefined => {
    const progress = mine(snapshot)
    if (!progress) return undefined
    const position = { x: progress.x, y: progress.y }
    const start = goAt()
    if (over || progress.outAt !== null || start === undefined) return position
    const team = progress.team as Team
    return inputs.predict(position, progress, now, (at, direction, ms) => stepDodger(at, direction, ms, team), start, start + DODGE_MAX_MS)
  }

  const stateAt = (time: number): State | undefined => {
    const around = snapshots.around(time)
    if (!around) return undefined
    const { before, after, t } = around
    return {
      ...after.state,
      players: after.state.players.map((player) => {
        const was = before.state.players.find((candidate) => candidate.id === player.id) ?? player
        return { ...player, x: lerp(was.x, player.x, t), y: lerp(was.y, player.y, t) }
      }),
      balls: after.state.balls.map((ball) => {
        const was = before.state.balls.find((candidate) => candidate.id === ball.id) ?? ball
        // A ball that has just been thrown or picked up jumps: it is not slid there from where it was.
        const jumped = was.holder !== ball.holder
        return { ...ball, x: jumped ? ball.x : lerp(was.x, ball.x, t), y: jumped ? ball.y : lerp(was.y, ball.y, t) }
      }),
    }
  }

  // A press of Space or a click: a throw, if the player holds a ball (the server decides).
  const press = (): void => {
    const progress = mine(snapshots.newest)
    if (over || !progress || progress.outAt !== null || !drawnMe) return
    presses += 1
    ctx.send('press', { n: presses, angle: Math.atan2(aim.y - drawnMe.y, aim.x - drawnMe.x) })
  }
  const spaceKey = createHeldKeys(['Space'], () => press())
  board.canvas.addEventListener('pointermove', (event) => {
    const [x, y] = board.toBoard(event.clientX, event.clientY)
    aim = { x, y }
  })
  board.canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    const [x, y] = board.toBoard(event.clientX, event.clientY)
    aim = { x, y }
    if (event.button === 0) press()
  })

  // ---------------------------------------------------------------- sounds, from what has changed

  const listen = (state: State): void => {
    const before = heard
    heard = state
    if (!before || over) return
    for (const player of state.players) {
      const was = before.players.find((candidate) => candidate.id === player.id)
      if (!was) continue
      const isMe = player.id === ctx.me.id
      if (isMe && player.holding && !was.holding) sfx.grab()
      if (isMe && !player.holding && was.holding && player.outAt === null) sfx.launch()
      if (player.outAt !== null && was.outAt === null) {
        if (isMe) {
          sfx.punchHit()
          sfx.fall()
        } else {
          sfx.bump(0.45)
          sfx.otherFall()
        }
      }
    }
  }

  // ---------------------------------------------------------------- drawing

  const drawCourt = (context: CanvasRenderingContext2D): void => {
    context.fillStyle = FLOOR
    context.fillRect(0, 0, DODGE_WIDTH, DODGE_HEIGHT)
    // Floorboards.
    context.strokeStyle = FLOOR_LINE
    context.lineWidth = 1
    for (let y = 0; y < DODGE_HEIGHT; y += 30) {
      context.beginPath()
      context.moveTo(0, y)
      context.lineTo(DODGE_WIDTH, y)
      context.stroke()
      const offset = (y / 30) % 2 === 0 ? 0 : 90
      for (let x = offset; x < DODGE_WIDTH; x += 180) {
        context.beginPath()
        context.moveTo(x, y)
        context.lineTo(x, y + 30)
        context.stroke()
      }
    }
    // Each side faintly in its team's colour, the middle line, and the edge.
    context.globalAlpha = 0.14
    context.fillStyle = TEAM_COLORS[0]
    context.fillRect(0, 0, DODGE_MIDDLE, DODGE_HEIGHT)
    context.fillStyle = TEAM_COLORS[1]
    context.fillRect(DODGE_MIDDLE, 0, DODGE_MIDDLE, DODGE_HEIGHT)
    context.globalAlpha = 1
    context.fillStyle = '#ffffff'
    context.fillRect(DODGE_MIDDLE - 3, 0, 6, DODGE_HEIGHT)
    context.strokeStyle = '#ffffff'
    context.lineWidth = 6
    context.strokeRect(3, 3, DODGE_WIDTH - 6, DODGE_HEIGHT - 6)
  }

  const drawBall = (context: CanvasRenderingContext2D, at: Vector, live: boolean): void => {
    context.fillStyle = 'rgb(40 20 5 / 25%)'
    context.beginPath()
    context.ellipse(at.x + 2, at.y + 4, BALL_RADIUS, BALL_RADIUS * 0.7, 0, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = live ? BALL : BALL_DEAD
    context.beginPath()
    context.arc(at.x, at.y, BALL_RADIUS, 0, Math.PI * 2)
    context.fill()
    context.strokeStyle = 'rgb(255 255 255 / 55%)'
    context.lineWidth = 1.5
    context.beginPath()
    context.arc(at.x, at.y, BALL_RADIUS * 0.62, -Math.PI * 0.9, -Math.PI * 0.35)
    context.stroke()
    if (live) {
      // A live ball has a white edge: it can put someone out.
      context.strokeStyle = '#ffffff'
      context.lineWidth = 2
      context.beginPath()
      context.arc(at.x, at.y, BALL_RADIUS + 2, 0, Math.PI * 2)
      context.stroke()
    }
  }

  // A player: a disc in their colour (with a thin dark edge, and the page's own a white ring), and their name.
  const drawDodger = (context: CanvasRenderingContext2D, player: Player, at: Vector, isMe: boolean, fading: number): void => {
    if (fading >= 1) return
    context.save()
    context.globalAlpha = 1 - fading
    context.fillStyle = 'rgb(40 20 5 / 25%)'
    context.beginPath()
    context.ellipse(at.x + 3, at.y + 6, DODGER_RADIUS, DODGER_RADIUS * 0.8, 0, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = ctx.colorOf(player.id)
    context.beginPath()
    context.arc(at.x, at.y, DODGER_RADIUS, 0, Math.PI * 2)
    context.fill()
    context.strokeStyle = 'rgb(28 18 8 / 60%)'
    context.lineWidth = 1.5
    context.stroke()
    if (isMe) {
      context.strokeStyle = '#ffffff'
      context.lineWidth = 2
      context.beginPath()
      context.arc(at.x, at.y, DODGER_RADIUS + 4, 0, Math.PI * 2)
      context.stroke()
    }
    if (fading > 0) {
      context.strokeStyle = INK
      context.lineWidth = 4
      context.beginPath()
      context.moveTo(at.x - 10, at.y - 10)
      context.lineTo(at.x + 10, at.y + 10)
      context.moveTo(at.x + 10, at.y - 10)
      context.lineTo(at.x - 10, at.y + 10)
      context.stroke()
    }
    context.lineWidth = 4
    context.strokeStyle = 'rgb(255 255 255 / 85%)'
    context.strokeText(ctx.nameOf(player.id), at.x, at.y - DODGER_RADIUS - 8)
    context.fillStyle = INK
    context.fillText(ctx.nameOf(player.id), at.x, at.y - DODGER_RADIUS - 8)
    context.restore()
  }

  // The page's own player's aim, while they hold a ball: a dashed line to the pointer.
  const drawAim = (context: CanvasRenderingContext2D, from: Vector): void => {
    const angle = Math.atan2(aim.y - from.y, aim.x - from.x)
    context.save()
    context.strokeStyle = 'rgb(255 255 255 / 80%)'
    context.lineWidth = 2
    context.setLineDash([8, 7])
    context.beginPath()
    context.moveTo(from.x + Math.cos(angle) * (DODGER_RADIUS + 6), from.y + Math.sin(angle) * (DODGER_RADIUS + 6))
    context.lineTo(from.x + Math.cos(angle) * 140, from.y + Math.sin(angle) * 140)
    context.stroke()
    context.restore()
  }

  const bannerText = (now: number, state: State | undefined): string => {
    const start = goAt()
    if (start === undefined || !state) return 'Get ready…'
    if (now < start) return `Get ready… ${countdownNumber(start - now)}`
    const count = (team: Team): number => state.players.filter((player) => player.team === team && player.outAt === null).length
    const score = `Left ${count(0)} · Right ${count(1)}`
    if (over) return `Over! ${score}`
    const me = state.players.find((player) => player.id === ctx.me.id)
    const time = `${Math.max(0, Math.ceil((start + DODGE_MAX_MS - now) / 1000))} s`
    if (me?.outAt !== null && me !== undefined) return `You're out · ${score} · ${time}`
    return `${score} · ${time}`
  }

  const stopAnimating = animate((frameTime) => {
    const frameMs = lastFrame === undefined ? 0 : Math.min(250, frameTime - lastFrame)
    lastFrame = frameTime
    const now = ctx.serverNow()
    const start = goAt()
    const newest = snapshots.newest
    const progress = mine(newest)
    const iAmOut = progress !== undefined && progress.outAt !== null

    if (!over && !iAmOut) {
      const moving = keys.direction()
      ctx.send('input', { seq: inputs.set(moving, now), ...moving })
    }
    let me: Vector | undefined
    if (newest) {
      me = predictFrom(newest, now)
      if (base && base !== newest) correction.add(predictFrom(base, now), me)
      base = newest
      if (progress) inputs.forget(progress.seq)
    }
    correction.fade(frameMs)
    drawnMe = me && correction.apply(me)

    if (start !== undefined && now < start) beep(start - now)
    else if (start !== undefined && !wentGo) {
      wentGo = true
      if (now - start < 500) sfx.go()
    }
    if (start !== undefined && now >= start && !over) {
      const left = Math.ceil((start + DODGE_MAX_MS - now) / 1000)
      if (left <= TICK_SECONDS && left > 0 && left !== lastTick) {
        lastTick = left
        sfx.tick()
      }
    }
    const drawnAt = now - INTERPOLATION_MS
    const state = stateAt(drawnAt)
    const text = bannerText(now, newest?.state)
    if (banner.textContent !== text) banner.textContent = text

    const context = board.begin()
    drawCourt(context)
    if (!state) return
    context.font = '600 13px system-ui, sans-serif'
    context.textAlign = 'center'
    const startedAt = startAt ?? 0
    // Where each player is drawn: the page's own where it predicts them, everyone else a moment behind.
    const drawnAtFor = (player: Player): Vector => (player.id === ctx.me.id && drawnMe && player.outAt === null ? drawnMe : player)
    const holders = new Map(state.players.map((player) => [player.id, player]))
    for (const ball of state.balls) {
      if (ball.holder !== null) continue
      drawBall(context, ball, ball.live)
    }
    for (const player of state.players) {
      const fading = player.outAt === null ? 0 : (drawnAt - (startedAt + player.outAt)) / OUT_FADE_MS
      const at = drawnAtFor(player)
      drawDodger(context, player, at, player.id === ctx.me.id, Math.max(0, fading))
    }
    // Held balls, in their holders' hands (the page's own in its own player's, where it predicts them).
    for (const ball of state.balls) {
      if (ball.holder === null) continue
      const holder = holders.get(ball.holder)
      if (!holder || holder.outAt !== null) continue
      const at = drawnAtFor(holder)
      drawBall(context, { x: at.x + DODGER_RADIUS * 0.7, y: at.y + DODGER_RADIUS * 0.5 }, false)
    }
    if (drawnMe && progress && progress.outAt === null && progress.holding) drawAim(context, drawnMe)
  })

  return {
    snapshot(state, serverTime) {
      startAt ??= serverTime - state.elapsedMs
      if (!snapshots.add(state, serverTime, ctx.serverNow() - INTERPOLATION_MS)) return
      listen(state)
      for (const player of state.players) strip.mark(player.id, player.outAt === null ? (player.team === 0 ? '◀' : '▶') : '✗')
    },
    finished() {
      if (over) return
      const now = ctx.serverNow()
      const before = base && predictFrom(base, now)
      over = true
      correction.add(before, base && predictFrom(base, now))
    },
    destroy() {
      stopAnimating()
      keys.destroy()
      spaceKey.destroy()
      board.destroy()
    },
  }
})
