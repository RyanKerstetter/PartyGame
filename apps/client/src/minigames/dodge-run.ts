import {
  Course,
  dodgeRun,
  metres,
  RUN_MAX_MS,
  RUN_UNITS_PER_METRE,
  runDistance,
  RUNNER_DUCK_HEIGHT,
  RUNNER_HEIGHT,
  RUNNER_WIDTH,
  RunnerSim,
  stepAt,
  type Obstacle,
  type RunAction,
  type RunInput,
} from '../../../../packages/shared/src/minigames/dodge-run.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, countdownBeeps, countdownNumber, createBoard, createHeldKeys, createPlayerStrip } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Phase = 'waiting' | 'countdown' | 'running' | 'crashed' | 'over'

const WIDTH = 960
const HEIGHT = 320
const GROUND = 270
// Where the page's own runner is drawn from the left: far enough in that everyone else, a little behind, is seen.
const RUNNER_X = 250
// Everyone else is run this far behind the page's own clock, so the inputs the server passes on have arrived.
const GHOST_DELAY_MS = 200
// A sound every this many metres.
const MILESTONE_METRES = 100

const JUMP_KEYS = ['Space', 'KeyW', 'ArrowUp']
const DUCK_KEYS = ['KeyS', 'ArrowDown']

const SKY = '#0b1220'
const HILLS = '#14213a'
const GROUND_COLOR = '#3a4d68'
const BARRIER = '#f5c518'
const BARRIER_STRIPE = '#202820'
const DRONE = '#c9d4e2'

// Everyone else is run here too, with the same steps, from their inputs as the server passes them on, a moment
// behind (GHOST_DELAY_MS): they run as smoothly as the page's own player, and are drawn faintly where they are on
// the course, a little behind. An input that comes later than that (rarely) has their run made again from the start.

type Ghost = { sim: RunnerSim; heard: Map<number, RunInput>; added: number; stale: boolean }

