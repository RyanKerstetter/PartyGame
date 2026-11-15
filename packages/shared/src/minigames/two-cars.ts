import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'
import { seededRandom } from '../random.js'

// Two Cars: each player drives two cars at once down a road of four lanes, the left car in the left two and the right
// car in the right two. Blocks come down the lanes; A moves the left car to its other lane and D the right one. Hit a
// block with either car and you are out. It gets faster all the time, with no top speed, and the blocks come closer
// together, so in the end nobody can keep up. Whoever drives furthest wins.
//
// It works as Dodge Run does (dodge-run.ts): the road is made on both sides from a seed, each page drives its own cars
// in fixed steps of CARS_STEP_MS and sends each press with its step, and the server drives the same cars with the same
// presses (`CarsSim`, only + - * / and square roots, so it comes out the same), by its own clock less
// CARS_INPUT_GRACE_MS, and sooner as far as the page says it has got. A page that says nothing (a tab in the
// background) is a driver who presses nothing, and crashes where they would.
//
// The server passes every press on to everyone else, and each page drives every other player's cars the same way, a
// moment behind its clock (so their presses have arrived), and draws them faintly beside its own, so everyone can see
// who is keeping up, and who has crashed.

export const CARS_STEP_MS = 5
export const CARS_COUNTDOWN_MS = 3_000
// It ends after this long however well everyone drives, and whoever is still going shares the win.
export const CARS_MAX_MS = 150_000
export const CARS_SLACK_MS = 300
// As Dodge Run's RUN_INPUT_GRACE_MS: how far behind its clock the server drives a player whose page has not said.
export const CARS_INPUT_GRACE_MS = 1_000

// The road, on the page: four lanes side by side, the cars near the bottom facing up.
export const CARS_WIDTH = 400
export const CARS_HEIGHT = 640
export const CARS_LANE_WIDTH = CARS_WIDTH / 4
// Where the front of the page's own cars is (from the top), high enough to leave room below for everyone else, who are
// drawn a little behind; and how big a car and a block are.
export const CARS_FRONT_Y = 420
export const CAR_LENGTH = 70
export const CAR_WIDTH = 46
export const BLOCK_SIZE = 54
// How long a car takes to move across to its other lane.
export const LANE_CHANGE_MS = 120
// Edges forgiven on a collision, so a touch is not a crash.
const FORGIVE = 4

// How fast the road goes by (units a second): at first, and how much faster each second, with no top speed.
export const CARS_START_SPEED = 330
export const CARS_ACCEL = 8
// The time between one block and the next on the same side (edge to edge), at first and at its tightest (reached
// RAMP_S in), with a random extra on top that shrinks the same way. Never less than a car can get out of the way in:
// the car's own length and a lane change, with a little to spare (`minGap`).
const START_GAP_S = 0.95
const TIGHT_GAP_S = 0.3
const START_SPREAD_S = 0.5
const TIGHT_SPREAD_S = 0.15
const RAMP_S = 90
// How likely the next block on a side is in the other lane from the last one.
const SWITCH_CHANCE = 0.6
export const CARS_UNITS_PER_METRE = 10

const Step = z.number().int().nonnegative().max(Math.ceil((CARS_MAX_MS + 10_000) / CARS_STEP_MS))
const Car = z.union([z.literal(0), z.literal(1)])

export const twoCars = defineMinigame({
  id: 'two-cars',
  name: 'Two Cars',
  summary: 'Drive two cars at once, one with each hand, and keep both out of the blocks. It never stops speeding up. Furthest wins.',
  controls: 'A (or ←) moves the left car to its other lane, D (or →) the right car. Or tap the left or right half of the road.',
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  // The server drives everyone by its own clock (see above), and sees them crash, 15 times a second.
  tickHz: 15,
  protocol: {
    toServer: {
      // A press: the player's n-th, on a step, for one car. Each must arrive, once; `n` puts them in order.
      input: message(z.object({ n: z.number().int().positive(), step: Step, car: Car }), delivery.acked),
      // How far the page has driven, and how many presses it had made by then. Sent all the time.
      progress: message(z.object({ step: Step, inputs: z.number().int().nonnegative() }), delivery.latest(10)),
      // The same, once the page has seen its cars crash: this one must arrive.
      crashed: message(z.object({ step: Step, inputs: z.number().int().nonnegative() }), delivery.acked),
    },
    toClient: {
      round: message(z.object({ seed: z.number().int().nonnegative(), countdownMs: z.number().int().nonnegative() }), delivery.reliable),
      // Someone else's press, passed on as the server heard it. Each must arrive; `n` puts them in order.
      moved: message(z.object({ playerId: z.string(), n: z.number().int().positive(), step: Step, car: Car }), delivery.acked),
    },
    snapshot: {
      hz: 15,
      schema: z.object({
        players: z.array(z.object({ id: z.string(), step: Step, crashedAt: Step.nullable() })),
      }),
    },
  },
})

export type CarIndex = 0 | 1
export type CarsInput = { n: number; step: number; car: CarIndex }
// A block: which lane (0 to 3, left to right), and where its front (the edge nearest the cars) is along the road.
export type Block = { lane: number; at: number }

// ---------------------------------------------------------------------------- the road

export function carsSpeed(seconds: number): number {
  return CARS_START_SPEED + CARS_ACCEL * seconds
}

// How far along the road the front of the cars is `step` steps in.
export function carsDistance(step: number): number {
  const seconds = (step * CARS_STEP_MS) / 1000
  return CARS_START_SPEED * seconds + (CARS_ACCEL * seconds * seconds) / 2
}

function secondsAt(distance: number): number {
  return (-CARS_START_SPEED + Math.sqrt(CARS_START_SPEED * CARS_START_SPEED + 2 * CARS_ACCEL * distance)) / CARS_ACCEL
}

