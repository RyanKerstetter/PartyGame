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
  type RunAction,
  type RunInput,
} from '../../../../packages/shared/src/minigames/dodge-run.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { drawObstacle, drawPenguin, drawScene, drawSnow, GROUND, HEIGHT, WIDTH } from './dodge-run-art.ts'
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
} from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Phase = 'waiting' | 'countdown' | 'running' | 'crashed' | 'over'

// Where the page's own runner is drawn from the left: far enough in that everyone else, a little behind, is seen.
const RUNNER_X = 250
// Everyone else is run this far behind the page's own clock, so the inputs the server passes on have arrived.
const GHOST_DELAY_MS = 200
// How faint everyone else is.
const GHOST_ALPHA = 0.4
// A sound every this many metres.
const MILESTONE_METRES = 100

const JUMP_KEYS = ['Space', 'KeyW', 'ArrowUp']
const DUCK_KEYS = ['KeyS', 'ArrowDown']

// Everyone else is run here too, with the same steps, from their inputs as the server passes them on, a moment
// behind (GHOST_DELAY_MS): they run as smoothly as the page's own player, and are drawn faintly where they are on
// the course, a little behind. An input that comes later than that (rarely) has their run made again from the start.

type Ghost = { sim: RunnerSim; heard: Map<number, RunInput>; added: number; stale: boolean }

// Dodge Run on the page, as a penguin on an ice floe (drawn in dodge-run-art.ts): it jumps the seals and cracks and
// belly-slides under the seagulls. It runs its own player step by step (the same steps the server will run), so a jump
// goes the moment the key does, and it sends each input with its step. A penguin that runs into something goes up in
// a burst where it hit (the page's own with a shake of the picture).
// Sounds: the countdown and GO, a boing for each jump and a swish for each belly-slide, a crash (quieter for others),
// and a two-note ding every hundred metres.
export default defineClientMinigame(dodgeRun, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'mg-area')
  const hint = element('p', 'mg-hint', 'Jump the seals and cracks: Space, W or ↑ (or click). Belly-slide under the seagulls: hold S or ↓. A pair of seagulls is too high to jump: you have to slide. It never stops getting faster.')
  ctx.root.append(element('div', 'mg-game', strip.element, banner, area, hint))
  const board = createBoard(area, WIDTH, HEIGHT)
  board.canvas.classList.add('is-pointer')
  // Where everyone else is drawn before being laid over the scene, faintly (see the frame).
  const ghostLayer = document.createElement('canvas')
  const ghostContext = ghostLayer.getContext('2d')!

  let phase: Phase = 'waiting'
  let course: Course | undefined
  let sim: RunnerSim | undefined
  let goTime = 0
  let inputs = 0
  let lastMilestone = 0
  const ghosts = new Map<string, Ghost>()
  const crashHeard = new Set<string>()
  // When this page saw each player crash (its own too), for the burst.
  const crashSeen = new Map<string, number>()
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

  const bannerText = (now: number, running: number): string => {
    if (phase === 'waiting') return 'Get ready…'
    if (phase === 'countdown') return `Get ready… ${countdownNumber(goTime - now)}`
    const mine = metres(sim?.state.crashedAt ?? sim?.state.step ?? 0)
    if (phase === 'crashed') return running > 0 ? `Wiped out at ${mine} m · ${running} still sliding` : `Wiped out at ${mine} m`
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
        crashSeen.set(ctx.me.id, now)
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
        crashSeen.set(id, now)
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
    // The picture shakes for a moment when the page's own penguin crashes.
    const mine = crashSeen.get(ctx.me.id)
    if (mine !== undefined) {
      const [dx, dy] = crashShake(now - mine)
      context.translate(dx, dy)
    }
    drawScene(context, camera, now)
    if (course) {
      for (const obstacle of course.between(camera - RUNNER_X - 100, camera + WIDTH)) drawObstacle(context, obstacle, toBoard(obstacle.x), now)
    }
    context.textAlign = 'center'
    // Everyone else, faint. Each penguin is many shapes on top of each other, so drawing them faint one by one would
    // show darker wherever two overlap (a flipper over the body): they are drawn solid on a layer of their own, and the
    // layer is laid over the scene faint, all at once.
    if (ghosts.size > 0) {
      if (ghostLayer.width !== board.canvas.width || ghostLayer.height !== board.canvas.height) {
        ghostLayer.width = board.canvas.width
        ghostLayer.height = board.canvas.height
      }
      ghostContext.setTransform(1, 0, 0, 1, 0, 0)
      ghostContext.clearRect(0, 0, ghostLayer.width, ghostLayer.height)
      ghostContext.setTransform(ghostLayer.width / WIDTH, 0, 0, ghostLayer.height / HEIGHT, 0, 0)
      ghostContext.textAlign = 'center'
      for (const [id, ghost] of ghosts) {
        const { state } = ghost.sim
        const step = state.crashedAt ?? state.step
        drawPenguin(ghostContext, toBoard(runDistance(step)), state.y, state.ducking, ctx.colorOf(id), runDistance(step), state.crashedAt !== null, now)
      }
      context.save()
      context.setTransform(1, 0, 0, 1, 0, 0)
      context.globalAlpha = GHOST_ALPHA
      context.drawImage(ghostLayer, 0, 0)
      context.restore()
    }
    if (sim) {
      const step = sim.state.crashedAt ?? sim.state.step
      drawPenguin(context, toBoard(runDistance(step)), sim.state.y, sim.state.ducking, ctx.colorOf(ctx.me.id), runDistance(step), sim.state.crashedAt !== null, now)
    }
    // The crashes: a burst at the front of each penguin that has just run into something.
    const burst = (id: string, runner: RunnerSim, size: number): void => {
      const seen = crashSeen.get(id)
      const { crashedAt, y, ducking } = runner.state
      if (seen === undefined || crashedAt === null || now - seen > CRASH_MS) return
      const height = ducking ? RUNNER_DUCK_HEIGHT : RUNNER_HEIGHT
      drawCrash(context, toBoard(runDistance(crashedAt)) + RUNNER_WIDTH, GROUND - y - height / 2, now - seen, ctx.colorOf(id), size)
    }
    for (const [id, ghost] of ghosts) burst(id, ghost.sim, 0.8)
    if (sim) burst(ctx.me.id, sim, 1.2)
    drawSnow(context, camera, now)
    context.fillStyle = '#ffffff'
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
      // The server decides when a player crashed, from the inputs it has: if it has found this page's player crashed
      // (an input of theirs came too late for it, or the page was not running), they are, whatever this page's run
      // says. The next frame sees it as it sees its own crash.
      const mine = state.players.find((player) => player.id === ctx.me.id)
      if (mine && mine.crashedAt !== null && phase === 'running' && sim && sim.state.crashedAt === null) {
        sim.state.crashedAt = mine.crashedAt
        sim.state.y = 0
        sim.state.vy = 0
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
