import {
  BUMPER_CENTER,
  BUMPER_COUNTDOWN_MS,
  BUMPER_KNOCK_MIN,
  BUMPER_MAX_MS,
  BUMPER_RADIUS,
  BUMPER_SIZE,
  BUMPER_START_RADIUS,
  bumperCars,
  stepBumperCar,
  type BumperCar,
  type Vector,
} from '../../../../packages/shared/src/minigames/bumper-cars.ts'
import type { SnapshotOut } from '../../../../packages/shared/src/index.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, countdownBeeps, countdownNumber, createBoard, createDirectionKeys, createPlayerStrip, mixColor } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'
import { Correction, InputTimeline } from './prediction.ts'
import { lerp, SnapshotBuffer, type Timed } from './snapshots.ts'

type State = SnapshotOut<typeof bumperCars.protocol>
type Snapshot = Timed<State>
type Player = State['players'][number]

// Everyone else is drawn this far behind the server's clock, between snapshots (see snapshots.ts).
const INTERPOLATION_MS = 100
// How long a car that goes off takes to sink out of sight, and how long the rings it leaves last.
const SINK_MS = 900
// How long the burst of a knock lasts, and the shake of the page's own car being knocked.
const BURST_MS = 380
const SHAKE_MS = 260
// Two cars closer than this (centre to centre) are touching, and are not again until they are further apart than
// the second.
const TOUCHING = BUMPER_RADIUS * 2 + 1
const PARTED = BUMPER_RADIUS * 2 + 6

const WATER_DEEP = '#0a2b4a'
const WATER = '#14507e'
const ICE = '#e9f7fd'
const ICE_SHADE = '#bfe2f3'
const ICE_EDGE = '#8cc2de'
const DANGER = '#ff6b6b'
const RUBBER = '#1d2633'
const INK = '#102030'

const sameDirection = (a: Vector, b: Vector): boolean => a.x === b.x && a.y === b.y

