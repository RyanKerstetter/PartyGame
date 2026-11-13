import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'
import { seededRandom } from '../random.js'

// Dodge Run: everyone runs the same endless course at once, faster and faster. Jump over the barriers, duck under the
// drones, and don't jump into the high ones. Run into anything and you are out. Whoever runs furthest wins.
// On the page it is a penguin on an ice floe (apps/client/src/minigames/dodge-run-art.ts): the barriers are seals and
// a crack in the ice, the drones seagulls, and ducking is a belly-slide. Only the pictures are themed; the rules here
// are as they were.
//
// The course is made on both sides from a seed. Each page runs its own player (so a jump happens the moment the key
// goes down) in fixed steps of RUN_STEP_MS, and sends each jump and duck with the step it happened on, and how far it
// has got. The server runs the same steps with the same inputs (`RunnerSim`), which only uses + - * / and square
// roots, so it comes out exactly as the page's did, and decides from that when each player crashed. It only lets a
// page get as far as there has been time for.
//
// The server passes every input on to everyone else, and each page runs every other player the same way, a moment
// behind its clock (so their inputs have arrived), so everyone else runs as smoothly as the page's own player.

export const RUN_STEP_MS = 5
export const RUN_COUNTDOWN_MS = 3_000
// It ends after this long however well everyone runs, and whoever is still running shares the win.
export const RUN_MAX_MS = 150_000
// Allowance for timers on the two sides not firing exactly when asked.
export const RUN_SLACK_MS = 300

// How fast everyone runs (units a second): at first, how much faster each second, and at most.
export const RUN_START_SPEED = 450
export const RUN_ACCEL = 14
export const RUN_MAX_SPEED = 1_100

// The runner, and how they jump. Heights are up from the ground.
export const RUNNER_WIDTH = 34
export const RUNNER_HEIGHT = 52
export const RUNNER_DUCK_HEIGHT = 28
const JUMP_SPEED = 690
const GRAVITY = 2300
// Ducking in the air brings a runner down this much faster.
const FAST_FALL = 3
// Edges forgiven on a collision, so a touch is not a crash.
const FORGIVE_X = 3
const FORGIVE_Y = 3
// A course unit is this many "metres" in the scores.
export const RUN_UNITS_PER_METRE = 10

export type ObstacleKind = 'low' | 'wide' | 'tall' | 'drone' | 'high'
// Where an obstacle is along the course, and its box: its bottom above the ground, and its size.
export type Obstacle = { x: number; y: number; width: number; height: number; kind: ObstacleKind }

const SHAPES: Record<ObstacleKind, { y: number; width: number; height: number }> = {
  // Jump over these.
  low: { y: 0, width: 26, height: 44 },
  wide: { y: 0, width: 66, height: 34 },
  tall: { y: 0, width: 22, height: 64 },
  // Duck under this one: it flies at head height.
  drone: { y: 34, width: 44, height: 24 },
  // Run under this one: it is above a standing runner, but not above a jumping one.
  high: { y: 70, width: 44, height: 24 },
}

// Two low barriers this far apart (from the start of one to the start of the other), cleared in one well-timed jump.
const PAIR_GAP = 62

const Step = z.number().int().nonnegative().max(Math.ceil((RUN_MAX_MS + 10_000) / RUN_STEP_MS))
export const RunAction = z.enum(['jump', 'duck', 'stand'])
export type RunAction = z.infer<typeof RunAction>
// An input: the player's n-th, on a step.
export type RunInput = { n: number; step: number; action: RunAction }

