import {
  DUCK_COUNTDOWN_MS,
  DUCK_DURATION_MS,
  DUCK_HEIGHT,
  DUCK_RADIUS,
  DUCK_REEDS,
  DUCK_SHOT_COOLDOWN_MS,
  DUCK_WIDTH,
  duckAt,
  duckHit,
  duckShoot,
  makeDucks,
  type Duck,
} from '../../../../packages/shared/src/minigames/duck-shoot.ts'
import type { SnapshotOut } from '../../../../packages/shared/src/index.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, countdownBeeps, countdownNumber, createBoard, createPlayerStrip } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'
import { lerp, SnapshotBuffer } from './snapshots.ts'

type State = SnapshotOut<typeof duckShoot.protocol>

// Everyone else's crosshair is drawn this far behind the server's clock, between snapshots.
const INTERPOLATION_MS = 100
// A duck the page's own player hits falls at once. If the server has not given it to anyone in this long, it missed
// after all, and the duck flies on.
const CLAIM_MS = 700
const FALL_SPEED = 520
const FLASH_MS = 120
const TICK_SECONDS = 5

const SKY = '#1d3557'
const HILL = '#16304a'
const REEDS = '#2f6b4c'
const REEDS_DARK = '#24533a'
const BODY = '#8b5a2b'
const HEAD = '#2f8f5b'
const BEAK = '#f5a524'
const WING = '#6b4220'