// Bumper Cars on the page. Its own car is predicted (the ice, as in Coin Rush: knocks come from the snapshots and are
// eased in), everyone else drawn a moment behind. A knock is drawn big (a burst where they met, and the page shakes if
// its own car was in it), and a car that goes off sinks with rings on the water.
// Sounds: the countdown and GO, a thump for each knock (louder for a harder one, quieter when it is not the page's own
// car), and a splash for each car that goes off (a bigger one for the page's own).
export default defineClientMinigame(bumperCars, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'mg-area')
  const hint = element('p', 'mg-hint', 'Drive with WASD or the arrow keys. Your car slides on the ice: ram the others into the water, and keep away from the edge. The ice shrinks.')
  ctx.root.append(element('div', 'mg-game', strip.element, banner, area, hint))
  const board = createBoard(area, BUMPER_SIZE, BUMPER_SIZE)

  const snapshots = new SnapshotBuffer<State>()
  const keys = createDirectionKeys()
  const inputs = new InputTimeline<Vector>({ x: 0, y: 0 }, sameDirection)
  const correction = new Correction(90, 220)
  let base: Snapshot | undefined
  let startAt: number | undefined
  let over = false
  let lastFrame: number | undefined
  const beep = countdownBeeps()
  let wentGo = false
  // The pairs touching now, the bursts being drawn, when the page's own car was last knocked (and how hard), and who
  // has been heard going in.
  const touching = new Set<string>()
  const bursts: Array<{ x: number; y: number; at: number; force: number }> = []
  let shake = { at: Number.NEGATIVE_INFINITY, force: 0 }
  const splashed = new Set<string>()

  const goAt = (): number | undefined => (startAt === undefined ? undefined : startAt + BUMPER_COUNTDOWN_MS)
  const outTime = (player: Player): number | undefined => (player.outAt === null || startAt === undefined ? undefined : startAt + player.outAt)
  const mine = (snapshot: Snapshot | undefined): Player | undefined => snapshot?.state.players.find((player) => player.id === ctx.me.id)

  // Where the own car is at `now`, and how fast: the server's car moved on by every input it has not applied yet.
  const predictFrom = (snapshot: Snapshot, now: number): BumperCar | undefined => {
    const progress = mine(snapshot)
    if (!progress) return undefined
    const car = { x: progress.x, y: progress.y, vx: progress.vx, vy: progress.vy }
    const start = goAt()
    if (over || progress.outAt !== null || start === undefined) return car
    return inputs.predict(car, progress, now, stepBumperCar, start, start + BUMPER_MAX_MS)
  }

  // Everyone at `time`, and the ice then: between the snapshots either side of it.
  const stateAt = (time: number): State | undefined => {
    const around = snapshots.around(time)
    if (!around) return undefined
    const { before, after, t } = around
    return {
      ...after.state,
      radius: lerp(before.state.radius, after.state.radius, t),
      players: after.state.players.map((player) => {
        const was = before.state.players.find((candidate) => candidate.id === player.id) ?? player
        return { ...player, x: lerp(was.x, player.x, t), y: lerp(was.y, player.y, t), vx: lerp(was.vx, player.vx, t), vy: lerp(was.vy, player.vy, t) }
      }),
    }
  }

  // ---------------------------------------------------------------- drawing

  const drawWater = (context: CanvasRenderingContext2D, now: number): void => {
    const water = context.createRadialGradient(BUMPER_CENTER, BUMPER_CENTER, 60, BUMPER_CENTER, BUMPER_CENTER, BUMPER_SIZE * 0.75)
    water.addColorStop(0, WATER)
    water.addColorStop(1, WATER_DEEP)
    context.fillStyle = water
    context.fillRect(0, 0, BUMPER_SIZE, BUMPER_SIZE)
    // Slow waves across it.
    context.strokeStyle = 'rgb(255 255 255 / 10%)'
    context.lineWidth = 2
    for (let row = 0; row < 14; row += 1) {
      const y = row * 54 + 20
      context.beginPath()
      for (let x = -20; x <= BUMPER_SIZE + 20; x += 20) {
        const wave = y + Math.sin(x / 46 + now / 900 + row) * 5
        if (x === -20) context.moveTo(x, wave)
        else context.lineTo(x, wave)
      }
      context.stroke()
    }
  }

  // The ice, `radius` across: a pale disc with a shaded rim, a few cracks, and its edge going red as it closes in.
  const drawIce = (context: CanvasRenderingContext2D, radius: number, now: number): void => {
    // Foam on the water round it.
    context.strokeStyle = 'rgb(255 255 255 / 30%)'
    context.lineWidth = 6
    context.beginPath()
    context.arc(BUMPER_CENTER, BUMPER_CENTER, radius + 6 + Math.sin(now / 300) * 2, 0, Math.PI * 2)
    context.stroke()
    const ice = context.createRadialGradient(BUMPER_CENTER - radius * 0.3, BUMPER_CENTER - radius * 0.3, radius * 0.1, BUMPER_CENTER, BUMPER_CENTER, radius)
    ice.addColorStop(0, '#ffffff')
    ice.addColorStop(0.7, ICE)
    ice.addColorStop(1, ICE_SHADE)
    context.fillStyle = ice
    context.beginPath()
    context.arc(BUMPER_CENTER, BUMPER_CENTER, radius, 0, Math.PI * 2)
    context.fill()
    // Cracks, out from the middle (inside the ice only).
    context.save()
    context.beginPath()
    context.arc(BUMPER_CENTER, BUMPER_CENTER, radius - 2, 0, Math.PI * 2)
    context.clip()
    context.strokeStyle = 'rgb(140 194 222 / 55%)'
    context.lineWidth = 1.5
    for (let crack = 0; crack < 9; crack += 1) {
      const angle = crack * 0.7 + 0.3
      context.beginPath()
      let x = BUMPER_CENTER + Math.cos(angle) * 40
      let y = BUMPER_CENTER + Math.sin(angle) * 40
      context.moveTo(x, y)
      for (let bend = 1; bend <= 6; bend += 1) {
        const turn = angle + (((crack * 7 + bend * 3) % 5) - 2) * 0.12
        x += Math.cos(turn) * 50
        y += Math.sin(turn) * 50
        context.lineTo(x, y)
      }
      context.stroke()
    }
    context.restore()
    // The edge: blue at first, redder the more it has closed in.
    const closed = 1 - radius / BUMPER_START_RADIUS
    context.strokeStyle = mixColor(ICE_EDGE, DANGER, Math.min(1, closed * 1.6))
    context.lineWidth = 5
    context.beginPath()
    context.arc(BUMPER_CENTER, BUMPER_CENTER, radius, 0, Math.PI * 2)
    context.stroke()
  }

  // Which way each car faces: the way it is sliding, turned towards gradually (a car barely moving keeps the way it
  // faced). They all start facing up.
  const headings = new Map<string, number>()
  const headingOf = (id: string, vx: number, vy: number): number => {
    const facing = headings.get(id) ?? -Math.PI / 2
    if (Math.hypot(vx, vy) < 30) return facing
    const wanted = Math.atan2(vy, vx)
    const turn = Math.atan2(Math.sin(wanted - facing), Math.cos(wanted - facing))
    const next = facing + turn * 0.25
    headings.set(id, next)
    return next
  }

  // A bumper car from above, facing `heading`: a thick black rubber bumper all round, a body in the player's colour,
  // a seat and the driver's head, and the pole up to the ceiling with a spark at its top. A shadow on the ice, and the
  // page's own with a white ring round it. `sinking` (0 to 1) takes it down into the water.
  const drawCar = (context: CanvasRenderingContext2D, id: string, at: Vector, heading: number, isMe: boolean, sinking: number, now: number): void => {
    if (sinking >= 1) return
    const scale = 1 - sinking * 0.6
    const length = BUMPER_RADIUS * 2.2 * scale
    const width = BUMPER_RADIUS * 1.8 * scale
    const color = ctx.colorOf(id)
    context.save()
    context.globalAlpha = 1 - sinking
    if (sinking === 0) {
      context.fillStyle = 'rgb(16 40 70 / 22%)'
      context.beginPath()
      context.ellipse(at.x + 3, at.y + 6, BUMPER_RADIUS, BUMPER_RADIUS * 0.85, 0, 0, Math.PI * 2)
      context.fill()
    }
    if (isMe && sinking === 0) {
      context.strokeStyle = '#ffffff'
      context.lineWidth = 3
      context.beginPath()
      context.arc(at.x, at.y, BUMPER_RADIUS + 5, 0, Math.PI * 2)
      context.stroke()
    }
    context.translate(at.x, at.y)
    context.rotate(heading)
    // The rubber bumper, then the body inside it, with a shine along one side.
    context.fillStyle = RUBBER
    context.beginPath()
    context.roundRect(-length / 2, -width / 2, length, width, width * 0.42)
    context.fill()
    context.fillStyle = color
    context.beginPath()
    context.roundRect(-length / 2 + 4 * scale, -width / 2 + 4 * scale, length - 8 * scale, width - 8 * scale, width * 0.32)
    context.fill()
    context.fillStyle = 'rgb(255 255 255 / 30%)'
    context.beginPath()
    context.roundRect(-length / 2 + 7 * scale, -width / 2 + 6 * scale, length - 18 * scale, 4 * scale, 2)
    context.fill()
    // The seat and the driver, a little behind the middle; the front is to the right.
    context.fillStyle = mixColor(color, '#000000', 0.45)
    context.beginPath()
    context.roundRect(-length * 0.32, -width * 0.26, length * 0.3, width * 0.52, 4)
    context.fill()
    context.fillStyle = '#f1c9a5'
    context.beginPath()
    context.arc(-length * 0.08, 0, width * 0.17, 0, Math.PI * 2)
    context.fill()
    // The pole at the back, and its spark.
    context.fillStyle = '#c8ced8'
    context.beginPath()
    context.arc(-length * 0.38, 0, 3 * scale, 0, Math.PI * 2)
    context.fill()
    if (sinking === 0) {
      context.fillStyle = Math.floor(now / 70) % 2 === 0 ? '#fff6a8' : '#7fd4ff'
      context.beginPath()
      context.arc(-length * 0.38, 0, 1.8, 0, Math.PI * 2)
      context.fill()
    }
    context.restore()
    if (sinking === 0) {
      context.lineWidth = 4
      context.strokeStyle = 'rgb(255 255 255 / 85%)'
      context.strokeText(ctx.nameOf(id), at.x, at.y - BUMPER_RADIUS - 10)
      context.fillStyle = INK
      context.fillText(ctx.nameOf(id), at.x, at.y - BUMPER_RADIUS - 10)
    }
  }

  // Rings spreading on the water where a car went off.
  const drawSplash = (context: CanvasRenderingContext2D, at: Vector, since: number): void => {
    const age = since / (SINK_MS * 1.6)
    if (age < 0 || age >= 1) return
    context.strokeStyle = `rgb(255 255 255 / ${Math.round((1 - age) * 80)}%)`
    for (const ring of [0, 0.3]) {
      const grown = age - ring
      if (grown <= 0) continue
      context.lineWidth = 3
      context.beginPath()
      context.arc(at.x, at.y, BUMPER_RADIUS + grown * 60, 0, Math.PI * 2)
      context.stroke()
    }
  }

  // The burst of a knock: spikes out from where they met, bigger for a harder one.
  const drawBurst = (context: CanvasRenderingContext2D, burst: { x: number; y: number; at: number; force: number }, now: number): void => {
    const age = (now - burst.at) / BURST_MS
    if (age < 0 || age >= 1) return
    const size = (16 + burst.force * 34) * (0.6 + age * 0.8)
    context.save()
    context.translate(burst.x, burst.y)
    context.globalAlpha = 1 - age
    context.fillStyle = '#ffe066'
    context.strokeStyle = '#ff8a3d'
    context.lineWidth = 3
    context.beginPath()
    for (let point = 0; point < 16; point += 1) {
      const angle = (point / 16) * Math.PI * 2
      const reach = point % 2 === 0 ? size : size * 0.45
      if (point === 0) context.moveTo(Math.cos(angle) * reach, Math.sin(angle) * reach)
      else context.lineTo(Math.cos(angle) * reach, Math.sin(angle) * reach)
    }
    context.closePath()
    context.fill()
    context.stroke()
    if (burst.force > 0.45) {
      context.fillStyle = '#7a1f00'
      context.font = `900 ${Math.round(12 + burst.force * 10)}px system-ui, sans-serif`
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.fillText(burst.force > 0.8 ? 'WHAM!' : 'BONK', 0, 1)
      context.textBaseline = 'alphabetic'
    }
    context.restore()
  }

  // A burst (and a thump, and for the page's own car a shake) for each pair that has just come together.
  const knocks = (cars: ReadonlyArray<{ id: string } & BumperCar>, now: number): void => {
    for (let first = 0; first < cars.length; first += 1) {
      for (let second = first + 1; second < cars.length; second += 1) {
        const a = cars[first]
        const b = cars[second]
        const key = `${a.id}|${b.id}`
        const apart = Math.hypot(a.x - b.x, a.y - b.y)
        if (apart > PARTED) touching.delete(key)
        else if (apart <= TOUCHING && !touching.has(key)) {
          touching.add(key)
          // How hard: the speed they part at, against a knock at the least (which already counts as a fair one).
          const force = Math.min(1, Math.hypot(a.vx - b.vx, a.vy - b.vy) / (BUMPER_KNOCK_MIN * 3))
          const isMine = a.id === ctx.me.id || b.id === ctx.me.id
          bursts.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, at: now, force })
          sfx.bump(isMine ? 0.5 + force * 0.5 : 0.25 + force * 0.3)
          if (isMine) shake = { at: now, force }
        }
      }
    }
  }

  const bannerText = (now: number, state: State | undefined, iAmOut: boolean): string => {
    const start = goAt()
    if (start === undefined) return 'Get ready…'
    if (now < start) return `Get ready… ${countdownNumber(start - now)}`
    if (over) return 'Over!'
    const left = state?.players.filter((player) => player.outAt === null).length ?? 0
    if (iAmOut) return `You went off the ice! ${left} still on it`
    if (ctx.players.length <= 1) return `${Math.floor((now - start) / 1000)} s on the ice`
    return `${left} on the ice`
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
      const pushing = keys.direction()
      ctx.send('input', { seq: inputs.set(pushing, now), ...pushing })
    }

    let me: BumperCar | undefined
    if (newest) {
      me = predictFrom(newest, now)
      if (base && base !== newest) correction.add(predictFrom(base, now), me)
      base = newest
      if (progress) inputs.forget(progress.seq)
    }
    correction.fade(frameMs)
    const drawnMe = me && correction.apply(me)

    if (start !== undefined && now < start) beep(start - now)
    else if (start !== undefined && !wentGo) {
      wentGo = true
      if (now - start < 500) sfx.go()
    }

    const drawnAt = now - INTERPOLATION_MS
    const state = stateAt(drawnAt)
    const text = bannerText(now, snapshots.newest?.state, iAmOut)
    if (banner.textContent !== text) banner.textContent = text

    const context = board.begin()
    // The page shakes for a moment when its own car is knocked.
    const shaking = Math.max(0, 1 - (frameTime - shake.at) / SHAKE_MS)
    if (shaking > 0) context.translate((Math.random() - 0.5) * 14 * shake.force * shaking, (Math.random() - 0.5) * 14 * shake.force * shaking)
    drawWater(context, now)
    drawIce(context, state?.radius ?? newest?.state.radius ?? BUMPER_START_RADIUS, now)
    if (!state) return
    context.font = '600 13px system-ui, sans-serif'
    context.textAlign = 'center'

    const others = state.players.filter((player) => player.id !== ctx.me.id)
    // Rings where cars went off (and a splash as each is seen to).
    for (const player of state.players) {
      const went = outTime(player)
      if (went === undefined) continue
      const seen = player.id === ctx.me.id ? now : drawnAt
      if (!splashed.has(player.id) && seen >= went) {
        splashed.add(player.id)
        if (player.id === ctx.me.id) sfx.fall()
        sfx.splash()
      }
      drawSplash(context, player, seen - went)
    }
    for (const player of others) {
      const went = outTime(player)
      drawCar(context, player.id, player, headingOf(player.id, player.vx, player.vy), false, went === undefined ? 0 : Math.max(0, (drawnAt - went) / SINK_MS), frameTime)
    }
    if (progress) {
      const went = outTime(progress)
      const at = went === undefined && drawnMe ? drawnMe : (state.players.find((player) => player.id === ctx.me.id) ?? progress)
      const heading = me && went === undefined ? headingOf(ctx.me.id, me.vx, me.vy) : headings.get(ctx.me.id) ?? -Math.PI / 2
      drawCar(context, ctx.me.id, at, heading, true, went === undefined ? 0 : Math.max(0, (now - went) / SINK_MS), frameTime)
    }

    // Knocks, as seen, between cars still on the ice.
    if (start !== undefined && now >= start && !over) {
      const cars = others.filter((player) => player.outAt === null).map((player) => ({ id: player.id, x: player.x, y: player.y, vx: player.vx, vy: player.vy }))
      if (drawnMe && me && !iAmOut) cars.push({ id: ctx.me.id, x: drawnMe.x, y: drawnMe.y, vx: me.vx, vy: me.vy })
      knocks(cars, frameTime)
    }
    while (bursts.length > 0 && frameTime - bursts[0].at > BURST_MS) bursts.shift()
    for (const burst of bursts) drawBurst(context, burst, frameTime)
  })

  return {
    snapshot(state, serverTime) {
      startAt ??= serverTime - state.elapsedMs
      snapshots.add(state, serverTime, ctx.serverNow() - INTERPOLATION_MS)
      for (const player of state.players) strip.mark(player.id, player.outAt === null ? '' : '✗')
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
      board.destroy()
      keys.destroy()
    },
  }
})