export const dodgeRun = defineMinigame({
  id: 'dodge-run',
  name: 'Dodge Run',
  summary: 'A penguin belly-slides across an ice floe, jumping cracks and seals and ducking under swooping seagulls. The same course for everyone: furthest wins.',
  controls: 'Jump: Space, W or ↑ (or click). Belly-slide: hold S or ↓. Pressing down in the air drops you faster.',
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,
  protocol: {
    toServer: {
      // Each must arrive, once, and they can arrive in any order: `n` numbers them.
      input: message(z.object({ n: z.number().int().positive(), step: Step, action: RunAction }), delivery.acked),
      // How far the page has run its player, and how many inputs they had made by then. Sent all the time.
      progress: message(z.object({ step: Step, inputs: z.number().int().nonnegative() }), delivery.latest(10)),
      // The same, once the page has seen its player crash: this one must arrive.
      crashed: message(z.object({ step: Step, inputs: z.number().int().nonnegative() }), delivery.acked),
    },
    toClient: {
      round: message(z.object({ seed: z.number().int().nonnegative(), countdownMs: z.number().int().nonnegative() }), delivery.reliable),
      // Someone else's input, passed on as the server heard it. Each must arrive; `n` puts them in order.
      moved: message(z.object({
        playerId: z.string(),
        n: z.number().int().positive(),
        step: Step,
        action: RunAction,
      }), delivery.acked),
    },
    snapshot: {
      hz: 15,
      // Everyone as far as the server has run them, and when they crashed.
      schema: z.object({
        players: z.array(z.object({ id: z.string(), step: Step, crashedAt: Step.nullable() })),
      }),
    },
  },
})

// ---------------------------------------------------------------------------- the course

// How fast everyone runs `seconds` into the run.
export function runSpeed(seconds: number): number {
  return Math.min(RUN_MAX_SPEED, RUN_START_SPEED + RUN_ACCEL * seconds)
}

const FULL_SPEED_AT = (RUN_MAX_SPEED - RUN_START_SPEED) / RUN_ACCEL
const FULL_SPEED_DISTANCE = RUN_START_SPEED * FULL_SPEED_AT + (RUN_ACCEL * FULL_SPEED_AT * FULL_SPEED_AT) / 2

// How far along the course everyone is `step` steps into the run.
export function runDistance(step: number): number {
  const seconds = (step * RUN_STEP_MS) / 1000
  if (seconds >= FULL_SPEED_AT) return FULL_SPEED_DISTANCE + RUN_MAX_SPEED * (seconds - FULL_SPEED_AT)
  return RUN_START_SPEED * seconds + (RUN_ACCEL * seconds * seconds) / 2
}

// When the course gets to `distance`, in seconds.
function secondsAt(distance: number): number {
  if (distance >= FULL_SPEED_DISTANCE) return FULL_SPEED_AT + (distance - FULL_SPEED_DISTANCE) / RUN_MAX_SPEED
  return (-RUN_START_SPEED + Math.sqrt(RUN_START_SPEED * RUN_START_SPEED + 2 * RUN_ACCEL * distance)) / RUN_ACCEL
}

// The obstacles of a course, made as far ahead as they are wanted.
export class Course {
  readonly obstacles: Obstacle[] = []
  private readonly random: () => number
  private next = 1_000

  constructor(seed: number) {
    this.random = seededRandom(seed)
  }

  // Every obstacle that starts before `distance` is made.
  ensure(distance: number): void {
    while (this.next < distance) {
      const seconds = secondsAt(this.next)
      const pick = this.pick(seconds)
      const kind = pick === 'pair' ? 'low' : pick
      this.obstacles.push({ x: this.next, ...SHAPES[kind], kind })
      if (pick === 'pair') this.obstacles.push({ x: this.next + PAIR_GAP, ...SHAPES.low, kind: 'low' })
      const width = pick === 'pair' ? PAIR_GAP + SHAPES.low.width : SHAPES[kind].width
      // The next is far enough on to land and jump again (a jump lasts 0.6 s), with a little more time at first.
      const ease = Math.max(0, 1 - seconds / 40)
      const gap = 0.64 + ease * 0.2 + this.random() * (0.3 + ease * 0.35)
      this.next += runSpeed(seconds) * gap + width
    }
  }

  // The obstacles any part of which is between `from` and `to`.
  between(from: number, to: number): Obstacle[] {
    this.ensure(to + 100)
    return this.obstacles.filter((obstacle) => obstacle.x + obstacle.width >= from && obstacle.x <= to)
  }

