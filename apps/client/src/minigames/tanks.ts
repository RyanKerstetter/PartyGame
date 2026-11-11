import {
  SHELL_BOUNCES,
  SHELL_RADIUS,
  stepShell,
  stepTank,
  TANK_COUNTDOWN_MS,
  TANK_HEIGHT,
  TANK_HP,
  TANK_MAX_MS,
  TANK_MAX_SHELLS,
  TANK_RELOAD_MS,
  TANK_WALLS,
  TANK_WIDTH,
  tanks,
  type Pose,
  type TankInput,
} from '../../../../packages/shared/src/minigames/tanks.ts'
import type { SnapshotOut } from '../../../../packages/shared/src/index.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import {
  animate,
  countdownBeeps,
  countdownNumber,
  createBoard,
  createDirectionKeys,
  createHeldKeys,
  createPlayerStrip,
  mixColor,
} from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'
import { Correction, InputTimeline } from './prediction.ts'
import { lerp, SnapshotBuffer, type Timed } from './snapshots.ts'

type State = SnapshotOut<typeof tanks.protocol>
type TankState = State['tanks'][number]
type Mark = { x: number; y: number; angle: number; at: number }

// Everyone else is drawn this far behind the server's clock, between snapshots.
const INTERPOLATION_MS = 100
const FLASH_MS = 140
const BLAST_MS = 900
// Tread marks: one every this far a tank goes, gone after this long, and no more than this many at once.
const MARK_EVERY = 9
const MARK_MS = 5_000
const MAX_MARKS = 900
// The floor's tiles.
const TILE = 80

const FLOOR = '#18212f'
const FLOOR_TILE = '#1b2536'
const FRAME = '#2c3d57'
const WALL_SIDE = '#2f4058'
const WALL_TOP = '#4a6080'
const WALL_EDGE = '#5d7699'
const TREAD = '#10151e'
const TREAD_LINE = '#2a3346'

const sameInput = (a: TankInput, b: TankInput): boolean => a.turn === b.turn && a.drive === b.drive

// The angle a fraction of the way from one to another, the short way round.
function lerpAngle(from: number, to: number, t: number): number {
  const turn = Math.atan2(Math.sin(to - from), Math.cos(to - from))
  return from + turn * t
}

