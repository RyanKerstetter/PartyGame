import {
  BLOCK_SIZE,
  CAR_LENGTH,
  CAR_WIDTH,
  CARS_FRONT_Y,
  CARS_HEIGHT,
  CARS_LANE_WIDTH,
  CARS_MAX_MS,
  CARS_WIDTH,
  carsDistance,
  carsMetres,
  CarsSim,
  carsStepAt,
  laneCenter,
  Road,
  twoCars,
  type CarIndex,
  type CarsInput,
} from '../../../../packages/shared/src/minigames/two-cars.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import {
  animate,
  CRASH_MS,
  crashShake,
  countdownBeeps,
  countdownNumber,
  createBoard,
  createHeldKeys,
  createPlayerStrip,
  drawCrash,
  mixColor,
} from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Phase = 'waiting' | 'countdown' | 'driving' | 'crashed' | 'over'
// Another player, driven here from their presses as the server passes them on: their sim, the presses heard (by
// number) and how many have gone in, whether one came too late (so their drive is made again), and when this page saw
// them crash.
type Ghost = { sim: CarsSim; heard: Map<number, CarsInput>; added: number; stale: boolean; crashSeen?: number }

const LEFT_KEYS = ['KeyA', 'ArrowLeft']
const RIGHT_KEYS = ['KeyD', 'ArrowRight']
// A sound every this many metres.
const MILESTONE_METRES = 100
// Everyone else is driven this far behind the page's own clock, so the presses the server passes on have arrived;
// and drawn this faint.
const GHOST_DELAY_MS = 150
const GHOST_ALPHA = 0.45

const ROAD = '#1d2130'
const ROAD_EDGE = '#2a3045'
const LINE = 'rgb(255 255 255 / 45%)'
const MIDDLE = '#f5c518'

