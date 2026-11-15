import {
  COIN_RUSH_COIN_RADIUS,
  COIN_RUSH_DURATION_MS,
  COIN_RUSH_HEIGHT,
  COIN_RUSH_PLAYER_RADIUS,
  COIN_RUSH_WIDTH,
  coinRush,
  stepPlayer,
  touchesCoin,
  type Body,
  type Vector,
} from '../../../../packages/shared/src/minigames/coin-rush.ts'
import type { SnapshotOut } from '../../../../packages/shared/src/index.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, countdownBeeps, countdownNumber, createBoard, createDirectionKeys, createPlayerStrip } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'
import { Correction, InputTimeline } from './prediction.ts'
import { lerp, SnapshotBuffer, type Timed } from './snapshots.ts'

type State = SnapshotOut<typeof coinRush.protocol>
type Snapshot = Timed<State>
type Trail = Array<{ x: number; y: number; at: number }>

// How far behind the newest snapshot everyone else is drawn, so there is nearly always one on each side of the moment
// drawn to move smoothly between: two snapshots' worth at 20 a second.
const INTERPOLATION_MS = 100
// A coin the page's own player runs over is hidden at once, until the server has said whether they got it. If it
// is still there after this long, they did not, and it is shown again.
const TAKEN_MS = 600
// The last seconds tick.
const TICK_SECONDS = 5
// How long the marks a skater leaves on the ice last, and how long a "+1" floats up from a coin that was picked up.
const TRAIL_MS = 650
const POP_MS = 750
// Two players closer than this (centre to centre) are touching, and are not again until they are further apart than
// the second.
const TOUCHING = COIN_RUSH_PLAYER_RADIUS * 2 + 1
const PARTED = COIN_RUSH_PLAYER_RADIUS * 2 + 5
// How fast two players must come together for a bump at full volume.
const HARD_BUMP = 420

const ICE_LIGHT = '#eaf7fd'
const ICE_MID = '#d3ecf8'
const ICE_DEEP = '#b4daef'
const BOARDS = '#ffffff'
const BOARDS_SHADE = '#8cbfdc'
const INK = '#143049'

const sameDirection = (a: Vector, b: Vector): boolean => a.x === b.x && a.y === b.y