  private pick(seconds: number): ObstacleKind | 'pair' {
    const roll = this.random()
    if (seconds > 3 && roll < 0.27) return 'drone'
    if (seconds > 8 && roll < 0.38) return 'high'
    if (seconds > 12 && roll < 0.5) return 'pair'
    if (roll < 0.62) return 'low'
    if (roll < 0.8) return 'wide'
    return 'tall'
  }
}

// ---------------------------------------------------------------------------- a runner

export type RunnerState = {
  // The steps run so far.
  step: number
  y: number
  vy: number
  ducking: boolean
  // The step they crashed on, or null.
  crashedAt: number | null
}

// One runner over the course, a step at a time, with their inputs. The page runs its own player with it, and the
// server runs everyone's, the same.
export class RunnerSim {
  readonly state: RunnerState = { step: 0, y: 0, vy: 0, ducking: false, crashedAt: null }
  private readonly inputs: RunInput[] = []
  private nearest = 0

  constructor(private readonly course: Course) {}

  // An input, for a step not yet run. Returns whether it was taken.
  add(input: RunInput): boolean {
    if (input.step <= this.state.step) return false
    this.inputs.push(input)
    this.inputs.sort((a, b) => a.step - b.step || a.n - b.n)
    return true
  }

  // Runs steps until `step` (or until they crash).
  runTo(step: number): void {
    const state = this.state
    while (state.step < step && state.crashedAt === null) {
      state.step += 1
      while (this.inputs.length > 0 && this.inputs[0].step <= state.step) this.apply(this.inputs.shift()!.action)
      const dt = RUN_STEP_MS / 1000
      const airborne = state.y > 0 || state.vy > 0
      if (airborne) {
        state.vy -= GRAVITY * (state.ducking ? FAST_FALL : 1) * dt
        state.y += state.vy * dt
        if (state.y <= 0) {
          state.y = 0
          state.vy = 0
        }
      }
      if (this.hits(runDistance(state.step))) state.crashedAt = state.step
    }
  }

  get height(): number {
    return this.state.ducking ? RUNNER_DUCK_HEIGHT : RUNNER_HEIGHT
  }

  private apply(action: RunAction): void {
    const state = this.state
    // A runner ducks until they stand, in the air too (where it drops them faster), and only jumps from the ground,
    // standing up.
    if (action === 'duck') state.ducking = true
    else if (action === 'stand') state.ducking = false
    else if (!state.ducking && state.y === 0 && state.vy === 0) state.vy = JUMP_SPEED
  }

  private hits(distance: number): boolean {
    const { y } = this.state
    const left = distance + FORGIVE_X
    const right = distance + RUNNER_WIDTH - FORGIVE_X
    const bottom = y + FORGIVE_Y
    const top = y + this.height - FORGIVE_Y
    this.course.ensure(right + 200)
    const obstacles = this.course.obstacles
    // Obstacles behind the runner are never looked at again.
    while (this.nearest < obstacles.length && obstacles[this.nearest].x + obstacles[this.nearest].width < left) this.nearest += 1
    for (let index = this.nearest; index < obstacles.length && obstacles[index].x <= right; index += 1) {
      const obstacle = obstacles[index]
      if (top > obstacle.y && bottom < obstacle.y + obstacle.height) return true
    }
    return false
  }
}

// The step a run reaches after `ms` of play.
export function stepAt(ms: number): number {
  return Math.max(0, Math.floor(ms / RUN_STEP_MS))
}

export function metres(step: number): number {
  return Math.floor(runDistance(step) / RUN_UNITS_PER_METRE)
}

// Whoever ran furthest first. Anyone still running at the end shares the win.
export function rankRun(players: ReadonlyArray<{ playerId: string; crashedAt: number | null }>, endStep: number): Standing[] {
  return rankStandings(players.map(({ playerId, crashedAt }) => ({
    playerId,
    score: crashedAt ?? endStep + 1,
    detail: crashedAt === null ? `Still running at ${metres(endStep)} m` : `${metres(crashedAt)} m`,
  })), 'higher')
}