// Two Cars on the page. It drives its own cars step by step (the same steps the server will drive), so a car moves the
// moment the key goes down, and sends each press with its step. Everyone else's cars are driven here too, from their
// presses as the server passes them on, a moment behind, and drawn faintly in their own colours where they are on the
// road, so a little behind the page's own (as in Dodge Run). The road runs on with the clock whoever has crashed, so a
// crashed car falls back down it; a car that hits a block goes up in a burst, the page's own with a shake.
// Sounds: the countdown and GO, a swish for each lane change, a crash (quieter for someone else's), and a ding every
// hundred metres.
export default defineClientMinigame(twoCars, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'mg-area')
  const hint = element('p', 'mg-hint', 'A (or ←) switches the left car\'s lane, D (or →) the right car\'s. Or tap the left or right half of the road. Keep both cars out of the blocks. The faint cars are everyone else.')
  ctx.root.append(element('div', 'mg-game', strip.element, banner, area, hint))
  const board = createBoard(area, CARS_WIDTH, CARS_HEIGHT)
  board.canvas.classList.add('is-pointer')
  // Where everyone else is drawn before being laid over the road, faintly (so overlapping shapes are not darker).
  const ghostLayer = document.createElement('canvas')
  const ghostContext = ghostLayer.getContext('2d')!
  // A player's left car (and its blocks) in their colour, the right one in a paler shade of it.
  const colorsOf = (id: string): [string, string] => [ctx.colorOf(id), mixColor(ctx.colorOf(id), '#ffffff', 0.55)]
  const colors = colorsOf(ctx.me.id)

  let phase: Phase = 'waiting'
  let road: Road | undefined
  let sim: CarsSim | undefined
  let goTime = 0
  let inputs = 0
  let lastMilestone = 0
  let crashedFrame = 0
  const ghosts = new Map<string, Ghost>()
  const beep = countdownBeeps()

  const press = (car: CarIndex, at: number): void => {
    if (phase !== 'driving' || !sim) return
    // On the first step the page has not driven yet, at or after when the key went down.
    const step = Math.max(sim.state.step + 1, carsStepAt(at - goTime) + 1)
    inputs += 1
    const input = { n: inputs, step, car }
    sim.add(input)
    ctx.send('input', input)
    sfx.duck()
  }

  const keys = createHeldKeys([...LEFT_KEYS, ...RIGHT_KEYS], (code, event) => press(LEFT_KEYS.includes(code) ? 0 : 1, event.timeStamp))
  board.canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    const [x] = board.toBoard(event.clientX, event.clientY)
    press(x < CARS_WIDTH / 2 ? 0 : 1, event.timeStamp)
  })

  // Drives another player on to `step` with every press of theirs heard so far, in order (made again from the start if
  // one came too late for it).
  const runGhost = (ghost: Ghost, step: number): void => {
    if (ghost.stale && road) {
      ghost.sim = new CarsSim(road)
      ghost.added = 0
      ghost.stale = false
    }
    while (ghost.heard.has(ghost.added + 1)) {
      ghost.sim.add(ghost.heard.get(ghost.added + 1)!)
      ghost.added += 1
    }
    ghost.sim.runTo(step)
  }

  // ---------------------------------------------------------------- drawing

  const drawRoad = (context: CanvasRenderingContext2D, travelled: number): void => {
    context.fillStyle = ROAD
    context.fillRect(0, 0, CARS_WIDTH, CARS_HEIGHT)
    context.fillStyle = ROAD_EDGE
    context.fillRect(0, 0, 6, CARS_HEIGHT)
    context.fillRect(CARS_WIDTH - 6, 0, 6, CARS_HEIGHT)
    // Dashes between each car's two lanes, going by with the road.
    context.fillStyle = LINE
    const dash = 48
    const offset = travelled % (dash * 2)
    for (const x of [CARS_LANE_WIDTH, CARS_LANE_WIDTH * 3]) {
      for (let y = -dash * 2 + offset; y < CARS_HEIGHT; y += dash * 2) context.fillRect(x - 2, y, 4, dash)
    }
    // The line down the middle, between the two cars' halves.
    context.fillStyle = MIDDLE
    context.fillRect(CARS_WIDTH / 2 - 5, 0, 3, CARS_HEIGHT)
    context.fillRect(CARS_WIDTH / 2 + 2, 0, 3, CARS_HEIGHT)
  }

  // A block, its front edge `bottom` from the top: a rounded square in its side's colour, with a darker middle.
  const drawBlock = (context: CanvasRenderingContext2D, lane: number, bottom: number): void => {
    const color = colors[lane < 2 ? 0 : 1]
    const x = laneCenter(lane) - BLOCK_SIZE / 2
    const y = bottom - BLOCK_SIZE
    context.fillStyle = color
    context.beginPath()
    context.roundRect(x, y, BLOCK_SIZE, BLOCK_SIZE, 10)
    context.fill()
    context.fillStyle = mixColor(color, '#000000', 0.45)
    context.beginPath()
    context.roundRect(x + 12, y + 12, BLOCK_SIZE - 24, BLOCK_SIZE - 24, 5)
    context.fill()
  }

  // A car seen from above, its front at `front` (from the top), tipped a little as it changes lane.
  const drawCar = (context: CanvasRenderingContext2D, x: number, front: number, color: string, lean: number, crashed: boolean): void => {
    context.save()
    context.translate(x, front + CAR_LENGTH / 2)
    context.rotate(lean * 0.25)
    if (crashed) context.rotate(0.35)
    // Wheels.
    context.fillStyle = '#0b0d14'
    for (const [wx, wy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) context.fillRect(wx * (CAR_WIDTH / 2) - 5, wy * 20 - 8, 10, 16)
    context.fillStyle = color
    context.beginPath()
    context.roundRect(-CAR_WIDTH / 2, -CAR_LENGTH / 2, CAR_WIDTH, CAR_LENGTH, 12)
    context.fill()
    // Windscreen and back window.
    context.fillStyle = 'rgb(20 30 50 / 70%)'
    context.beginPath()
    context.roundRect(-CAR_WIDTH / 2 + 7, -CAR_LENGTH / 2 + 14, CAR_WIDTH - 14, 14, 4)
    context.fill()
    context.beginPath()
    context.roundRect(-CAR_WIDTH / 2 + 9, CAR_LENGTH / 2 - 20, CAR_WIDTH - 18, 9, 3)
    context.fill()
    // Headlights.
    context.fillStyle = '#fff6c2'
    context.fillRect(-CAR_WIDTH / 2 + 5, -CAR_LENGTH / 2 + 2, 8, 4)
    context.fillRect(CAR_WIDTH / 2 - 13, -CAR_LENGTH / 2 + 2, 8, 4)
    context.restore()
  }

  // Both of a player's cars, their fronts at `front`.
  const drawPair = (context: CanvasRenderingContext2D, driven: CarsSim, front: number, pair: [string, string]): void => {
    for (const car of [0, 1] as const) {
      const lean = driven.state.target[car] - driven.state.position[car]
      drawCar(context, driven.carX(car), front, pair[car], lean, driven.state.crashedAt !== null)
    }
  }

  const bannerText = (now: number, going: number): string => {
    if (phase === 'waiting') return 'Get ready…'
    if (phase === 'countdown') return `Get ready… ${countdownNumber(goTime - now)}`
    const mine = carsMetres(sim?.state.crashedAt ?? sim?.state.step ?? 0)
    const others = ghosts.size > 0 ? ` · ${going} still going` : ''
    if (phase === 'crashed') return `Crashed at ${mine} m${others}`
    if (phase === 'over') return `Over! ${mine} m`
    return `${mine} m${others}`
  }

  const stopAnimating = animate((now) => {
    if (phase === 'countdown') {
      if (now >= goTime) {
        phase = 'driving'
        sfx.go()
      } else beep(goTime - now)
    }
    const clockStep = carsStepAt(Math.min(now - goTime, CARS_MAX_MS))
    if (phase === 'driving' && sim) {
      sim.runTo(clockStep)
      ctx.send('progress', { step: sim.state.step, inputs })
      const reached = carsMetres(sim.state.step)
      if (Math.floor(reached / MILESTONE_METRES) > lastMilestone) {
        lastMilestone = Math.floor(reached / MILESTONE_METRES)
        sfx.milestone()
      }
      if (sim.state.crashedAt !== null) {
        phase = 'crashed'
        crashedFrame = now
        sfx.crash()
        ctx.send('crashed', { step: sim.state.step, inputs })
        strip.mark(ctx.me.id, `✗ ${carsMetres(sim.state.crashedAt)} m`)
      }
    }

    // Everyone else, driven up to a moment ago.
    const ghostStep = Math.max(0, carsStepAt(Math.min(now - goTime - GHOST_DELAY_MS, CARS_MAX_MS)))
    if (phase !== 'waiting' && phase !== 'countdown') {
      for (const ghost of ghosts.values()) {
        runGhost(ghost, ghostStep)
        if (ghost.sim.state.crashedAt !== null && ghost.crashSeen === undefined) {
          ghost.crashSeen = now
          sfx.otherFall()
        }
      }
    }
    const going = [...ghosts.values()].filter((ghost) => ghost.sim.state.crashedAt === null).length
    const text = bannerText(now, going)
    if (banner.textContent !== text) banner.textContent = text

    // Where the page's own cars are, and the camera: it runs on with the clock, whoever has crashed.
    const step = sim ? (sim.state.crashedAt ?? sim.state.step) : 0
    const cameraStep = phase === 'driving' || phase === 'crashed' ? Math.max(clockStep, sim?.state.step ?? 0) : step
    const travelled = carsDistance(cameraStep)
    const myFront = CARS_FRONT_Y + (travelled - carsDistance(step))
    const context = board.begin()
    // The board shakes for a moment when the page's own car crashes.
    if (phase === 'crashed' || phase === 'over') {
      const [dx, dy] = crashShake(now - crashedFrame)
      context.translate(dx, dy)
    }
    drawRoad(context, travelled)
    if (road) {
      for (const block of road.between(travelled - CAR_LENGTH - 50, travelled + CARS_FRONT_Y + BLOCK_SIZE)) {
        drawBlock(context, block.lane, CARS_FRONT_Y - (block.at - travelled))
      }
    }
    // Everyone else's cars, faint, where they are on the road: a little behind the page's own while they keep going
    // (they are driven a moment behind), and falling back down the road from where they crashed.
    const ghostFront = (ghost: Ghost): number => CARS_FRONT_Y + (travelled - carsDistance(ghost.sim.state.crashedAt ?? ghost.sim.state.step))
    if (ghosts.size > 0) {
      if (ghostLayer.width !== board.canvas.width || ghostLayer.height !== board.canvas.height) {
        ghostLayer.width = board.canvas.width
        ghostLayer.height = board.canvas.height
      }
      ghostContext.setTransform(1, 0, 0, 1, 0, 0)
      ghostContext.clearRect(0, 0, ghostLayer.width, ghostLayer.height)
      ghostContext.setTransform(ghostLayer.width / CARS_WIDTH, 0, 0, ghostLayer.height / CARS_HEIGHT, 0, 0)
      for (const [id, ghost] of ghosts) {
        const front = ghostFront(ghost)
        if (front > CARS_HEIGHT + 20) continue
        drawPair(ghostContext, ghost.sim, front, colorsOf(id))
      }
      context.save()
      context.setTransform(1, 0, 0, 1, 0, 0)
      context.globalAlpha = GHOST_ALPHA
      context.drawImage(ghostLayer, 0, 0)
      context.restore()
    }
    if (sim && myFront < CARS_HEIGHT + 20) drawPair(context, sim, myFront, colors)
    // The crashes: everyone else's (where their car hit), then the page's own.
    for (const [id, ghost] of ghosts) {
      const { crashedCar } = ghost.sim.state
      if (ghost.crashSeen === undefined || crashedCar === null || now - ghost.crashSeen > CRASH_MS) continue
      drawCrash(context, ghost.sim.carX(crashedCar), ghostFront(ghost) + CAR_LENGTH * 0.2, now - ghost.crashSeen, colorsOf(id)[crashedCar], 0.8)
    }
    if (sim && sim.state.crashedCar !== null) {
      drawCrash(context, sim.carX(sim.state.crashedCar), myFront + CAR_LENGTH * 0.2, now - crashedFrame, colors[sim.state.crashedCar], 1.3)
    }
    if (phase === 'crashed' || phase === 'over') {
      context.fillStyle = 'rgb(0 0 0 / 30%)'
      context.fillRect(-20, -20, CARS_WIDTH + 40, CARS_HEIGHT + 40)
    }
    context.fillStyle = '#ffffff'
    context.font = '700 20px system-ui, sans-serif'
    context.textAlign = 'right'
    context.fillText(`${carsMetres(step)} m`, CARS_WIDTH - 16, 32)
    if (phase === 'countdown') {
      context.textAlign = 'center'
      context.font = '800 72px system-ui, sans-serif'
      context.fillText(String(countdownNumber(goTime - now)), CARS_WIDTH / 2, CARS_HEIGHT / 2 - 40)
    }
  })

  return {
    message(message) {
      if (message.type === 'moved') {
        const { playerId, ...input } = message.data
        const ghost = ghosts.get(playerId)
        if (!ghost || input.n <= ghost.added || ghost.heard.has(input.n)) return
        ghost.heard.set(input.n, input)
        // It came after that player had been driven past its step: their drive is made again.
        if (input.step <= ghost.sim.state.step) ghost.stale = true
        return
      }
      if (phase !== 'waiting') return
      road = new Road(message.data.seed)
      sim = new CarsSim(road)
      for (const player of ctx.players) {
        if (player.id !== ctx.me.id) ghosts.set(player.id, { sim: new CarsSim(road), heard: new Map(), added: 0, stale: false })
      }
      goTime = performance.now() + message.data.countdownMs
      phase = 'countdown'
    },
    snapshot(state) {
      for (const player of state.players) {
        if (player.id === ctx.me.id) continue
        strip.mark(player.id, player.crashedAt === null ? `${carsMetres(player.step)} m` : `✗ ${carsMetres(player.crashedAt)} m`)
      }
      // The server decides when a player crashed: if it has found this page's player crashed, they are.
      const mine = state.players.find((player) => player.id === ctx.me.id)
      if (mine && mine.crashedAt !== null && phase === 'driving' && sim && sim.state.crashedAt === null) sim.state.crashedAt = mine.crashedAt
    },
    finished() {
      if (phase !== 'crashed') phase = 'over'
    },
    destroy() {
      stopAnimating()
      keys.destroy()
      board.destroy()
    },
  }
})
