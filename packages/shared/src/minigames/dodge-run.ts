import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'
import { seededRandom } from '../random.js'

// Dodge Run: everyone runs the same endless course at once, faster and faster, with no top speed: it never stops
// speeding up. Jump over the barriers, duck under the drones, and don't jump into the high ones. Some things can only
// be ducked: a flock (two drones one above the other) is too tall to jump. Every obstacle can be got past (there is
// nothing impossible in the course): what ends a run is the speed, which goes on growing until nobody can keep up.
// Run into anything and you are out. Whoever runs furthest wins.
// On the page it is a penguin on an ice floe (apps/client/src/minigames/dodge-run-art.ts): the barriers are seals and
// a crack in the ice, the drones and the flock seagulls, and ducking is a belly-slide. Only the pictures are themed.
//
// The course is made on both sides from a seed. Each page runs its own player (so a jump happens the moment the key
// goes down) in fixed steps of RUN_STEP_MS, and sends each jump and duck with the step it happened on, and how far it
// has got. The server runs the same steps with the same inputs (`RunnerSim`), which only uses + - * / and square
// roots, so it comes out exactly as the page's did, and decides from that when each player crashed.
//
// The server runs every player by its own clock, whatever their page says: each tick it runs each runner as far as the
// time since GO less RUN_INPUT_GRACE_MS (long enough for the inputs of that time to have arrived), with the inputs it
// has. A page that says nothing (a tab in the background draws no frames, so it runs nobody and sends nothing) is a
// runner who presses nothing, and crashes where such a runner does. A page's claim of how far it has got can only
// make the server run it sooner (so a crash is known at once), never later, and it is only believed as far as the
// server has every input the page says it made, and as there has been time for.
//
// The server passes every input on to everyone else, and each page runs every other player the same way, a moment
// behind its clock (so their inputs have arrived), so everyone else runs as smoothly as the page's own player.

export const RUN_STEP_MS = 5
export const RUN_COUNTDOWN_MS = 3_000
// It ends after this long however well everyone runs, and whoever is still running shares the win.
export const RUN_MAX_MS = 150_000
// Allowance for timers on the two sides not firing exactly when asked.
export const RUN_SLACK_MS = 300
// How far behind its own clock the server runs a player whose page has not said how far it has got: an input made at a
// moment reaches it up to a round trip and a half after the server's clock is there (the page starts its clock when
// the round message reaches it, and an input takes as long to come back), and a lost one is sent again after more.
// An input for a step the server has run past is too late, and is not used.
export const RUN_INPUT_GRACE_MS = 1_000

// How fast everyone runs (units a second): at first, and how much faster each second. There is no top speed: it goes on
// getting faster for as long as the run lasts, so a screen's width goes by in less and less time (a runner sees what is
// coming 710 units ahead: about 0.36 s of warning at 1980 units a second, a minute in, and less every second after).
// A step is RUN_STEP_MS of it, so at the 150 s the run is cut off at (4140 a second) a step is 21 units: less than the
// 50 of the narrowest obstacle and a runner together, so nothing is stepped over.
export const RUN_START_SPEED = 540
export const RUN_ACCEL = 24
// How soon in (seconds) each harder obstacle starts to come, and how long the easy start lasts (the extra room
// between obstacles fades out over it).
const DRONE_FROM = 1.5
const FLOCK_FROM = 3
const HIGH_FROM = 4
const PAIR_FROM = 6
const EASE_SECONDS = 12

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

export type ObstacleKind = 'low' | 'wide' | 'tall' | 'drone' | 'flock' | 'high'
// Where an obstacle is along the course, and its box: its bottom above the ground, and its size.
export type Obstacle = { x: number; y: number; width: number; height: number; kind: ObstacleKind }

const SHAPES: Record<ObstacleKind, { y: number; width: number; height: number }> = {
  // Jump over these.
  low: { y: 0, width: 26, height: 44 },
  wide: { y: 0, width: 66, height: 34 },
  tall: { y: 0, width: 22, height: 64 },
  // Duck under this one: it flies at head height (a jump over it is possible too).
  drone: { y: 34, width: 44, height: 24 },
  // Two drones one above the other, up higher than any jump goes (the top of a jump is 103 up, and the flock reaches
  // 114): it cannot be jumped, only ducked under. Ducking under is the way.
  flock: { y: 34, width: 48, height: 80 },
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
  summary: 'A penguin belly-slides across an ice floe, jumping cracks and seals and sliding under swooping seagulls (some are too many to jump). It never stops speeding up, until nobody can keep up. The same course for everyone: furthest wins.',
  controls: 'Jump: Space, W or ↑ (or click). Belly-slide: hold S or ↓ (you have to, under a pair of seagulls). Pressing down in the air drops you faster. It never stops getting faster.',
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  // The server runs everyone by its own clock (see above), and sees them crash, 15 times a second.
  tickHz: 15,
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

// How fast everyone runs `seconds` into the run: always faster than a moment before.
export function runSpeed(seconds: number): number {
  return RUN_START_SPEED + RUN_ACCEL * seconds
}

// How far along the course everyone is `step` steps into the run.
export function runDistance(step: number): number {
  const seconds = (step * RUN_STEP_MS) / 1000
  return RUN_START_SPEED * seconds + (RUN_ACCEL * seconds * seconds) / 2
}

// When the course gets to `distance`, in seconds (only + - * / and a square root, so it is the same on every machine).
function secondsAt(distance: number): number {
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
      const ease = Math.max(0, 1 - seconds / EASE_SECONDS)
      const gap = 0.62 + ease * 0.16 + this.random() * (0.2 + ease * 0.3)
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
    if (seconds > FLOCK_FROM && roll < 0.22) return 'flock'
    if (seconds > DRONE_FROM && roll < 0.32) return 'drone'
    if (seconds > HIGH_FROM && roll < 0.42) return 'high'
    if (seconds > PAIR_FROM && roll < 0.54) return 'pair'
    if (roll < 0.66) return 'low'
    if (roll < 0.82) return 'wide'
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
