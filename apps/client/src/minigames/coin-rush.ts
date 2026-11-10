import {
  COIN_RUSH_COIN_RADIUS,
  COIN_RUSH_DURATION_MS,
  COIN_RUSH_HEIGHT,
  COIN_RUSH_PLAYER_RADIUS,
  COIN_RUSH_WIDTH,
  coinRush,
  stepPlayer,
  touchesCoin,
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

// How far behind the newest snapshot everyone else is drawn, so there is nearly always one on each side of the moment
// drawn to move smoothly between: two snapshots' worth at 20 a second.
const INTERPOLATION_MS = 100
// A coin the page's own player runs over is hidden at once, until the server has said whether they got it. If it
// is still there after this long, they did not, and it is shown again.
const TAKEN_MS = 600
// The last seconds tick.
const TICK_SECONDS = 5

const sameDirection = (a: Vector, b: Vector): boolean => a.x === b.x && a.y === b.y

// Coin Rush on the page. It sends which way the keys push every frame (the protocol streams the newest), draws its
// own player where it predicts the server will have them, so they move the moment a key is pressed, and draws
// everyone else a moment behind the server's snapshots, smoothly between them.
// Sounds: the countdown and GO, a coin the moment the page's own player runs over one, a quieter one when someone
// else's does (as they are seen to), ticks in the last seconds, and a whistle at the end.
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
  const correction = new Correction()
  // Coins the own player has run over, by id, and when.
  const taken = new Map<number, number>()
  let lastFrame: number | undefined
  const beep = countdownBeeps()
  let wentGo = false
  let lastTick = 0
  let whistled = false
  // The coins drawn last frame, by id: one gone since that the own player did not take, someone else did.
  let seenCoins: Set<number> | undefined

  // Where the own player is at `now` (by the server's clock), from `snapshot`: where the server had them, moved on by
  // every input it had not applied yet. Once it is over, where the server finished them.
  const predictFrom = (snapshot: Snapshot, now: number): Vector | undefined => {
    const progress = snapshot.state.players.find((player) => player.id === ctx.me.id)
    if (!progress) return undefined
    const position = { x: progress.x, y: progress.y }
    if (over || goAt === undefined) return position
    return inputs.predict(position, progress, now, stepPlayer, goAt, goAt + COIN_RUSH_DURATION_MS)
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
        return { ...player, x: lerp(was.x, player.x, t), y: lerp(was.y, player.y, t) }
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

  const drawPlayer = (context: CanvasRenderingContext2D, id: string, at: Vector, mine: boolean): void => {
    context.fillStyle = ctx.colorOf(id)
    context.strokeStyle = mine ? '#ffffff' : '#0b1a12'
    context.lineWidth = mine ? 4 : 2
    context.beginPath()
    context.arc(at.x, at.y, COIN_RUSH_PLAYER_RADIUS, 0, Math.PI * 2)
    context.fill()
    context.stroke()
    context.fillStyle = '#ffffff'
    context.fillText(ctx.nameOf(id), at.x, at.y - COIN_RUSH_PLAYER_RADIUS - 6)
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
    let me: Vector | undefined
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
    context.fillStyle = '#123524'
    context.fillRect(0, 0, COIN_RUSH_WIDTH, COIN_RUSH_HEIGHT)
    context.strokeStyle = '#2f6b4c'
    context.lineWidth = 4
    context.strokeRect(2, 2, COIN_RUSH_WIDTH - 4, COIN_RUSH_HEIGHT - 4)
    const text = bannerText(now)
    if (banner.textContent !== text) banner.textContent = text
    timeSounds(now)
    const state = stateAt(now - INTERPOLATION_MS)
    if (!state) return

    for (const [id, at] of taken) if (now - at > TAKEN_MS) taken.delete(id)
    const coinIds = new Set(state.coins.map((coin) => coin.id))
    if (seenCoins && !over) for (const id of seenCoins) if (!coinIds.has(id) && !taken.has(id)) sfx.otherCoin()
    seenCoins = coinIds
    for (const coin of state.coins) {
      if (taken.has(coin.id)) continue
      if (drawnMe && !over && touchesCoin(drawnMe, coin)) {
        taken.set(coin.id, now)
        sfx.coin()
        continue
      }
      context.fillStyle = '#f5c518'
      context.strokeStyle = '#a07800'
      context.lineWidth = 3
      context.beginPath()
      context.arc(coin.x, coin.y, COIN_RUSH_COIN_RADIUS, 0, Math.PI * 2)
      context.fill()
      context.stroke()
    }
    context.font = '600 14px system-ui, sans-serif'
    context.textAlign = 'center'
    for (const player of state.players) if (player.id !== ctx.me.id) drawPlayer(context, player.id, player, false)
    if (drawnMe) drawPlayer(context, ctx.me.id, drawnMe, true)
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