// Dodge Run on the page. It runs its own player step by step (the same steps the server will run), so a jump goes
// the moment the key does, and it sends each input with its step.
// Sounds: the countdown and GO, a boing for each jump and a swish for each duck, a crash (quieter for others), and a
// two-note ding every hundred metres.
export default defineClientMinigame(dodgeRun, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'mg-area')
  const hint = element('p', 'mg-hint', 'Jump: Space, W or ↑ (or click). Duck: hold S or ↓.')
  ctx.root.append(element('div', 'mg-game', strip.element, banner, area, hint))
  const board = createBoard(area, WIDTH, HEIGHT)
  board.canvas.classList.add('is-pointer')

  let phase: Phase = 'waiting'
  let course: Course | undefined
  let sim: RunnerSim | undefined
  let goTime = 0
  let inputs = 0
  let lastMilestone = 0
  const ghosts = new Map<string, Ghost>()
  const crashHeard = new Set<string>()
  const beep = countdownBeeps()

  const send = (action: RunAction, at: number): void => {
    if (phase !== 'running' || !sim) return
    // On the first step the page has not run yet, at or after when the key went down.
    const step = Math.max(sim.state.step + 1, stepAt(at - goTime) + 1)
    inputs += 1
    const input = { n: inputs, step, action }
    sim.add(input)
    ctx.send('input', input)
  }

  const jump = (at: number): void => {
    if (phase !== 'running' || !sim || sim.state.ducking || sim.state.y > 0 || sim.state.vy !== 0) return
    send('jump', at)
    sfx.jump()
  }

  const keys = createHeldKeys([...JUMP_KEYS, ...DUCK_KEYS], (code, event) => {
    if (JUMP_KEYS.includes(code)) jump(event.timeStamp)
    else if (phase === 'running') {
      send('duck', event.timeStamp)
      sfx.duck()
    }
  })
  // Letting go of the last duck key stands up.
  const onKeyUp = (event: KeyboardEvent): void => {
    if (DUCK_KEYS.includes(event.code) && !keys.down(...DUCK_KEYS) && sim?.state.ducking) send('stand', event.timeStamp)
  }
  window.addEventListener('keyup', onKeyUp)
  board.canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    jump(event.timeStamp)
  })

  // ---------------------------------------------------------------- drawing

  // A runner whose feet are `y` up from the ground at `x` on the board: a body, a head and legs that swing as they
  // run (`stride` is how far they have run).
  const drawRunner = (context: CanvasRenderingContext2D, x: number, y: number, ducking: boolean, color: string, stride: number, crashed: boolean): void => {
    const height = ducking ? RUNNER_DUCK_HEIGHT : RUNNER_HEIGHT
    const feet = GROUND - y
    const legs = ducking ? 8 : 14
    const swing = y > 0 || crashed ? 0 : Math.sin(stride / 14) * 7
    context.strokeStyle = color
    context.lineWidth = 5
    context.lineCap = 'round'
    context.beginPath()
    context.moveTo(x + RUNNER_WIDTH / 2, feet - legs)
    context.lineTo(x + RUNNER_WIDTH / 2 - swing, feet)
    context.moveTo(x + RUNNER_WIDTH / 2, feet - legs)
    context.lineTo(x + RUNNER_WIDTH / 2 + swing, feet)
    context.stroke()
    context.fillStyle = color
    const bodyTop = feet - height
    const bodyHeight = height - legs - (ducking ? 0 : 12)
    context.fillRect(x + (ducking ? 0 : 6), bodyTop + (ducking ? 4 : 12), RUNNER_WIDTH - (ducking ? 0 : 12), bodyHeight)
    context.beginPath()
    context.arc(ducking ? x + RUNNER_WIDTH - 4 : x + RUNNER_WIDTH / 2 + 2, bodyTop + (ducking ? 8 : 7), 8, 0, Math.PI * 2)
    context.fill()
    if (crashed) {
      context.fillStyle = '#ffffff'
      context.font = '700 16px system-ui, sans-serif'
      context.fillText('✗', x + RUNNER_WIDTH / 2, bodyTop - 6)
    }
  }

  const drawObstacle = (context: CanvasRenderingContext2D, obstacle: Obstacle, x: number, now: number): void => {
    const top = GROUND - obstacle.y - obstacle.height
    if (obstacle.kind === 'drone' || obstacle.kind === 'high') {
      // A drone: a body and a spinning rotor.
      context.fillStyle = DRONE
      context.fillRect(x + 6, top + 8, obstacle.width - 12, obstacle.height - 10)
      context.fillStyle = '#e5484d'
      context.fillRect(x + obstacle.width / 2 - 3, top + 12, 6, 6)
      const spin = Math.abs(Math.sin(now / 40)) * (obstacle.width / 2)
      context.strokeStyle = DRONE
      context.lineWidth = 3
      context.beginPath()
      context.moveTo(x + obstacle.width / 2 - spin, top + 3)
      context.lineTo(x + obstacle.width / 2 + spin, top + 3)
      context.stroke()
      return
    }
    // A barrier: striped.
    context.fillStyle = BARRIER
    context.fillRect(x, top, obstacle.width, obstacle.height)
    context.save()
    context.beginPath()
    context.rect(x, top, obstacle.width, obstacle.height)
    context.clip()
    context.strokeStyle = BARRIER_STRIPE
    context.lineWidth = 6
    for (let stripe = -obstacle.height; stripe < obstacle.width; stripe += 16) {
      context.beginPath()
      context.moveTo(x + stripe, top + obstacle.height)
      context.lineTo(x + stripe + obstacle.height, top)
      context.stroke()
    }
    context.restore()
  }

  const bannerText = (now: number, running: number): string => {
    if (phase === 'waiting') return 'Get ready…'
    if (phase === 'countdown') return `Get ready… ${countdownNumber(goTime - now)}`
    const mine = metres(sim?.state.crashedAt ?? sim?.state.step ?? 0)
    if (phase === 'crashed') return running > 0 ? `Crashed at ${mine} m · ${running} still running` : `Crashed at ${mine} m`
    if (phase === 'over') return `Over! ${mine} m`
    return `${mine} m`
  }

  // Runs another player on to `step` with every input of theirs heard so far, in order (made again from the start if one
  // came too late for it).
  const runGhost = (ghost: Ghost, step: number): void => {
    if (ghost.stale && course) {
      ghost.sim = new RunnerSim(course)
      ghost.added = 0
      ghost.stale = false
    }
    while (ghost.heard.has(ghost.added + 1)) {
      ghost.sim.add(ghost.heard.get(ghost.added + 1)!)
      ghost.added += 1
    }
    ghost.sim.runTo(step)
  }

  const stopAnimating = animate((now) => {
    if (phase === 'countdown') {
      if (now >= goTime) {
        phase = 'running'
        sfx.go()
      } else beep(goTime - now)
    }
    // The page's own runner, run up to now.
    const clockStep = stepAt(Math.min(now - goTime, RUN_MAX_MS))
    if (phase === 'running' && sim) {
      sim.runTo(clockStep)
      ctx.send('progress', { step: sim.state.step, inputs })
      const reached = metres(sim.state.step)
      if (Math.floor(reached / MILESTONE_METRES) > lastMilestone) {
        lastMilestone = Math.floor(reached / MILESTONE_METRES)
        sfx.milestone()
      }
      if (sim.state.crashedAt !== null) {
        phase = 'crashed'
        crashHeard.add(ctx.me.id)
        sfx.crash()
        ctx.send('crashed', { step: sim.state.step, inputs })
        strip.mark(ctx.me.id, `${metres(sim.state.crashedAt)} m`)
      }
    }

    // Everyone else, run up to a moment ago.
    const ghostStep = Math.max(0, stepAt(Math.min(now - goTime - GHOST_DELAY_MS, RUN_MAX_MS)))
    if (phase !== 'waiting' && phase !== 'countdown') {
      for (const [id, ghost] of ghosts) {
        runGhost(ghost, ghostStep)
        if (ghost.sim.state.crashedAt === null || crashHeard.has(id)) continue
        crashHeard.add(id)
        sfx.otherFall()
      }
    }
    const running = [...ghosts.values()].filter((ghost) => ghost.sim.state.crashedAt === null).length

    const text = bannerText(now, running)
    if (banner.textContent !== text) banner.textContent = text

    // The camera runs on with the clock, whoever has crashed.
    const cameraStep = phase === 'running' || phase === 'crashed' ? Math.max(clockStep, sim?.state.step ?? 0) : sim?.state.step ?? 0
    const camera = runDistance(cameraStep)
    const toBoard = (distance: number): number => RUNNER_X + distance - camera

    const context = board.begin()
    context.fillStyle = SKY
    context.fillRect(0, 0, WIDTH, HEIGHT)
    // Hills far off, going by slowly.
    context.fillStyle = HILLS
    for (let hill = -1; hill < 6; hill += 1) {
      const x = hill * 240 - ((camera * 0.2) % 240)
      context.beginPath()
      context.moveTo(x, GROUND)
      context.quadraticCurveTo(x + 120, GROUND - 110 - (hill % 2) * 30, x + 240, GROUND)
      context.fill()
    }
    context.fillStyle = GROUND_COLOR
    context.fillRect(0, GROUND, WIDTH, HEIGHT - GROUND)
    context.fillStyle = '#24344c'
    for (let mark = 0; mark < WIDTH + 80; mark += 80) context.fillRect(mark - (camera % 80), GROUND + 14, 30, 4)

    if (course) {
      for (const obstacle of course.between(camera - RUNNER_X - 100, camera + WIDTH)) drawObstacle(context, obstacle, toBoard(obstacle.x), now)
    }
    context.textAlign = 'center'
    context.globalAlpha = 0.4
    for (const [id, ghost] of ghosts) {
      const { state } = ghost.sim
      const step = state.crashedAt ?? state.step
      drawRunner(context, toBoard(runDistance(step)), state.y, state.ducking, ctx.colorOf(id), runDistance(step), state.crashedAt !== null)
    }
    context.globalAlpha = 1
    if (sim) {
      const step = sim.state.crashedAt ?? sim.state.step
      drawRunner(context, toBoard(runDistance(step)), sim.state.y, sim.state.ducking, ctx.colorOf(ctx.me.id), runDistance(step), sim.state.crashedAt !== null)
    }
    context.fillStyle = '#e8f4ff'
    context.font = '700 18px system-ui, sans-serif'
    context.textAlign = 'right'
    context.fillText(`${Math.floor(camera / RUN_UNITS_PER_METRE)} m`, WIDTH - 16, 30)
  })

  return {
    message(message) {
      if (message.type === 'moved') {
        const { playerId, ...input } = message.data
        const ghost = ghosts.get(playerId)
        if (!ghost || input.n <= ghost.added || ghost.heard.has(input.n)) return
        ghost.heard.set(input.n, input)
        // It came after that player had been run past its step: their run is made again.
        if (input.step <= ghost.sim.state.step) ghost.stale = true
        return
      }
      if (phase !== 'waiting') return
      course = new Course(message.data.seed)
      sim = new RunnerSim(course)
      for (const player of ctx.players) {
        if (player.id !== ctx.me.id) ghosts.set(player.id, { sim: new RunnerSim(course), heard: new Map(), added: 0, stale: false })
      }
      goTime = performance.now() + message.data.countdownMs
      phase = 'countdown'
    },
    snapshot(state) {
      for (const player of state.players) {
        if (player.id !== ctx.me.id) strip.mark(player.id, player.crashedAt === null ? '' : `${metres(player.crashedAt)} m`)
      }
    },
    finished() {
      if (phase !== 'crashed') phase = 'over'
    },
    destroy() {
      stopAnimating()
      keys.destroy()
      window.removeEventListener('keyup', onKeyUp)
      board.destroy()
    },
  }
})
