import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'

// Chaos Circuit: a top-down race of three laps. The cars are light and loose: they slide in the corners, bounce off
// the barriers, and crash into each other hard enough to spin. The first to finish three laps wins; everyone else has
// a little while to finish after them, and is then placed by how far round they got.
//
// The netcode is Coin Rush's: the server drives every car from the input each page streams, and each page predicts
// its own car (`stepCar`, which knows the track's barriers but not the other cars: the server's crashes come in the
// snapshots, eased in). How far round a car is (`progress`) is counted along the track's middle line, so going the
// wrong way takes it off again, and the barriers leave no short cuts.

export const CIRCUIT_WIDTH = 1200
export const CIRCUIT_HEIGHT = 800
// Half the track's width.
export const CIRCUIT_HALF_WIDTH = 64
export const CAR_RADIUS = 15
export const CAR_LENGTH = 32
export const CAR_WIDTH = 18
export const CIRCUIT_LAPS = 3
export const CIRCUIT_COUNTDOWN_MS = 3_000
// Once someone has finished, everyone else has this long to.
export const CIRCUIT_FINISH_WAIT_MS = 15_000
export const CIRCUIT_MAX_MS = 240_000

// How the cars handle. Speeds in units a second; `GRIP` and `DRAG` are how much of the sideways and forward speed go
// each second; steering is in radians a second at full lock.
const ACCEL = 600
const BRAKE = 950
const REVERSE_ACCEL = 320
const REVERSE_MAX = 170
const DRAG = 1.35
const GRIP = 6.5
const STEER = 3.1
const SPIN_DRAG = 3.5
// How much speed into a barrier it bounces back with, and how hard a crash between cars is, and how much it spins.
const BARRIER_BOUNCE = 0.45
const CAR_BOUNCE = 0.85
const CRASH_SPIN = 0.011
// A knock harder than this (units a second) counts as a crash, for the sound.
export const CIRCUIT_CRASH_SPEED = 90
const STEP_SECONDS = 1 / 120

// The top speed the cars reach (where the drag matches the engine), for the engine's sound.
export const CAR_TOP_SPEED = ACCEL / DRAG

// ---------------------------------------------------------------------------- the track

// The track goes through these points, smoothly, round and back to the first, which is where the start line is.
// No two stretches of it come within a track's width of each other, or the barriers between them would be missing.
const CORNERS: ReadonlyArray<readonly [number, number]> = [
  [170, 420], [210, 190], [450, 105], [690, 230], [930, 105], [1100, 220],
  [1080, 450], [900, 520], [860, 690], [600, 720], [430, 590], [260, 690],
]
const SAMPLES_PER_CORNER = 24

// The middle line of the track, as points close enough together to treat as straight between.
export const TRACK: ReadonlyArray<{ x: number; y: number }> = (() => {
  const points: Array<{ x: number; y: number }> = []
  const count = CORNERS.length
  for (let corner = 0; corner < count; corner += 1) {
    const [p0, p1, p2, p3] = [corner - 1, corner, corner + 1, corner + 2].map((index) => CORNERS[(index + count) % count])
    for (let sample = 0; sample < SAMPLES_PER_CORNER; sample += 1) {
      // A Catmull-Rom curve from p1 to p2.
      const t = sample / SAMPLES_PER_CORNER
      const t2 = t * t
      const t3 = t2 * t
      const along = (a: number, b: number, c: number, d: number): number =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3)
      points.push({ x: along(p0[0], p1[0], p2[0], p3[0]), y: along(p0[1], p1[1], p2[1], p3[1]) })
    }
  }
  return points
})()
export const TRACK_SAMPLES = TRACK.length

export type Car = {
  x: number
  y: number
  angle: number
  vx: number
  vy: number
  spin: number
  // The point of the middle line it is nearest, and how far round it has got, in points (a lap is TRACK_SAMPLES).
  index: number
  progress: number
}
export type CarInput = { throttle: number; steer: number }

const Axis = z.number().finite().min(-1).max(1)

