import {
  CRUMBLE_COLUMNS,
  CRUMBLE_COUNTDOWN_MS,
  CRUMBLE_FALL_MS,
  CRUMBLE_HEIGHT,
  CRUMBLE_MAX_MS,
  CRUMBLE_PLAYER_RADIUS,
  CRUMBLE_TILE,
  CRUMBLE_TILES,
  CRUMBLE_WIDTH,
  crumble,
  footTiles,
  stepCrumble,
  type Vector,
} from '../../../../packages/shared/src/minigames/crumble.ts'
import type { SnapshotOut } from '../../../../packages/shared/src/index.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, countdownBeeps, countdownNumber, createBoard, createDirectionKeys, createPlayerStrip } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'
import { Correction, InputTimeline } from './prediction.ts'
import { lerp, SnapshotBuffer, type Timed } from './snapshots.ts'

type State = SnapshotOut<typeof crumble.protocol>
type Player = State['players'][number]

// Everyone else is drawn this far behind the server's clock, between snapshots (see snapshots.ts).
const INTERPOLATION_MS = 100
// The page's own moves reach the server this long after they are made, on top of half the round trip: a wait for the
// input stream's next send and for the server's next tick.
const INPUT_DELAY_MS = 20
// A tile the page's own player steps on is shown crumbling at once. If the server has not said it is within this
// long, the prediction was wrong (it rarely is) and the tile is shown whole again.
const GUESS_MS = 1_000
// How long a fallen tile, and a player who falls, take to drop out of sight.
const TILE_DROP_MS = 250
const PLAYER_FALL_MS = 700
// The tile holding the page's own player up (of those under its foot) warns it with a tick when this much of its time
// has gone.
const WARN_AT = 0.7

const BACKGROUND = '#070b14'
const TILE_WHOLE = [78, 96, 138] as const
const TILE_CRUMBLING = [190, 92, 56] as const

const sameDirection = (a: Vector, b: Vector): boolean => a.x === b.x && a.y === b.y