// Coin Rush on the page. It sends which way the keys push every frame (the protocol streams the newest), draws its
// own player where it predicts the server will have them, so they move the moment a key is pressed, and draws
// everyone else a moment behind the server's snapshots, smoothly between them. The arena is a sheet of ice: the player
// slides (the prediction has the same ice as the server, and the velocity comes in the snapshots), leaving a mark on
// the ice behind. Bumps between players are the server's: the page does not predict them, and the next snapshot (with
// the new velocity) takes over, eased in.
// Sounds: the countdown and GO, a coin the moment the page's own player runs over one, a quieter one when someone
// else's does (as they are seen to), a thump when two players knock together (louder for a harder knock), ticks in
// the last seconds, and a whistle at the end.
export default defineClientMinigame(coinRush, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'cr-area')
  ctx.root.append(element('div', 'cr', strip.element, banner, area))
  const board = createBoard(area, COIN_RUSH_WIDTH, COIN_RUSH_HEIGHT)

  const snapshots = new SnapshotBuffer<State>()
  const keys = createDirectionKeys()
  const inputs = new InputTimeline<Vector>({ x: 0, y: 0 }, sameDirection)
  // When play starts, by the server's clock (from the first snapshot), and whether it is over.
  let goAt: number | undefined
  let over = false
  // The snapshot the own player was last predicted from, and what is left of the corrections since, to ease away.
  let base: Snapshot | undefined
  const correction = new Correction(90, 170)
  // Coins the own player has run over, by id, and when.
  const taken = new Map<number, number>()
  // Where each coin the own player took was, and when, for the "+1".
  const pops: Array<{ x: number; y: number; at: number }> = []
  const trails = new Map<string, Trail>()
  // The pairs of players that are touching just now, by their ids.
  const touching = new Set<string>()
  let lastFrame: number | undefined
  const beep = countdownBeeps()
  let wentGo = false
  let lastTick = 0
  let whistled = false
  // The coins drawn last frame, by id: one gone since that the own player did not take, someone else did.
  let seenCoins: Set<number> | undefined

  // Where the own player is at `now` (by the server's clock), and how fast, from `snapshot`: where the server had them,
  // moved on by every input it had not applied yet. Once it is over, where the server finished them.
  const predictFrom = (snapshot: Snapshot, now: number): Body | undefined => {
    const progress = snapshot.state.players.find((player) => player.id === ctx.me.id)
    if (!progress) return undefined
    const body = { x: progress.x, y: progress.y, vx: progress.vx, vy: progress.vy }
    if (over || goAt === undefined) return body
    return inputs.predict(body, progress, now, stepPlayer, goAt, goAt + COIN_RUSH_DURATION_MS)
  }

  // Everyone at `time`: between the snapshots either side of it.
  const stateAt = (time: number): State | undefined => {
    const around = snapshots.around(time)
    if (!around) return undefined
    const { before, after, t } = around
    return {
      ...before.state,
      players: after.state.players.map((player) => {
        const was = before.state.players.find((candidate) => candidate.id === player.id) ?? player
        return {
          ...player,
          x: lerp(was.x, player.x, t),
          y: lerp(was.y, player.y, t),
          vx: lerp(was.vx, player.vx, t),
          vy: lerp(was.vy, player.vy, t),
        }
      }),
    }
  }

  const bannerText = (now: number): string => {
    if (goAt === undefined) return 'Get ready…'
    if (now < goAt) return `Get ready… ${countdownNumber(goAt - now)}`
    const left = goAt + COIN_RUSH_DURATION_MS - now
    return over || left <= 0 ? 'Time!' : `${Math.ceil(left / 1000)} s left`
  }

  const timeSounds = (now: number): void => {
    if (goAt === undefined) return
    if (now < goAt) {
      beep(goAt - now)
      return
    }
    if (!wentGo) {
      wentGo = true
      if (now - goAt < 500) sfx.go()
    }
    const left = goAt + COIN_RUSH_DURATION_MS - now
    if (left > 0 && !over) {
      const seconds = Math.ceil(left / 1000)
      if (seconds <= TICK_SECONDS && seconds !== lastTick) {
        lastTick = seconds
        sfx.tick()
      }
    } else if (!whistled) {
      whistled = true
      if (left > -1000) sfx.whistle()
    }
  }

  // ---------------------------------------------------------------- the rink

  // Plain ice (no rink markings), with a glare and scratches on it, and a border round it. Nothing moves, so it is the
  // same every frame.
  const drawRink = (context: CanvasRenderingContext2D): void => {
    const ice = context.createLinearGradient(0, 0, COIN_RUSH_WIDTH, COIN_RUSH_HEIGHT)
    ice.addColorStop(0, ICE_LIGHT)
    ice.addColorStop(0.5, ICE_MID)
    ice.addColorStop(1, ICE_DEEP)
    context.fillStyle = ice
    context.fillRect(0, 0, COIN_RUSH_WIDTH, COIN_RUSH_HEIGHT)
    // The glare of the lights on it.
    for (const [x, y, size] of [[210, 130, 190], [610, 350, 230]] as const) {
      const glare = context.createRadialGradient(x, y, 0, x, y, size)
      glare.addColorStop(0, 'rgb(255 255 255 / 55%)')
      glare.addColorStop(1, 'rgb(255 255 255 / 0%)')
      context.fillStyle = glare
      context.fillRect(x - size, y - size, size * 2, size * 2)
    }
    // Scratches in the ice: the same ones every frame.
    context.strokeStyle = 'rgb(255 255 255 / 75%)'
    context.lineWidth = 1.3
    context.lineCap = 'round'
    for (let scratch = 0; scratch < 44; scratch += 1) {
      const x = (scratch * 137.5) % COIN_RUSH_WIDTH
      const y = (scratch * 89.3 + 20) % COIN_RUSH_HEIGHT
      const length = 40 + ((scratch * 53) % 90)
      const angle = (((scratch * 47) % 100) / 100) * Math.PI - Math.PI / 2
      const bend = (((scratch * 29) % 21) - 10) * 0.9
      context.beginPath()
      context.moveTo(x, y)
      context.quadraticCurveTo(x + Math.cos(angle) * length * 0.5 - Math.sin(angle) * bend, y + Math.sin(angle) * length * 0.5 + Math.cos(angle) * bend, x + Math.cos(angle) * length, y + Math.sin(angle) * length)
      context.stroke()
    }
    // The border: white, with a blue shadow just inside.
    context.strokeStyle = BOARDS_SHADE
    context.lineWidth = 5
    context.strokeRect(12, 12, COIN_RUSH_WIDTH - 24, COIN_RUSH_HEIGHT - 24)
    context.strokeStyle = BOARDS
    context.lineWidth = 12
    context.strokeRect(5, 5, COIN_RUSH_WIDTH - 10, COIN_RUSH_HEIGHT - 10)
  }

  // A gold coin, spinning on its edge, bobbing a little on the ice, with a glow and a twinkle, so it can be seen from
  // anywhere on the rink. `seed` (the coin's id) keeps coins from all turning at once.
  const drawCoin = (context: CanvasRenderingContext2D, coin: { id: number; x: number; y: number }, now: number): void => {
    const r = COIN_RUSH_COIN_RADIUS
    const bob = Math.sin(now / 260 + coin.id) * 2
    const width = Math.max(0.24, Math.abs(Math.cos(now / 330 + coin.id * 1.3)))
    // The glow, and the shadow on the ice.
    const glow = context.createRadialGradient(coin.x, coin.y, r * 0.4, coin.x, coin.y, r * 2.6)
    glow.addColorStop(0, 'rgb(255 214 64 / 60%)')
    glow.addColorStop(1, 'rgb(255 214 64 / 0%)')
    context.fillStyle = glow
    context.beginPath()
    context.arc(coin.x, coin.y, r * 2.6, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = 'rgb(20 60 100 / 22%)'
    context.beginPath()
    context.ellipse(coin.x, coin.y + r + 6, r * (0.5 + 0.5 * width), r * 0.3, 0, 0, Math.PI * 2)
    context.fill()
    // The coin itself, squashed as it turns.
    context.save()
    context.translate(coin.x, coin.y + bob)
    context.scale(width, 1)
    context.fillStyle = '#9a6a00'
    context.beginPath()
    context.arc(0, 0, r, 0, Math.PI * 2)
    context.fill()
    const face = context.createRadialGradient(-r * 0.3, -r * 0.35, 1, 0, 0, r)
    face.addColorStop(0, '#fff6b0')
    face.addColorStop(0.55, '#ffd23a')
    face.addColorStop(1, '#e09a00')
    context.fillStyle = face
    context.beginPath()
    context.arc(0, 0, r - 2, 0, Math.PI * 2)
    context.fill()
    context.strokeStyle = '#b87800'
    context.lineWidth = 1.4
    context.beginPath()
    context.arc(0, 0, r - 5, 0, Math.PI * 2)
    context.stroke()
    context.fillStyle = '#9a6400'
    context.font = `800 ${Math.round(r * 1.15)}px system-ui, sans-serif`
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillText('$', 0, 1)
    context.textBaseline = 'alphabetic'
    context.restore()
    // The twinkle: a four-pointed star that comes and goes at the top right.
    const twinkle = Math.max(0, Math.sin(now / 430 + coin.id * 2.1)) ** 4
    if (twinkle > 0.05) {
      const size = r * (0.5 + twinkle * 0.7)
      const x = coin.x + r * 0.7
      const y = coin.y + bob - r * 0.8
      context.fillStyle = `rgb(255 255 255 / ${Math.round(twinkle * 95)}%)`
      context.beginPath()
      context.moveTo(x, y - size)
      context.quadraticCurveTo(x, y, x + size, y)
      context.quadraticCurveTo(x, y, x, y + size)
      context.quadraticCurveTo(x, y, x - size, y)
      context.quadraticCurveTo(x, y, x, y - size)
      context.fill()
    }
  }

  // A "+1" floating up from where a coin was taken, with a few gold sparks.
  const drawPop = (context: CanvasRenderingContext2D, pop: { x: number; y: number; at: number }, now: number): void => {
    const age = (now - pop.at) / POP_MS
    if (age < 0 || age >= 1) return
    context.fillStyle = `rgb(255 205 40 / ${Math.round((1 - age) * 100)}%)`
    for (let spark = 0; spark < 7; spark += 1) {
      const angle = (spark / 7) * Math.PI * 2
      const distance = 10 + age * 30
      context.beginPath()
      context.arc(pop.x + Math.cos(angle) * distance, pop.y + Math.sin(angle) * distance, 3 * (1 - age) + 0.5, 0, Math.PI * 2)
      context.fill()
    }
    context.font = '800 20px system-ui, sans-serif'
    context.textAlign = 'center'
    context.lineWidth = 4
    context.strokeStyle = `rgb(20 48 73 / ${Math.round((1 - age) * 100)}%)`
    context.fillStyle = `rgb(255 214 64 / ${Math.round((1 - age) * 100)}%)`
    context.strokeText('+1', pop.x, pop.y - 18 - age * 30)
    context.fillText('+1', pop.x, pop.y - 18 - age * 30)
  }

  // ---------------------------------------------------------------- the skaters

  // The marks a skater leaves: where they have been in the last TRAIL_MS, fading.
  const remember = (id: string, at: Vector, now: number): void => {
    let trail = trails.get(id)
    if (!trail) {
      trail = []
      trails.set(id, trail)
    }
    const last = trail[trail.length - 1]
    if (!last || Math.hypot(at.x - last.x, at.y - last.y) > 3) trail.push({ x: at.x, y: at.y, at: now })
    while (trail.length > 0 && now - trail[0].at > TRAIL_MS) trail.shift()
  }

  const drawTrail = (context: CanvasRenderingContext2D, id: string, now: number): void => {
    const trail = trails.get(id)
    if (!trail || trail.length < 2) return
    context.strokeStyle = ctx.colorOf(id)
    context.lineCap = 'round'
    for (let index = 1; index < trail.length; index += 1) {
      const age = Math.min(1, (now - trail[index].at) / TRAIL_MS)
      context.globalAlpha = 0.4 * (1 - age)
      context.lineWidth = 2 + 6 * (1 - age)
      context.beginPath()
      context.moveTo(trail[index - 1].x, trail[index - 1].y)
      context.lineTo(trail[index].x, trail[index].y)
      context.stroke()
    }
    context.globalAlpha = 1
  }

  // A skater: a disc in their colour with a shine on it, and a shadow on the ice. The page's own has a white ring.
  const drawPlayer = (context: CanvasRenderingContext2D, id: string, at: Vector, mine: boolean): void => {
    const r = COIN_RUSH_PLAYER_RADIUS
    context.fillStyle = 'rgb(20 60 100 / 25%)'
    context.beginPath()
    context.ellipse(at.x + 3, at.y + 6, r, r * 0.85, 0, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = ctx.colorOf(id)
    context.beginPath()
    context.arc(at.x, at.y, r, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = 'rgb(255 255 255 / 38%)'
    context.beginPath()
    context.ellipse(at.x - 5, at.y - 6, 7.5, 4.5, -0.6, 0, Math.PI * 2)
    context.fill()
    context.strokeStyle = INK
    context.lineWidth = mine ? 5 : 2.5
    context.beginPath()
    context.arc(at.x, at.y, r, 0, Math.PI * 2)
    context.stroke()
    if (mine) {
      context.strokeStyle = '#ffffff'
      context.lineWidth = 2.5
      context.stroke()
    }
    // The name: dark with a pale edge, so it reads on the ice.
    context.lineWidth = 4
    context.strokeStyle = 'rgb(255 255 255 / 85%)'
    context.strokeText(ctx.nameOf(id), at.x, at.y - r - 7)
    context.fillStyle = INK
    context.fillText(ctx.nameOf(id), at.x, at.y - r - 7)
  }

  // A thump for each pair that has just come together, louder for a harder knock and quieter if the page's own player
  // is not in it.
  const bumps = (bodies: ReadonlyArray<{ id: string } & Body>): void => {
    for (let first = 0; first < bodies.length; first += 1) {
      for (let second = first + 1; second < bodies.length; second += 1) {
        const a = bodies[first]
        const b = bodies[second]
        const key = `${a.id}|${b.id}`
        const apart = Math.hypot(a.x - b.x, a.y - b.y)
        if (apart > PARTED) touching.delete(key)
        else if (apart <= TOUCHING && !touching.has(key)) {
          touching.add(key)
          const force = Math.min(1, Math.hypot(a.vx - b.vx, a.vy - b.vy) / HARD_BUMP)
          sfx.bump(a.id === ctx.me.id || b.id === ctx.me.id ? force : force * 0.5)
        }
      }
    }
  }

  const stopAnimating = animate((frameTime) => {
    const frameMs = lastFrame === undefined ? 0 : Math.min(250, frameTime - lastFrame)
    lastFrame = frameTime
    const now = ctx.serverNow()

    if (!over) {
      const pushing = keys.direction()
      ctx.send('input', { seq: inputs.set(pushing, now), ...pushing })
    }

    // The own player: predicted from the newest snapshot, with what is left of the corrections.
    const newest = snapshots.newest
    let me: Body | undefined
    if (newest) {
      me = predictFrom(newest, now)
      if (base && base !== newest) correction.add(predictFrom(base, now), me)
      base = newest
      const progress = newest.state.players.find((player) => player.id === ctx.me.id)
      if (progress) inputs.forget(progress.seq)
    }
    correction.fade(frameMs)
    const eased = me && correction.apply(me)
    const drawnMe = eased && {
      x: Math.min(COIN_RUSH_WIDTH - COIN_RUSH_PLAYER_RADIUS, Math.max(COIN_RUSH_PLAYER_RADIUS, eased.x)),
      y: Math.min(COIN_RUSH_HEIGHT - COIN_RUSH_PLAYER_RADIUS, Math.max(COIN_RUSH_PLAYER_RADIUS, eased.y)),
    }

    const context = board.begin()
    drawRink(context)
    const text = bannerText(now)
    if (banner.textContent !== text) banner.textContent = text
    timeSounds(now)
    const state = stateAt(now - INTERPOLATION_MS)
    if (!state) return

    for (const [id, at] of taken) if (now - at > TAKEN_MS) taken.delete(id)
    while (pops.length > 0 && now - pops[0].at > POP_MS) pops.shift()
    const coinIds = new Set(state.coins.map((coin) => coin.id))
    if (seenCoins && !over) for (const id of seenCoins) if (!coinIds.has(id) && !taken.has(id)) sfx.otherCoin()
    seenCoins = coinIds
    const shown: State['coins'] = []
    for (const coin of state.coins) {
      if (taken.has(coin.id)) continue
      if (drawnMe && !over && touchesCoin(drawnMe, coin)) {
        taken.set(coin.id, now)
        pops.push({ x: coin.x, y: coin.y, at: now })
        sfx.coin()
        continue
      }
      shown.push(coin)
    }

    // What is on the ice, from the bottom: the marks skaters leave, the coins, the skaters, and the "+1"s.
    const others = state.players.filter((player) => player.id !== ctx.me.id)
    for (const player of others) remember(player.id, player, now)
    if (drawnMe && !over) remember(ctx.me.id, drawnMe, now)
    for (const id of trails.keys()) drawTrail(context, id, now)
    for (const coin of shown) drawCoin(context, coin, now)
    context.font = '600 14px system-ui, sans-serif'
    context.textAlign = 'center'
    for (const player of others) drawPlayer(context, player.id, player, false)
    if (drawnMe) drawPlayer(context, ctx.me.id, drawnMe, true)
    for (const pop of pops) drawPop(context, pop, now)

    // Knocks between skaters, as seen.
    if (goAt !== undefined && now >= goAt && !over) {
      const bodies = others.map((player) => ({ id: player.id, x: player.x, y: player.y, vx: player.vx, vy: player.vy }))
      if (drawnMe && me) bodies.push({ id: ctx.me.id, x: drawnMe.x, y: drawnMe.y, vx: me.vx, vy: me.vy })
      bumps(bodies)
    }
  })

  return {
    snapshot(state, serverTime) {
      snapshots.add(state, serverTime, ctx.serverNow() - INTERPOLATION_MS)
      // Play starts when the countdown ends: the time left says when, during the countdown and after it.
      if (goAt === undefined && state.timeLeftMs > 0) {
        goAt = serverTime + state.countdownMs + state.timeLeftMs - COIN_RUSH_DURATION_MS
      }
      for (const player of snapshots.newest!.state.players) strip.mark(player.id, String(player.score))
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