// The least time between blocks on one side (edge to edge) at a speed: enough for a car to get clear of one block and
// across to its other lane before the next.
export function minGap(speed: number): number {
  return (CAR_LENGTH + FORGIVE * 2) / speed + LANE_CHANGE_MS / 1000 + 0.06
}

// The time between blocks on one side (edge to edge) `seconds` in, before the random part: tighter as it goes on.
function gapAt(seconds: number, random: number): number {
  const ramp = Math.min(1, seconds / RAMP_S)
  const gap = START_GAP_S + (TIGHT_GAP_S - START_GAP_S) * ramp
  const spread = START_SPREAD_S + (TIGHT_SPREAD_S - START_SPREAD_S) * ramp
  return Math.max(minGap(carsSpeed(seconds)), gap + random * spread)
}

// The blocks of a road, made as far ahead as they are wanted. Each side (two lanes) has its own stream of blocks; they
// are made in order along the road, whichever side is next.
export class Road {
  readonly blocks: Block[] = []
  private readonly random: () => number
  private readonly next: [number, number] = [700, 1_000]
  private readonly lastLane: [number, number] = [0, 3]

  constructor(seed: number) {
    this.random = seededRandom(seed)
  }

  ensure(distance: number): void {
    for (;;) {
      const side = this.next[0] <= this.next[1] ? 0 : 1
      const at = this.next[side]
      if (at >= distance) return
      const switching = this.random() < SWITCH_CHANCE
      const lane = switching ? (this.lastLane[side] === side * 2 ? side * 2 + 1 : side * 2) : this.lastLane[side]
      this.lastLane[side] = lane
      this.blocks.push({ lane, at })
      const seconds = secondsAt(at)
      this.next[side] = at + BLOCK_SIZE + carsSpeed(seconds) * gapAt(seconds, this.random())
    }
  }

  between(from: number, to: number): Block[] {
    this.ensure(to + 100)
    return this.blocks.filter((block) => block.at + BLOCK_SIZE >= from && block.at <= to)
  }
}

// ---------------------------------------------------------------------------- the cars

// Where a lane's middle is across the road.
export function laneCenter(lane: number): number {
  return (lane + 0.5) * CARS_LANE_WIDTH
}

export type CarsState = {
  step: number
  // Which of its two lanes each car is going to (0 the left one, 1 the right), and how far across it is (0 to 1).
  target: [number, number]
  position: [number, number]
  crashedAt: number | null
  // Which car hit a block, once one has.
  crashedCar: CarIndex | null
}

// The two cars over the road, a step at a time, with their presses. The page drives its own with it, and the server
// drives everyone's, the same.
export class CarsSim {
  // The left car starts in the left lane, the right car in the right one: as far apart as they go.
  readonly state: CarsState = { step: 0, target: [0, 1], position: [0, 1], crashedAt: null, crashedCar: null }
  private readonly inputs: CarsInput[] = []
  private nearest = 0

  constructor(private readonly road: Road) {}

  // A press, for a step not yet driven. Returns whether it was taken.
  add(input: CarsInput): boolean {
    if (input.step <= this.state.step) return false
    this.inputs.push(input)
    this.inputs.sort((a, b) => a.step - b.step || a.n - b.n)
    return true
  }

  runTo(step: number): void {
    const state = this.state
    const move = CARS_STEP_MS / LANE_CHANGE_MS
    while (state.step < step && state.crashedAt === null) {
      state.step += 1
      while (this.inputs.length > 0 && this.inputs[0].step <= state.step) {
        const car = this.inputs.shift()!.car
        state.target[car] = 1 - state.target[car]
      }
      for (const car of [0, 1] as const) {
        const towards = state.target[car]
        const at = state.position[car]
        state.position[car] = towards > at ? Math.min(towards, at + move) : Math.max(towards, at - move)
      }
      const hit = this.hits(carsDistance(state.step))
      if (hit !== null) {
        state.crashedAt = state.step
        state.crashedCar = hit
      }
    }
  }

  // Where a car is across the road now.
  carX(car: CarIndex): number {
    return laneCenter(car * 2 + this.state.position[car])
  }

  // Which car is on a block now, if either is.
  private hits(front: number): CarIndex | null {
    const back = front - CAR_LENGTH
    this.road.ensure(front + 400)
    const blocks = this.road.blocks
    // Blocks behind the cars are never looked at again.
    while (this.nearest < blocks.length && blocks[this.nearest].at + BLOCK_SIZE < back - 200) this.nearest += 1
    for (let index = this.nearest; index < blocks.length && blocks[index].at <= front; index += 1) {
      const block = blocks[index]
      if (block.at + FORGIVE >= front || block.at + BLOCK_SIZE - FORGIVE <= back) continue
      const car = block.lane < 2 ? 0 : 1
      if (Math.abs(this.carX(car) - laneCenter(block.lane)) < (CAR_WIDTH + BLOCK_SIZE) / 2 - FORGIVE) return car
    }
    return null
  }
}

export function carsStepAt(ms: number): number {
  return Math.max(0, Math.floor(ms / CARS_STEP_MS))
}

export function carsMetres(step: number): number {
  return Math.floor(carsDistance(step) / CARS_UNITS_PER_METRE)
}

// Whoever drove furthest first. Anyone still going at the end shares the win.
export function rankCars(players: ReadonlyArray<{ playerId: string; crashedAt: number | null }>, endStep: number): Standing[] {
  return rankStandings(players.map(({ playerId, crashedAt }) => ({
    playerId,
    score: crashedAt ?? endStep + 1,
    detail: crashedAt === null ? `Still going at ${carsMetres(endStep)} m` : `${carsMetres(crashedAt)} m`,
  })), 'higher')
}