export const chaosCircuit = defineMinigame({
  id: 'chaos-circuit',
  name: 'Chaos Circuit',
  summary: `A ${CIRCUIT_LAPS}-lap race of light, slidey cars that crash into each other and spin. First across the line wins.`,
  controls: 'W or ↑ to accelerate, S or ↓ to brake and reverse, A/D or ←/→ to steer.',
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 60,
  protocol: {
    toServer: {
      // Set every frame, the newest sent up to 60 times a second, `seq` numbering each change (see Coin Rush).
      input: message(z.object({ seq: z.number().int().nonnegative(), throttle: Axis, steer: Axis }), delivery.latest(60)),
    },
    toClient: {},
    snapshot: {
      hz: 20,
      schema: z.object({
        elapsedMs: z.number().int().nonnegative(),
        cars: z.array(z.object({
          id: z.string(),
          x: z.number(),
          y: z.number(),
          angle: z.number(),
          vx: z.number(),
          vy: z.number(),
          spin: z.number(),
          index: z.number().int().nonnegative(),
          progress: z.number(),
          seq: z.number().int().nonnegative(),
          ms: z.number().int().nonnegative(),
          // When they finished (ms into the run), or null.
          finishedAt: z.number().int().nonnegative().nullable(),
          // How many times they have crashed into another car, and into the barrier.
          crashes: z.number().int().nonnegative(),
          knocks: z.number().int().nonnegative(),
        })),
      }),
    },
  },
})

// Where on the middle line a point is nearest, looking near `hint` (a car never goes far in a step).
export function nearestOnTrack(x: number, y: number, hint: number, reach = 14): { index: number; t: number; px: number; py: number; distance: number } {
  let best = { index: hint, t: 0, px: TRACK[hint].x, py: TRACK[hint].y, distance: Number.POSITIVE_INFINITY }
  for (let offset = -reach; offset <= reach; offset += 1) {
    const index = (hint + offset + TRACK_SAMPLES * 4) % TRACK_SAMPLES
    const a = TRACK[index]
    const b = TRACK[(index + 1) % TRACK_SAMPLES]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const lengthSquared = dx * dx + dy * dy
    const t = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / lengthSquared))
    const px = a.x + dx * t
    const py = a.y + dy * t
    const distance = Math.hypot(x - px, y - py)
    if (distance < best.distance) best = { index, t, px, py, distance }
  }
  return best
}

// The way the track goes at one of its points.
export function trackHeading(index: number): number {
  const a = TRACK[(index - 1 + TRACK_SAMPLES) % TRACK_SAMPLES]
  const b = TRACK[(index + 1) % TRACK_SAMPLES]
  return Math.atan2(b.y - a.y, b.x - a.x)
}

// Where everyone starts: two by two behind the start line, facing the way round.
export function gridPositions(count: number): Car[] {
  return Array.from({ length: count }, (_, place) => {
    const back = 3 + Math.floor(place / 2) * 3
    const index = TRACK_SAMPLES - back
    const heading = trackHeading(index)
    const side = place % 2 === 0 ? -1 : 1
    return {
      x: TRACK[index].x - Math.sin(heading) * side * 24,
      y: TRACK[index].y + Math.cos(heading) * side * 24,
      angle: heading,
      vx: 0,
      vy: 0,
      spin: 0,
      index,
      progress: -back,
    }
  })
}

// What a step of driving did, for the server to count.
export type Knocks = { barrier: number }

// A car after `ms` of its input: the engine, brakes, steering, grip, and the barriers. The server drives every car
// with this, and the page predicts its own.
export function stepCar(start: Car, input: CarInput, ms: number, knocks?: Knocks): Car {
  const car = { ...start }
  const steps = Math.max(1, Math.round(ms / 1000 / STEP_SECONDS))
  const dt = ms / 1000 / steps
  const throttle = Math.min(1, Math.max(-1, input.throttle))
  const steer = Math.min(1, Math.max(-1, input.steer))
  for (let step = 0; step < steps; step += 1) {
    const fx = Math.cos(car.angle)
    const fy = Math.sin(car.angle)
    let forward = car.vx * fx + car.vy * fy
    let sideways = -car.vx * fy + car.vy * fx
    if (throttle > 0) forward += ACCEL * throttle * dt
    else if (throttle < 0) {
      if (forward > 20) forward += BRAKE * throttle * dt
      else forward = Math.max(-REVERSE_MAX, forward + REVERSE_ACCEL * throttle * dt)
    }
    forward *= 1 - DRAG * dt
    sideways *= 1 - GRIP * dt
    // Steering turns the car as it rolls (backwards, the other way), and a spin from a crash dies away.
    const rolling = Math.max(-1, Math.min(1, forward / 140))
    car.angle += (steer * STEER * rolling + car.spin) * dt
    car.spin *= 1 - SPIN_DRAG * dt
    const nfx = Math.cos(car.angle)
    const nfy = Math.sin(car.angle)
    car.vx = forward * nfx - sideways * nfy
    car.vy = forward * nfy + sideways * nfx
    car.x += car.vx * dt
    car.y += car.vy * dt
    keepOnTrack(car, knocks)
  }
  car.angle = Math.atan2(Math.sin(car.angle), Math.cos(car.angle))
  return car
}

