import {
  CAR_LENGTH,
  CAR_TOP_SPEED,
  CAR_WIDTH,
  chaosCircuit,
  CIRCUIT_COUNTDOWN_MS,
  CIRCUIT_HALF_WIDTH,
  CIRCUIT_HEIGHT,
  CIRCUIT_LAPS,
  CIRCUIT_MAX_MS,
  CIRCUIT_WIDTH,
  draftOf,
  lapOf,
  stepCar,
  TRACK,
  trackHeading,
  type Car,
  type CarInput,
} from '../../../../packages/shared/src/minigames/chaos-circuit.ts'
import type { SnapshotOut } from '../../../../packages/shared/src/index.ts'
import { sfx, type ContinuousSound } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { placeName } from '../ui/standings.ts'
import { animate, countdownBeeps, countdownNumber, createBoard, createDirectionKeys, createPlayerStrip, mixColor } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'
import { Correction, InputTimeline } from './prediction.ts'
import { lerp, SnapshotBuffer, type Timed } from './snapshots.ts'

type State = SnapshotOut<typeof chaosCircuit.protocol>
type CarState = State['cars'][number]

// Everyone else is drawn this far behind the server's clock, between snapshots.
const INTERPOLATION_MS = 100

const GRASS = '#24452a'
const KERB = '#c9d4e2'
const ASPHALT = '#3a3f4a'
const CENTRE_LINE = '#5a6070'

const sameInput = (a: CarInput, b: CarInput): boolean => a.throttle === b.throttle && a.steer === b.steer

function lerpAngle(from: number, to: number, t: number): number {
  return from + Math.atan2(Math.sin(to - from), Math.cos(to - from)) * t
}

// A car going straight on for `seconds`.
const movedOn = (car: Car, seconds: number): Car => ({ ...car, x: car.x + car.vx * seconds, y: car.y + car.vy * seconds })

const carFrom = (state: CarState): Car => ({
  x: state.x,
  y: state.y,
  angle: state.angle,
  vx: state.vx,
  vy: state.vy,
  spin: state.spin,
  index: state.index,
  progress: state.progress,
})