// Duck Shoot on the page. The ducks fly where they are now (worked out from the seed, as the server does), and a
// shot is sent with the time it was fired. A duck the page's player hits falls the moment they click; the server's
// say comes in the snapshots, and a duck someone else got first falls in their colour instead.
// Sounds: the countdown and GO, a shot (quieter for others'), a quack for every duck the player hits and a quieter
// one for others', ticks in the last seconds and a whistle at the end.
export default defineClientMinigame(duckShoot, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'mg-area')
  ctx.root.append(element('div', 'mg-game', strip.element, banner, area))
  const board = createBoard(area, DUCK_WIDTH, DUCK_HEIGHT)
  board.canvas.classList.add('is-hidden-cursor')

  const snapshots = new SnapshotBuffer<State>()
  let startAt: number | undefined
  let ducks: Duck[] = []
  let aim: { x: number; y: number } | undefined
  let lastShot = Number.NEGATIVE_INFINITY
  // Ducks the server says are hit: by whom and when. And those the page's player has hit that it has not yet said.
  const hits = new Map<number, { by: string; at: number }>()
  const claims = new Map<number, { at: number; claimedAt: number }>()
  const flashes: Array<{ x: number; y: number; at: number; color: string }> = []
  let over = false
  const beep = countdownBeeps()
  let wentGo = false
  let lastTick = 0
  let whistled = false

  const runTime = (): number | undefined => (startAt === undefined ? undefined : ctx.serverNow() - startAt)

  board.canvas.addEventListener('pointermove', (event) => {
    const [x, y] = board.toBoard(event.clientX, event.clientY)
    aim = { x, y }
    ctx.send('aim', { x, y })
  })
  board.canvas.addEventListener('pointerleave', () => {
    aim = undefined
  })
  board.canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    const [x, y] = board.toBoard(event.clientX, event.clientY)
    aim = { x, y }
    const run = runTime()
    const now = performance.now()
    if (run === undefined || over || run < DUCK_COUNTDOWN_MS || run > DUCK_COUNTDOWN_MS + DUCK_DURATION_MS) return
    if (now - lastShot < DUCK_SHOT_COOLDOWN_MS) return
    lastShot = now
    const at = Math.round(run)
    ctx.send('shoot', { x, y, at })
    sfx.gunshot()
    flashes.push({ x, y, at: now, color: '#ffffff' })
    const taken = new Set([...hits.keys(), ...claims.keys()])
    const duck = duckHit(ducks, taken, x, y, at)
    if (duck) {
      claims.set(duck.id, { at, claimedAt: now })
      sfx.quack()
    }
  })

  // ---------------------------------------------------------------- drawing

  // A duck: a body, a head and beak on the way it faces, and a wing that flaps. Upside down and falling once hit.
  const drawDuck = (context: CanvasRenderingContext2D, x: number, y: number, facing: number, flap: number, hitBy?: string): void => {
    const r = DUCK_RADIUS
    context.save()
    context.translate(x, y)
    context.scale(facing, hitBy ? -1 : 1)
    context.fillStyle = BODY
    context.beginPath()
    context.ellipse(0, 0, r * 1.25, r * 0.8, 0, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = HEAD
    context.beginPath()
    context.arc(r * 1.2, -r * 0.6, r * 0.55, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = BEAK
    context.beginPath()
    context.moveTo(r * 1.65, -r * 0.7)
    context.lineTo(r * 2.25, -r * 0.5)
    context.lineTo(r * 1.65, -r * 0.35)
    context.fill()
    context.fillStyle = WING
    context.beginPath()
    context.moveTo(-r * 0.6, -r * 0.1)
    context.lineTo(r * 0.5, -r * 0.1)
    context.lineTo(-r * 0.2, -r * 0.1 - r * 1.3 * flap)
    context.fill()
    context.restore()
    if (hitBy) {
      context.strokeStyle = ctx.colorOf(hitBy)
      context.lineWidth = 3
      context.beginPath()
      context.arc(x, y, r * 1.6, 0, Math.PI * 2)
      context.stroke()
    }
  }

  const drawCrosshair = (context: CanvasRenderingContext2D, x: number, y: number, color: string, size: number): void => {
    context.strokeStyle = color
    context.lineWidth = 2
    context.beginPath()
    context.arc(x, y, size, 0, Math.PI * 2)
    context.moveTo(x - size * 1.6, y)
    context.lineTo(x - size * 0.4, y)
    context.moveTo(x + size * 0.4, y)
    context.lineTo(x + size * 1.6, y)
    context.moveTo(x, y - size * 1.6)
    context.lineTo(x, y - size * 0.4)
    context.moveTo(x, y + size * 0.4)
    context.lineTo(x, y + size * 1.6)
    context.stroke()
  }

  const drawScenery = (context: CanvasRenderingContext2D): void => {
    context.fillStyle = SKY
    context.fillRect(0, 0, DUCK_WIDTH, DUCK_HEIGHT)
    context.fillStyle = HILL
    context.beginPath()
    context.moveTo(0, DUCK_REEDS)
    context.quadraticCurveTo(220, DUCK_REEDS - 150, 480, DUCK_REEDS - 40)
    context.quadraticCurveTo(720, DUCK_REEDS - 170, DUCK_WIDTH, DUCK_REEDS - 30)
    context.lineTo(DUCK_WIDTH, DUCK_REEDS)
    context.fill()
  }

  const drawReeds = (context: CanvasRenderingContext2D): void => {
    context.fillStyle = REEDS
    context.fillRect(0, DUCK_REEDS, DUCK_WIDTH, DUCK_HEIGHT - DUCK_REEDS)
    context.fillStyle = REEDS_DARK
    for (let x = 0; x < DUCK_WIDTH; x += 18) {
      const tall = 18 + ((x * 7) % 23)
      context.fillRect(x, DUCK_REEDS - tall, 5, tall + 4)
    }
  }

  const bannerText = (run: number | undefined, score: number): string => {
    if (run === undefined) return 'Get ready…'
    if (run < DUCK_COUNTDOWN_MS) return `Get ready… ${countdownNumber(DUCK_COUNTDOWN_MS - run)}`
    const left = DUCK_COUNTDOWN_MS + DUCK_DURATION_MS - run
    if (over || left <= 0) return `Time! ${score} duck${score === 1 ? '' : 's'}`
    return `${score} duck${score === 1 ? '' : 's'} · ${Math.ceil(left / 1000)} s left`
  }

  const timeSounds = (run: number): void => {
    if (run < DUCK_COUNTDOWN_MS) {
      beep(DUCK_COUNTDOWN_MS - run)
      return
    }
    if (!wentGo) {
      wentGo = true
      if (run - DUCK_COUNTDOWN_MS < 500) sfx.go()
    }
    const left = DUCK_COUNTDOWN_MS + DUCK_DURATION_MS - run
    const seconds = Math.ceil(left / 1000)
    if (left > 0 && !over && seconds <= TICK_SECONDS && seconds !== lastTick) {
      lastTick = seconds
      sfx.tick()
    } else if (left <= 0 && !whistled) {
      whistled = true
      if (left > -1000) sfx.whistle()
    }
  }

  const stopAnimating = animate((frameTime) => {
    const run = runTime()
    const now = performance.now()
    if (run !== undefined) timeSounds(run)
    for (const [id, claim] of claims) if (hits.has(id) || now - claim.claimedAt > CLAIM_MS) claims.delete(id)
    const newest = snapshots.newest?.state
    const myScore = newest?.players.find((player) => player.id === ctx.me.id)?.score ?? 0
    const text = bannerText(run, myScore)
    if (banner.textContent !== text) banner.textContent = text

    const context = board.begin()
    drawScenery(context)
    if (run !== undefined) {
      for (const duck of ducks) {
        if (duck.spawnAt > run) break
        const hit = hits.get(duck.id) ?? (claims.has(duck.id) ? { by: ctx.me.id, at: claims.get(duck.id)!.at } : undefined)
        if (hit) {
          // Falling from where it was hit.
          const from = duckAt(duck, hit.at)
          if (!from) continue
          const y = from.y + (FALL_SPEED * Math.max(0, run - hit.at)) / 1000
          if (y < DUCK_REEDS + 20) drawDuck(context, from.x, y, from.facing, 0.3, hit.by)
          continue
        }
        const place = duckAt(duck, run)
        if (place) drawDuck(context, place.x, place.y, place.facing, (Math.sin(frameTime / 70 + duck.id) + 1) / 2)
      }
    }
    drawReeds(context)

    for (let index = flashes.length - 1; index >= 0; index -= 1) {
      const flash = flashes[index]
      const age = (now - flash.at) / FLASH_MS
      if (age >= 1) {
        flashes.splice(index, 1)
        continue
      }
      context.globalAlpha = 1 - age
      context.fillStyle = flash.color
      context.beginPath()
      context.arc(flash.x, flash.y, 4 + age * 10, 0, Math.PI * 2)
      context.fill()
      context.globalAlpha = 1
    }

    // Everyone else's crosshair, then the page's own on top.
    const around = snapshots.around(ctx.serverNow() - INTERPOLATION_MS)
    if (around) {
      for (const player of around.after.state.players) {
        if (player.id === ctx.me.id || player.x < 0) continue
        const was = around.before.state.players.find((candidate) => candidate.id === player.id) ?? player
        context.globalAlpha = 0.7
        drawCrosshair(context, lerp(was.x, player.x, around.t), lerp(was.y, player.y, around.t), ctx.colorOf(player.id), 9)
        context.globalAlpha = 1
      }
    }
    if (aim) {
      const ready = now - lastShot >= DUCK_SHOT_COOLDOWN_MS
      drawCrosshair(context, aim.x, aim.y, ready ? '#ffffff' : '#8ea4bd', DUCK_RADIUS)
      context.fillStyle = ctx.colorOf(ctx.me.id)
      context.fillRect(aim.x - 2, aim.y - 2, 4, 4)
    }
  })

  return {
    message(message) {
      if (message.type !== 'shot' || message.data.playerId === ctx.me.id) return
      sfx.otherGunshot()
      flashes.push({ x: message.data.x, y: message.data.y, at: performance.now(), color: ctx.colorOf(message.data.playerId) })
    },
    snapshot(state, serverTime) {
      startAt ??= serverTime - state.elapsedMs
      if (ducks.length === 0) ducks = makeDucks(state.seed, ctx.players.length)
      snapshots.add(state, serverTime, ctx.serverNow() - INTERPOLATION_MS)
      for (const [duckId, by, at] of state.hits) {
        if (hits.has(duckId)) continue
        hits.set(duckId, { by, at })
        // The page's own player's hits were heard when they clicked; someone else's are heard now.
        if (by !== ctx.me.id) sfx.otherQuack()
        else if (!claims.has(duckId)) sfx.quack()
      }
      for (const player of state.players) strip.mark(player.id, String(player.score))
    },
    finished() {
      over = true
    },
    destroy() {
      stopAnimating()
      board.destroy()
    },
  }
})