// The barriers: a car past the edge of the track is put back on it and bounces off. Then how far round it is.
function keepOnTrack(car: Car, knocks?: Knocks): void {
  const near = nearestOnTrack(car.x, car.y, car.index)
  const limit = CIRCUIT_HALF_WIDTH - CAR_RADIUS
  if (near.distance > limit) {
    const nx = (car.x - near.px) / near.distance
    const ny = (car.y - near.py) / near.distance
    car.x = near.px + nx * limit
    car.y = near.py + ny * limit
    const into = car.vx * nx + car.vy * ny
    if (into > 0) {
      car.vx -= (1 + BARRIER_BOUNCE) * into * nx
      car.vy -= (1 + BARRIER_BOUNCE) * into * ny
      // Scraping along it slows the car a little too.
      car.vx *= 0.97
      car.vy *= 0.97
      if (knocks && into > CIRCUIT_CRASH_SPEED) knocks.barrier += 1
    }
  }
  let moved = near.index - car.index
  car.index = near.index
  if (moved > TRACK_SAMPLES / 2) moved -= TRACK_SAMPLES
  if (moved < -TRACK_SAMPLES / 2) moved += TRACK_SAMPLES
  car.progress += moved
}

// Two cars that touch crash: they bounce apart, and a knock from the side spins a car. Returns how hard it was (0 if
// they did not touch).
export function crashCars(a: Car, b: Car): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const distance = Math.hypot(dx, dy)
  if (distance >= CAR_RADIUS * 2) return 0
  const nx = distance > 0 ? dx / distance : 1
  const ny = distance > 0 ? dy / distance : 0
  const overlap = (CAR_RADIUS * 2 - distance) / 2
  a.x -= nx * overlap
  a.y -= ny * overlap
  b.x += nx * overlap
  b.y += ny * overlap
  const closing = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny
  if (closing >= 0) return 0
  const impulse = (-(1 + CAR_BOUNCE) * closing) / 2
  a.vx -= impulse * nx
  a.vy -= impulse * ny
  b.vx += impulse * nx
  b.vy += impulse * ny
  // Hit side on, a car spins; hit end on, it hardly does.
  a.spin -= impulse * CRASH_SPIN * (Math.cos(a.angle) * ny - Math.sin(a.angle) * nx)
  b.spin += impulse * CRASH_SPIN * (Math.cos(b.angle) * ny - Math.sin(b.angle) * nx)
  return -closing
}

// Which lap a car is on (1 to CIRCUIT_LAPS), from how far round it is.
export function lapOf(progress: number): number {
  return Math.min(CIRCUIT_LAPS, Math.max(1, Math.floor(progress / TRACK_SAMPLES) + 1))
}

export function hasFinished(progress: number): boolean {
  return progress >= CIRCUIT_LAPS * TRACK_SAMPLES
}

// Who has finished, quickest first, then everyone else by how far round they got.
export function rankRace(cars: ReadonlyArray<{ playerId: string; finishedAt: number | null; progress: number }>): Standing[] {
  return rankStandings(cars.map(({ playerId, finishedAt, progress }) => ({
    playerId,
    score: finishedAt ?? 1e9 - Math.round(progress * 100),
    detail: finishedAt !== null
      ? `Finished in ${((finishedAt - CIRCUIT_COUNTDOWN_MS) / 1000).toFixed(2)} s`
      : `On lap ${lapOf(progress)} of ${CIRCUIT_LAPS}`,
  })), 'lower')
}