// Chaos Circuit on the page. Its own car is predicted, as in Coin Rush, from the newest snapshot and every input since,
// so it answers the keys at once; crashes with other cars come from the server and are eased in. Everyone else is
// drawn a moment behind the snapshots.
// Drafting: the prediction takes the slipstream from where the other cars were in that snapshot (going on in a
// straight line), as the server takes it from where they are. The slipstream itself is not drawn: a car in one (the
// page's own, or anyone's as the server has it) shows streaks past it, and the banner says so for the page's own.
// Sounds: the countdown and GO, an engine that follows the car's speed, a crunch when it crashes into another car and
// a thud into the barrier, a chime each lap and a bell for the last, and a fanfare at the finish.
export default defineClientMinigame(chaosCircuit, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'mg-area')
  const hint = element('p', 'mg-hint', 'W/↑ accelerate · S/↓ brake and reverse · A/D or ←/→ steer · tuck in right behind a car to draft')
  ctx.root.append(element('div', 'mg-game', strip.element, banner, area, hint))
  const board = createBoard(area, CIRCUIT_WIDTH, CIRCUIT_HEIGHT)

  const snapshots = new SnapshotBuffer<State>()
  const keys = createDirectionKeys()
  const inputs = new InputTimeline<CarInput>({ throttle: 0, steer: 0 }, sameInput)
  const correction = new Correction(90, 140)
  let base: Timed<State> | undefined
  let startAt: number | undefined
  let over = false
  let lastFrame: number | undefined
  const beep = countdownBeeps()
  let wentGo = false
  let engine: ContinuousSound | undefined
  // What the last snapshot had of the page's own car, to hear what has changed.
  let heard: { lap: number; crashes: number; knocks: number; finished: boolean } | undefined
  const othersFinished = new Set<string>()

  const goAt = (): number | undefined => (startAt === undefined ? undefined : startAt + CIRCUIT_COUNTDOWN_MS)
  const mine = (snapshot: Timed<State> | undefined): CarState | undefined => snapshot?.state.cars.find((car) => car.id === ctx.me.id)

  const predictFrom = (snapshot: Timed<State>, now: number): Car | undefined => {
    const progress = mine(snapshot)
    if (!progress) return undefined
    const start = goAt()
    if (over || progress.finishedAt !== null || start === undefined) return carFrom(progress)
    // Everyone else as the snapshot had them, to go on from there as the prediction does.
    const others = othersOf(snapshot)
    let seconds = 0
    return inputs.predict(carFrom(progress), progress, now, (car, input, ms) => {
      const draft = draftOf(car, others.map((other) => movedOn(other, seconds + ms / 2000)))
      seconds += ms / 1000
      return stepCar(car, input, ms, undefined, draft)
    }, start, start + CIRCUIT_MAX_MS)
  }

  const othersOf = (snapshot: Timed<State>): Car[] => snapshot.state.cars.filter((car) => car.id !== ctx.me.id).map(carFrom)

  // Everyone's place now: those finished by when, then the rest by how far round.
  const placeOf = (cars: readonly CarState[], myProgress: number): number => {
    const me = cars.find((car) => car.id === ctx.me.id)
    if (!me) return 1
    const ahead = cars.filter((car) => {
      if (car.id === ctx.me.id) return false
      if (me.finishedAt !== null) return car.finishedAt !== null && car.finishedAt < me.finishedAt
      return car.finishedAt !== null || car.progress > myProgress
    })
    return ahead.length + 1
  }

  // ---------------------------------------------------------------- drawing

  const trackPath = (context: CanvasRenderingContext2D): void => {
    context.beginPath()
    TRACK.forEach((point, index) => (index === 0 ? context.moveTo(point.x, point.y) : context.lineTo(point.x, point.y)))
    context.closePath()
  }

  const drawTrack = (context: CanvasRenderingContext2D): void => {
    context.fillStyle = GRASS
    context.fillRect(0, 0, CIRCUIT_WIDTH, CIRCUIT_HEIGHT)
    context.lineJoin = 'round'
    trackPath(context)
    context.strokeStyle = KERB
    context.lineWidth = CIRCUIT_HALF_WIDTH * 2 + 10
    context.stroke()
    context.strokeStyle = ASPHALT
    context.lineWidth = CIRCUIT_HALF_WIDTH * 2
    context.stroke()
    context.setLineDash([16, 16])
    context.strokeStyle = CENTRE_LINE
    context.lineWidth = 2
    context.stroke()
    context.setLineDash([])
    // The start line: a chequered strip across the track.
    const heading = trackHeading(0)
    context.save()
    context.translate(TRACK[0].x, TRACK[0].y)
    context.rotate(heading)
    const square = 8
    for (let row = 0; row < 2; row += 1) {
      for (let across = -CIRCUIT_HALF_WIDTH; across < CIRCUIT_HALF_WIDTH; across += square) {
        context.fillStyle = (Math.round(across / square) + row) % 2 === 0 ? '#ffffff' : '#101010'
        context.fillRect(row * square - square, across, square, square)
      }
    }
    context.restore()
  }

  const drawCar = (context: CanvasRenderingContext2D, id: string, x: number, y: number, angle: number, isMe: boolean): void => {
    const color = ctx.colorOf(id)
    context.save()
    context.translate(x, y)
    context.rotate(angle)
    context.fillStyle = '#101010'
    for (const [wheelX, wheelY] of [[-10, -11], [8, -11], [-10, 7], [8, 7]]) context.fillRect(wheelX, wheelY, 7, 4)
    context.fillStyle = color
    context.fillRect(-CAR_LENGTH / 2, -CAR_WIDTH / 2, CAR_LENGTH, CAR_WIDTH)
    context.fillStyle = mixColor(color, '#000000', 0.5)
    context.fillRect(2, -CAR_WIDTH / 2 + 3, 7, CAR_WIDTH - 6)
    if (isMe) {
      context.strokeStyle = '#ffffff'
      context.lineWidth = 2
      context.strokeRect(-CAR_LENGTH / 2, -CAR_WIDTH / 2, CAR_LENGTH, CAR_WIDTH)
    }
    context.restore()
    context.fillStyle = '#ffffff'
    context.fillText(ctx.nameOf(id), x, y - 20)
  }

  // Streaks rushing back past a car in a slipstream: more of them, and brighter, the more it is helped.
  const drawDraftStreaks = (context: CanvasRenderingContext2D, x: number, y: number, angle: number, strength: number, now: number): void => {
    context.save()
    context.translate(x, y)
    context.rotate(angle)
    context.lineCap = 'round'
    context.lineWidth = 2
    context.strokeStyle = `rgb(255 255 255 / ${Math.round(25 + strength * 55)}%)`
    for (let line = 0; line < 7; line += 1) {
      const lane = ((line * 3) % 7 - 3) * 6
      const phase = (now / 240 + line * 0.31) % 1
      const front = CAR_LENGTH / 2 + 6 - phase * (CAR_LENGTH + 46)
      context.beginPath()
      context.moveTo(front, lane)
      context.lineTo(front - 8 - strength * 14, lane)
      context.stroke()
    }
    context.restore()
  }

  const bannerText = (now: number, me: CarState | undefined, myProgress: number, place: number, drafting: boolean): string => {
    const start = goAt()
    if (start === undefined) return 'Get ready…'
    if (now < start) return `Get ready… ${countdownNumber(start - now)}`
    if (me?.finishedAt !== null && me?.finishedAt !== undefined) {
      return `Finished ${placeName(place)} in ${((me.finishedAt - CIRCUIT_COUNTDOWN_MS) / 1000).toFixed(2)} s`
    }
    if (over) return 'Over!'
    const players = snapshots.newest?.state.cars.length ?? 1
    return `Lap ${lapOf(myProgress)} of ${CIRCUIT_LAPS}${players > 1 ? ` · ${placeName(place)}` : ''}${drafting ? ' · Drafting!' : ''}`
  }

  const stopAnimating = animate((frameTime) => {
    const frameMs = lastFrame === undefined ? 0 : Math.min(250, frameTime - lastFrame)
    lastFrame = frameTime
    const now = ctx.serverNow()
    const start = goAt()
    const newest = snapshots.newest
    const progress = mine(newest)

    if (!over && progress?.finishedAt === null) {
      const pushing = keys.direction()
      const input = { throttle: -pushing.y, steer: pushing.x }
      ctx.send('input', { seq: inputs.set(input, now), ...input })
    }

    let me: Car | undefined
    if (newest) {
      me = predictFrom(newest, now)
      if (base && base !== newest) correction.add(predictFrom(base, now), me)
      base = newest
      if (progress) inputs.forget(progress.seq)
    }
    correction.fade(frameMs)

    if (start !== undefined && now < start) beep(start - now)
    else if (start !== undefined && !wentGo) {
      wentGo = true
      if (now - start < 500) sfx.go()
    }
    if (start !== undefined && now >= start && !over && !engine) engine = sfx.engine()
    if (engine && me) engine.set(Math.hypot(me.vx, me.vy) / CAR_TOP_SPEED)

    const cars = newest?.state.cars ?? []
    const myProgress = me?.progress ?? progress?.progress ?? 0
    // How much slipstream the page's car is in (for the pictures): from the others as the newest snapshot had them,
    // gone on to now. A car that has finished, or the game being over, has none.
    const racing = start !== undefined && now >= start && !over && progress?.finishedAt === null
    const sinceSnapshot = newest ? Math.min(0.5, Math.max(0, (now - newest.serverTime) / 1000)) : 0
    const myDraft = racing && me && newest ? draftOf(me, othersOf(newest).map((other) => movedOn(other, sinceSnapshot))) : 0
    const text = bannerText(now, progress, myProgress, placeOf(cars, myProgress), myDraft > 0.15)
    if (banner.textContent !== text) banner.textContent = text

    const context = board.begin()
    drawTrack(context)
    context.font = '600 12px system-ui, sans-serif'
    context.textAlign = 'center'
    const around = snapshots.around(now - INTERPOLATION_MS)
    const drawnMe = me && correction.apply(me)
    if (around) {
      for (const car of around.after.state.cars) {
        if (car.id === ctx.me.id) continue
        const was = around.before.state.cars.find((candidate) => candidate.id === car.id) ?? car
        const x = lerp(was.x, car.x, around.t)
        const y = lerp(was.y, car.y, around.t)
        const angle = lerpAngle(was.angle, car.angle, around.t)
        drawCar(context, car.id, x, y, angle, false)
        // Someone in a slipstream (as the server has it) shows streaks too.
        if (car.draft > 0.1 && car.finishedAt === null) drawDraftStreaks(context, x, y, angle, car.draft, now)
      }
    }
    if (me && drawnMe) {
      drawCar(context, ctx.me.id, drawnMe.x, drawnMe.y, me.angle, true)
      if (myDraft > 0.05) drawDraftStreaks(context, drawnMe.x, drawnMe.y, me.angle, myDraft, now)
    }
  })

  return {
    snapshot(state, serverTime) {
      startAt ??= serverTime - state.elapsedMs
      if (!snapshots.add(state, serverTime, ctx.serverNow() - INTERPOLATION_MS)) return
      for (const car of state.cars) {
        strip.mark(car.id, car.finishedAt !== null ? '🏁' : `Lap ${lapOf(car.progress)}`)
        if (car.id !== ctx.me.id && car.finishedAt !== null && !othersFinished.has(car.id)) {
          othersFinished.add(car.id)
          sfx.otherDone()
        }
      }
      const me = state.cars.find((car) => car.id === ctx.me.id)
      if (!me) return
      const now = { lap: lapOf(me.progress), crashes: me.crashes, knocks: me.knocks, finished: me.finishedAt !== null }
      if (heard) {
        if (now.finished && !heard.finished) sfx.matchWon()
        else if (now.lap > heard.lap) {
          if (now.lap === CIRCUIT_LAPS) sfx.finalLap()
          else sfx.lap()
        }
        if (now.crashes > heard.crashes) sfx.crunch()
        else if (now.knocks > heard.knocks) sfx.barrier()
      }
      heard = now
    },
    finished() {
      engine?.stop()
      if (over) return
      const now = ctx.serverNow()
      const before = base && predictFrom(base, now)
      over = true
      correction.add(before, base && predictFrom(base, now))
    },
    destroy() {
      engine?.stop()
      stopAnimating()
      keys.destroy()
      board.destroy()
    },
  }
})