// Crumble on the page. Its own player is predicted, as in Coin Rush, so it moves the moment a key is pressed, and
// everyone else is drawn a moment behind the snapshots. The floor is drawn as it will be when the server catches up
// with this page's moves (see `floorTime`), so a hole drawn under the player is one the server will find there.
// Sounds: the countdown and GO, a soft step on each new tile, a tick when the tile underfoot is about to go, and a
// fall (louder for the page's own player).
export default defineClientMinigame(crumble, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'cb-area')
  ctx.root.append(element('div', 'cb', strip.element, banner, area))
  const board = createBoard(area, CRUMBLE_WIDTH, CRUMBLE_HEIGHT)

  const snapshots = new SnapshotBuffer<State>()
  const keys = createDirectionKeys()
  const inputs = new InputTimeline<Vector>({ x: 0, y: 0 }, sameDirection)
  const correction = new Correction()
  // The snapshot the own player was last predicted from.
  let base: Timed<State> | undefined
  // When the run started, by the server's clock (from the first snapshot), and whether it is over.
  let startAt: number | undefined
  let over = false
  // The floor, from the newest snapshot: which tiles have fallen, and when each crumbling one falls (server's clock).
  let fallen = ''
  const fallsAt = new Map<number, number>()
  // Tiles the own player has stepped on that the server has not yet said are crumbling: when it will have stepped on
  // each, by the page's reckoning.
  const guesses = new Map<number, number>()
  let lastFrame: number | undefined
  const beep = countdownBeeps()
  let wentGo = false
  let warnedTile: number | undefined
  const fallHeard = new Set<string>()

  const goAt = (): number | undefined => startAt === undefined ? undefined : startAt + CRUMBLE_COUNTDOWN_MS
  const fellAtTime = (player: Player): number | undefined =>
    player.fellAt === null || startAt === undefined ? undefined : startAt + player.fellAt
  const mine = (snapshot: Timed<State> | undefined): Player | undefined =>
    snapshot?.state.players.find((player) => player.id === ctx.me.id)

  // Where the own player is at `now`, from `snapshot`: where the server had them, moved on by every input it had not
  // applied yet. Once they have fallen, or it is over, where the server has them.
  const predictFrom = (snapshot: Timed<State>, now: number): Vector | undefined => {
    const progress = mine(snapshot)
    if (!progress) return undefined
    const position = { x: progress.x, y: progress.y }
    const start = goAt()
    if (over || progress.fellAt !== null || start === undefined) return position
    return inputs.predict(position, progress, now, stepCrumble, start, start + CRUMBLE_MAX_MS)
  }

  // When a tile falls, by the server's clock: -Infinity for one that fell before this page heard, undefined for one
  // nobody has stepped on.
  const tileFallsAt = (tile: number): number | undefined => {
    const known = fallsAt.get(tile)
    if (known !== undefined) return known
    if (fallen[tile] === '1') return Number.NEGATIVE_INFINITY
    const guessed = guesses.get(tile)
    return guessed === undefined ? undefined : guessed + CRUMBLE_FALL_MS
  }

  const othersAt = (time: number): Player[] => {
    const around = snapshots.around(time)
    if (!around) return []
    const { before, after, t } = around
    return after.state.players.filter((player) => player.id !== ctx.me.id).map((player) => {
      const was = before.state.players.find((candidate) => candidate.id === player.id) ?? player
      return { ...player, x: lerp(was.x, player.x, t), y: lerp(was.y, player.y, t) }
    })
  }

  const drawTile = (context: CanvasRenderingContext2D, tile: number, floorTime: number): void => {
    const dropsAt = tileFallsAt(tile)
    let inset = 2
    let color = `rgb(${TILE_WHOLE.join(',')})`
    let shake = 0
    if (dropsAt !== undefined) {
      if (floorTime >= dropsAt) {
        // Fallen: it drops out of sight, then there is nothing there.
        const dropped = (floorTime - dropsAt) / TILE_DROP_MS
        if (dropped >= 1) return
        inset = 2 + (CRUMBLE_TILE / 2 - 2) * dropped
        color = `rgba(${TILE_CRUMBLING.join(',')}, ${1 - dropped})`
      } else {
        // Crumbling: it reddens, shrinks a little, and shakes near the end.
        const gone = Math.min(1, Math.max(0, 1 - (dropsAt - floorTime) / CRUMBLE_FALL_MS))
        color = `rgb(${TILE_WHOLE.map((whole, index) => Math.round(lerp(whole, TILE_CRUMBLING[index], gone))).join(',')})`
        inset = 2 + gone * 3
        shake = gone > WARN_AT ? (Math.random() - 0.5) * 2 : 0
      }
    }
    const x = (tile % CRUMBLE_COLUMNS) * CRUMBLE_TILE + inset + shake
    const y = Math.floor(tile / CRUMBLE_COLUMNS) * CRUMBLE_TILE + inset
    const size = CRUMBLE_TILE - inset * 2
    context.fillStyle = color
    context.fillRect(x, y, size, size)
  }

  // A player, shrinking and fading away as they fall (`falling` from 0 to 1).
  const drawPlayer = (context: CanvasRenderingContext2D, id: string, at: Vector, isMe: boolean, falling: number): void => {
    if (falling >= 1) return
    const scale = 1 - falling
    context.globalAlpha = scale
    context.fillStyle = ctx.colorOf(id)
    context.strokeStyle = isMe ? '#ffffff' : '#0b1220'
    context.lineWidth = isMe ? 3 : 2
    context.beginPath()
    context.arc(at.x, at.y, Math.max(0.5, CRUMBLE_PLAYER_RADIUS * scale), 0, Math.PI * 2)
    context.fill()
    context.stroke()
    if (falling === 0) {
      context.fillStyle = '#ffffff'
      context.fillText(ctx.nameOf(id), at.x, at.y - CRUMBLE_PLAYER_RADIUS - 6)
    }
    context.globalAlpha = 1
  }

  const bannerText = (now: number, newest: Timed<State> | undefined, iFell: boolean): string => {
    const start = goAt()
    if (start === undefined) return 'Get ready…'
    if (now < start) return `Get ready… ${countdownNumber(start - now)}`
    if (over) return 'Over!'
    const players = newest?.state.players ?? []
    const left = players.filter((player) => player.fellAt === null).length
    if (iFell) return left > 0 ? `You fell! ${left} still standing` : 'You fell!'
    if (players.length <= 1) return `${Math.floor((now - start) / 1000)} s and still standing`
    return `${left} still standing`
  }

  const stopAnimating = animate((frameTime) => {
    const frameMs = lastFrame === undefined ? 0 : Math.min(250, frameTime - lastFrame)
    lastFrame = frameTime
    const now = ctx.serverNow()
    const start = goAt()
    const newest = snapshots.newest
    const progress = mine(newest)
    const iFell = progress !== undefined && progress.fellAt !== null
    const playing = start !== undefined && now >= start && !over && !iFell

    if (!over && !iFell) {
      const pushing = keys.direction()
      ctx.send('input', { seq: inputs.set(pushing, now), ...pushing })
    }

    // The own player: predicted from the newest snapshot, with what is left of the corrections.
    let me: Vector | undefined
    if (newest) {
      me = predictFrom(newest, now)
      if (base && base !== newest) correction.add(predictFrom(base, now), me)
      base = newest
      if (progress) inputs.forget(progress.seq)
    }
    correction.fade(frameMs)
    const drawnMe = me && correction.apply(me)

    // The own player is drawn where the server will have them once it has their moves, about this far ahead of its
    // clock, so the floor is drawn as it will be then too.
    const floorTime = now + ctx.rttMs() / 2 + INPUT_DELAY_MS
    for (const [tile, at] of guesses) if (now - at > GUESS_MS) guesses.delete(tile)
    if (playing && me) {
      // Every tile under the foot is stepped on, and the one that holds the player up longest is the one to warn about.
      let holdingUp: number | undefined
      let stepped = false
      for (const tile of footTiles(me)) {
        if (tileFallsAt(tile) === undefined) {
          guesses.set(tile, floorTime)
          stepped = true
        }
        if (holdingUp === undefined || tileFallsAt(tile)! > tileFallsAt(holdingUp)!) holdingUp = tile
      }
      if (stepped) sfx.step()
      const dropsAt = holdingUp === undefined ? undefined : tileFallsAt(holdingUp)
      if (holdingUp !== undefined && dropsAt !== undefined && holdingUp !== warnedTile && floorTime < dropsAt && floorTime >= dropsAt - CRUMBLE_FALL_MS * (1 - WARN_AT)) {
        warnedTile = holdingUp
        sfx.tick()
      }
    }

    // Sounds as things happen: the countdown, GO, and falls.
    if (start !== undefined && now < start) beep(start - now)
    else if (start !== undefined && !wentGo) {
      wentGo = true
      if (now - start < 500) sfx.go()
    }
    const drawnAt = now - INTERPOLATION_MS
    const others = othersAt(drawnAt)
    for (const player of others) {
      const fell = fellAtTime(player)
      if (fell !== undefined && drawnAt >= fell && !fallHeard.has(player.id)) {
        fallHeard.add(player.id)
        sfx.otherFall()
      }
    }
    if (iFell && !fallHeard.has(ctx.me.id)) {
      fallHeard.add(ctx.me.id)
      sfx.fall()
    }

    const text = bannerText(now, newest, iFell)
    if (banner.textContent !== text) banner.textContent = text

    const context = board.begin()
    context.fillStyle = BACKGROUND
    context.fillRect(0, 0, CRUMBLE_WIDTH, CRUMBLE_HEIGHT)
    for (let tile = 0; tile < CRUMBLE_TILES; tile += 1) drawTile(context, tile, floorTime)
    context.font = '600 13px system-ui, sans-serif'
    context.textAlign = 'center'
    for (const player of others) {
      const fell = fellAtTime(player)
      drawPlayer(context, player.id, player, false, fell === undefined ? 0 : Math.max(0, (drawnAt - fell) / PLAYER_FALL_MS))
    }
    if (drawnMe && progress) {
      const fell = fellAtTime(progress)
      drawPlayer(context, ctx.me.id, drawnMe, true, fell === undefined ? 0 : Math.max(0, (now - fell) / PLAYER_FALL_MS))
    }
  })

  return {
    snapshot(state, serverTime) {
      startAt ??= serverTime - state.elapsedMs
      if (!snapshots.add(state, serverTime, ctx.serverNow() - INTERPOLATION_MS)) return
      fallen = state.fallen
      for (const [tile, steppedAt] of state.crumbling) {
        fallsAt.set(tile, startAt + steppedAt + CRUMBLE_FALL_MS)
        guesses.delete(tile)
      }
      for (const player of state.players) strip.mark(player.id, player.fellAt === null ? '' : '✗')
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