// Tank Battle on the page. The page's own tank is predicted, as in Coin Rush, so it moves the moment a key is
// pressed; everyone else is drawn a moment behind the snapshots, and shells where they are now. Fire works only when
// the gun has reloaded (the bar under the page's own tank): a press before then does nothing, here or on the server.
// Sounds: the countdown and GO, a cannon for every shot (quieter for others'), a ping when a shell bounces, a clang on
// every hit, and an explosion when a tank is destroyed.
export default defineClientMinigame(tanks, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'mg-area')
  const hint = element('p', 'mg-hint', 'A/D turn · W/S drive · Space fires when the gun has reloaded')
  ctx.root.append(element('div', 'mg-game', strip.element, banner, area, hint))
  const board = createBoard(area, TANK_WIDTH, TANK_HEIGHT)

  const snapshots = new SnapshotBuffer<State>()
  const keys = createDirectionKeys()
  const inputs = new InputTimeline<TankInput>({ turn: 0, drive: 0 }, sameInput)
  const correction = new Correction()
  let base: Timed<State> | undefined
  let startAt: number | undefined
  let over = false
  let shots = 0
  let firedAt = Number.NEGATIVE_INFINITY
  let lastFrame: number | undefined
  const beep = countdownBeeps()
  let wentGo = false
  // What the last snapshot had, to hear what has changed: each tank's hits left, and each shell's bounces.
  const hpHeard = new Map<string, number>()
  const shellsHeard = new Map<number, number>()
  const flashes: Array<{ x: number; y: number; at: number }> = []
  const blasts: Array<{ x: number; y: number; at: number; color: string }> = []
  const marks: Mark[] = []
  const lastMark = new Map<string, { x: number; y: number }>()

  const goAt = (): number | undefined => (startAt === undefined ? undefined : startAt + TANK_COUNTDOWN_MS)
  const mine = (snapshot: Timed<State> | undefined): TankState | undefined =>
    snapshot?.state.tanks.find((tank) => tank.id === ctx.me.id)
  const myShellsFlying = (): number => {
    const index = ctx.players.findIndex((player) => player.id === ctx.me.id)
    return (snapshots.newest?.state.shells ?? []).filter((shell) => shell[5] === index).length
  }
  const reloaded = (): number => Math.min(1, (performance.now() - firedAt) / TANK_RELOAD_MS)

  const fireKeys = createHeldKeys(['Space'], () => {
    const me = mine(snapshots.newest)
    const start = goAt()
    if (over || !me || me.destroyedAt !== null || start === undefined || ctx.serverNow() < start) return
    // Not while the gun is reloading: the press is not kept for later.
    if (reloaded() < 1 || myShellsFlying() >= TANK_MAX_SHELLS) return
    firedAt = performance.now()
    shots += 1
    sfx.cannon()
  })

  // Where the page's own tank is at `now`, from a snapshot and every input since.
  const predictFrom = (snapshot: Timed<State>, now: number): Pose | undefined => {
    const progress = mine(snapshot)
    if (!progress) return undefined
    const pose = { x: progress.x, y: progress.y, angle: progress.angle }
    const start = goAt()
    if (over || progress.destroyedAt !== null || start === undefined) return pose
    return inputs.predict(pose, progress, now, stepTank, start, start + TANK_MAX_MS)
  }

  // ---------------------------------------------------------------- drawing

  const drawArena = (context: CanvasRenderingContext2D): void => {
    context.fillStyle = FLOOR
    context.fillRect(0, 0, TANK_WIDTH, TANK_HEIGHT)
    context.fillStyle = FLOOR_TILE
    for (let x = 0; x < TANK_WIDTH; x += TILE) {
      for (let y = 0; y < TANK_HEIGHT; y += TILE) if ((x + y) / TILE % 2 === 0) context.fillRect(x, y, TILE, TILE)
    }
    context.strokeStyle = FRAME
    context.lineWidth = 6
    context.strokeRect(3, 3, TANK_WIDTH - 6, TANK_HEIGHT - 6)
  }

  // A wall: a raised block, its top lighter than its sides.
  const drawWalls = (context: CanvasRenderingContext2D): void => {
    for (const wall of TANK_WALLS) {
      const width = wall.right - wall.left
      const height = wall.bottom - wall.top
      context.fillStyle = WALL_SIDE
      context.fillRect(wall.left, wall.top, width, height)
      context.fillStyle = WALL_TOP
      context.fillRect(wall.left + 4, wall.top + 3, width - 8, height - 8)
      context.strokeStyle = WALL_EDGE
      context.lineWidth = 2
      context.strokeRect(wall.left + 5, wall.top + 4, width - 10, height - 10)
    }
  }

  const drawMarks = (context: CanvasRenderingContext2D, now: number): void => {
    while (marks.length > 0 && now - marks[0].at > MARK_MS) marks.shift()
    for (const mark of marks) {
      context.globalAlpha = 0.35 * (1 - (now - mark.at) / MARK_MS)
      context.save()
      context.translate(mark.x, mark.y)
      context.rotate(mark.angle)
      context.fillStyle = '#05080d'
      context.fillRect(-3, -17, 6, 6)
      context.fillRect(-3, 11, 6, 6)
      context.restore()
    }
    context.globalAlpha = 1
  }

  // Leaves tread marks behind a tank as it goes.
  const markTrack = (id: string, pose: Pose, now: number): void => {
    const last = lastMark.get(id)
    if (last && Math.hypot(pose.x - last.x, pose.y - last.y) < MARK_EVERY) return
    lastMark.set(id, { x: pose.x, y: pose.y })
    if (!last) return
    marks.push({ x: pose.x, y: pose.y, angle: pose.angle, at: now })
    if (marks.length > MAX_MARKS) marks.shift()
  }

  const drawTank = (context: CanvasRenderingContext2D, pose: Pose, tank: TankState, isMe: boolean): void => {
    const color = ctx.colorOf(tank.id)
    const destroyed = tank.destroyedAt !== null
    const hull = destroyed ? '#2a2f38' : color
    const dark = destroyed ? '#1c2028' : mixColor(color, '#000000', 0.45)
    context.save()
    context.translate(pose.x, pose.y)
    context.rotate(pose.angle)
    // Treads, with their links across.
    for (const side of [-1, 1]) {
      const y = side < 0 ? -19 : 11
      context.fillStyle = TREAD
      context.fillRect(-21, y, 42, 8)
      context.fillStyle = TREAD_LINE
      for (let link = -18; link <= 18; link += 6) context.fillRect(link, y + 1, 2, 6)
    }
    // The hull, with a lighter deck, then the turret and gun.
    context.fillStyle = dark
    context.fillRect(-17, -12, 34, 24)
    context.fillStyle = hull
    context.fillRect(-15, -10, 30, 20)
    context.fillStyle = dark
    context.fillRect(4, -3, 24, 6)
    context.fillRect(25, -4, 5, 8)
    context.fillStyle = destroyed ? '#3a3f48' : mixColor(color, '#ffffff', 0.15)
    context.fillRect(-8, -8, 16, 16)
    context.strokeStyle = isMe && !destroyed ? '#ffffff' : dark
    context.lineWidth = 2
    context.strokeRect(-8, -8, 16, 16)
    context.restore()
    if (destroyed) {
      context.fillStyle = 'rgb(140 150 165 / 35%)'
      context.beginPath()
      context.arc(pose.x - 4, pose.y - 6, 9, 0, Math.PI * 2)
      context.arc(pose.x + 5, pose.y - 12, 7, 0, Math.PI * 2)
      context.fill()
      return
    }
    // Hits left, the name, and (for the page's own) how far the gun has reloaded.
    for (let pip = 0; pip < TANK_HP; pip += 1) {
      context.fillStyle = pip < tank.hp ? '#79dfb1' : '#3a4d68'
      context.fillRect(pose.x - 16 + pip * 11, pose.y - 32, 9, 4)
    }
    context.fillStyle = '#e8f4ff'
    context.fillText(ctx.nameOf(tank.id), pose.x, pose.y - 38)
    if (isMe) {
      const ready = reloaded()
      context.fillStyle = '#24344c'
      context.fillRect(pose.x - 16, pose.y + 26, 32, 4)
      context.fillStyle = ready >= 1 ? '#79dfb1' : '#f5c518'
      context.fillRect(pose.x - 16, pose.y + 26, 32 * ready, 4)
    }
  }

  const drawShell = (context: CanvasRenderingContext2D, x: number, y: number, vx: number, vy: number, color: string): void => {
    const speed = Math.hypot(vx, vy) || 1
    context.strokeStyle = mixColor(color, '#ffffff', 0.3)
    context.globalAlpha = 0.5
    context.lineWidth = 3
    context.beginPath()
    context.moveTo(x, y)
    context.lineTo(x - (vx / speed) * 16, y - (vy / speed) * 16)
    context.stroke()
    context.globalAlpha = 1
    context.fillStyle = '#ffffff'
    context.strokeStyle = color
    context.lineWidth = 2
    context.beginPath()
    context.arc(x, y, SHELL_RADIUS, 0, Math.PI * 2)
    context.fill()
    context.stroke()
  }

  const bannerText = (now: number): string => {
    const start = goAt()
    if (start === undefined) return 'Get ready…'
    if (now < start) return `Get ready… ${countdownNumber(start - now)}`
    if (over) return 'Over!'
    const left = (snapshots.newest?.state.tanks ?? []).filter((tank) => tank.destroyedAt === null).length
    const me = mine(snapshots.newest)
    if (me?.destroyedAt !== null && me?.destroyedAt !== undefined) return `You were destroyed! ${left} left`
    return `${left} tanks left`
  }

  const stopAnimating = animate((frameTime) => {
    const frameMs = lastFrame === undefined ? 0 : Math.min(250, frameTime - lastFrame)
    lastFrame = frameTime
    const now = ctx.serverNow()
    const real = performance.now()
    const start = goAt()
    const newest = snapshots.newest
    const progress = mine(newest)

    if (!over && progress?.destroyedAt === null) {
      const pushing = keys.direction()
      const input = { turn: pushing.x, drive: -pushing.y }
      ctx.send('input', { seq: inputs.set(input, now), ...input, shots })
    }

    // The page's own tank: predicted from the newest snapshot, with what is left of the corrections.
    let me: Pose | undefined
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
    const text = bannerText(now)
    if (banner.textContent !== text) banner.textContent = text

    // Everyone where they are drawn: others a moment behind, the page's own where it predicts.
    const around = snapshots.around(now - INTERPOLATION_MS)
    const drawn = around ? around.after.state.tanks.filter((tank) => tank.id !== ctx.me.id).map((tank) => {
      const was = around.before.state.tanks.find((candidate) => candidate.id === tank.id) ?? tank
      return { tank, pose: { x: lerp(was.x, tank.x, around.t), y: lerp(was.y, tank.y, around.t), angle: lerpAngle(was.angle, tank.angle, around.t) } }
    }) : []
    if (me && progress) drawn.push({ tank: progress, pose: { ...me, ...correction.apply(me) } })
    // Wrecks first, so the living drive over them.
    drawn.sort((a, b) => Number(a.tank.destroyedAt === null) - Number(b.tank.destroyedAt === null))
    for (const { tank, pose } of drawn) if (tank.destroyedAt === null) markTrack(tank.id, pose, real)

    const context = board.begin()
    drawArena(context)
    drawMarks(context, real)
    drawWalls(context)
    context.font = '600 12px system-ui, sans-serif'
    context.textAlign = 'center'
    for (const { tank, pose } of drawn) drawTank(context, pose, tank, tank.id === ctx.me.id)

    // Shells, where they are now.
    if (newest) {
      for (const [, x, y, vx, vy, owner, bounces] of newest.state.shells) {
        const shell = stepShell({ x, y, vx, vy, bounces }, Math.max(0, now - newest.serverTime))
        if (shell.bounces > SHELL_BOUNCES) continue
        const ownerId = ctx.players[owner]?.id
        drawShell(context, shell.x, shell.y, shell.vx, shell.vy, ownerId ? ctx.colorOf(ownerId) : '#ffffff')
      }
    }

    for (let index = flashes.length - 1; index >= 0; index -= 1) {
      const age = (real - flashes[index].at) / FLASH_MS
      if (age >= 1) {
        flashes.splice(index, 1)
        continue
      }
      context.fillStyle = `rgb(255 240 200 / ${Math.round((1 - age) * 90)}%)`
      context.beginPath()
      context.arc(flashes[index].x, flashes[index].y, 10 + age * 14, 0, Math.PI * 2)
      context.fill()
    }
    for (let index = blasts.length - 1; index >= 0; index -= 1) {
      const blast = blasts[index]
      const age = (real - blast.at) / BLAST_MS
      if (age >= 1) {
        blasts.splice(index, 1)
        continue
      }
      context.globalAlpha = 1 - age
      context.fillStyle = '#f76b15'
      context.beginPath()
      context.arc(blast.x, blast.y, 14 + age * 46, 0, Math.PI * 2)
      context.fill()
      context.fillStyle = '#f5c518'
      context.beginPath()
      context.arc(blast.x, blast.y, 8 + age * 22, 0, Math.PI * 2)
      context.fill()
      context.fillStyle = blast.color
      for (let bit = 0; bit < 8; bit += 1) {
        const angle = (bit / 8) * Math.PI * 2
        context.fillRect(blast.x + Math.cos(angle) * age * 70 - 3, blast.y + Math.sin(angle) * age * 70 - 3, 6, 6)
      }
      context.globalAlpha = 1
    }
  })

  return {
    snapshot(state, serverTime) {
      startAt ??= serverTime - state.elapsedMs
      if (!snapshots.add(state, serverTime, ctx.serverNow() - INTERPOLATION_MS)) return
      // What changed: hits and tanks destroyed, shots fired by others, and shells bouncing.
      for (const tank of state.tanks) {
        const before = hpHeard.get(tank.id)
        if (before !== undefined && tank.hp < before) {
          flashes.push({ x: tank.x, y: tank.y, at: performance.now() })
          if (tank.hp <= 0) {
            blasts.push({ x: tank.x, y: tank.y, at: performance.now(), color: ctx.colorOf(tank.id) })
            sfx.explosion()
          } else sfx.armorHit()
        }
        hpHeard.set(tank.id, tank.hp)
        strip.mark(tank.id, tank.destroyedAt === null ? `${tank.hp}/${TANK_HP}` : '✗')
      }
      const flying = new Set<number>()
      for (const [id, , , , , owner, bounces] of state.shells) {
        flying.add(id)
        const before = shellsHeard.get(id)
        if (before === undefined && ctx.players[owner]?.id !== ctx.me.id) sfx.otherCannon()
        else if (before !== undefined && bounces > before) sfx.ricochet()
        shellsHeard.set(id, bounces)
      }
      for (const id of shellsHeard.keys()) if (!flying.has(id)) shellsHeard.delete(id)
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
      fireKeys.destroy()
      board.destroy()
    },
  }
})
