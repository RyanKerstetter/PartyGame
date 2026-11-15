import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'
import { seededRandom } from '../random.js'

// Duck Shoot: ducks fly up out of the reeds, zigzag about the sky for a few seconds and then fly off. Everyone shoots
// at the same ducks, and whoever hits one first gets it. The more players, the more ducks. Most ducks wins.
//
// Every duck's flight is worked out from a seed (`makeDucks`, `duckAt`), so the server sends only that, and each page
// draws the ducks exactly where the server has them now. A shot says when it was fired, by the page's estimate of the
// server's clock; the server looks where the ducks were then (up to DUCK_MAX_REWIND_MS ago, so lag does not cost a
// hit) and gives the duck to whoever's shot reaches it first.

export const DUCK_WIDTH = 960
export const DUCK_HEIGHT = 540
// The top of the reeds the ducks fly up from.
export const DUCK_REEDS = 470
export const DUCK_COUNTDOWN_MS = 3_000
export const DUCK_DURATION_MS = 45_000

// ---------------------------------------------------------------------------- how hard it is: change these

// How close to a duck's middle a shot has to be to hit it: the smaller, the harder. A duck is drawn about twice
// this wide.
export const DUCK_RADIUS = 18
// How many ducks fly in a game: this many, and this many more for each player.
export const DUCK_BASE_COUNT = 8
export const DUCK_PER_PLAYER = 15
// How fast ducks fly (units a second), from the slowest to the fastest.
export const DUCK_MIN_SPEED = 190
export const DUCK_MAX_SPEED = 340
// How long a duck flies about before it flies off, from the shortest to the longest (ms).
export const DUCK_MIN_FLY_MS = 3_500
export const DUCK_MAX_FLY_MS = 6_500
// How long a player must wait between shots.
export const DUCK_SHOT_COOLDOWN_MS = 350

// ---------------------------------------------------------------------------- the rest

// The furthest back the server looks for where the ducks were when a shot was fired.
export const DUCK_MAX_REWIND_MS = 250
// How fast a duck flies off, straight up.
const FLY_OFF_SPEED = 420
// The sky ducks zigzag in.
const SKY_LEFT = 30
const SKY_RIGHT = DUCK_WIDTH - 30
const SKY_TOP = 40

const Coordinate = z.number().finite().min(-100).max(DUCK_WIDTH + 100)
const RunTime = z.number().int().nonnegative()

export const duckShoot = defineMinigame({
  id: 'duck-shoot',
  name: 'Duck Shoot',
  summary: 'Ducks fly up from the reeds: click them before they fly off. First to hit one gets it. Most ducks wins.',
  controls: `Aim with the mouse and click to shoot (one shot every ${DUCK_SHOT_COOLDOWN_MS} ms). The ducks are small: aim for the body.`,
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,
  protocol: {
    toServer: {
      // Where the crosshair is, for everyone else to see.
      aim: message(z.object({ x: Coordinate, y: Coordinate }), delivery.latest(20)),
      // A shot, and when (ms into the run, by the page's estimate of the server's clock). It must arrive, once.
      shoot: message(z.object({ x: Coordinate, y: Coordinate, at: RunTime }), delivery.acked),
    },
    toClient: {
      // Someone shot: a flash where they did. Losing one costs nothing.
      shot: message(z.object({ playerId: z.string(), x: Coordinate, y: Coordinate }), delivery.unreliable),
    },
    snapshot: {
      hz: 20,
      schema: z.object({
        // How long the run has been going, which gives the page the server's time it started.
        elapsedMs: RunTime,
        seed: z.number().int().nonnegative(),
        players: z.array(z.object({ id: z.string(), x: z.number(), y: z.number(), score: z.number().int().nonnegative() })),
        // Every duck hit so far: which, by whom, and when (ms into the run).
        hits: z.array(z.tuple([z.number().int().nonnegative(), z.string(), RunTime])),
      }),
    },
  },
})

export type Duck = {
  id: number
  // When it flies up (ms into the run), from where, and how fast each way.
  spawnAt: number
  x: number
  vx: number
  vy: number
  flyMs: number
  // A bob up and down as it flies: how far, and how fast (radians a second).
  bob: number
  bobRate: number
}

export function duckCount(players: number): number {
  return DUCK_BASE_COUNT + DUCK_PER_PLAYER * Math.max(1, players)
}

// Every duck of a game, for its seed and how many play, in the order they fly up.
export function makeDucks(seed: number, players: number): Duck[] {
  const random = seededRandom(seed)
  const count = duckCount(players)
  const first = DUCK_COUNTDOWN_MS + 600
  // The last flies up with time enough left to be shot.
  const last = DUCK_COUNTDOWN_MS + DUCK_DURATION_MS - 3_500
  const ducks: Duck[] = []
  for (let id = 0; id < count; id += 1) {
    const slot = (last - first) / count
    const angle = (-150 + random() * 120) * (Math.PI / 180)
    const speed = DUCK_MIN_SPEED + random() * (DUCK_MAX_SPEED - DUCK_MIN_SPEED)
    ducks.push({
      id,
      spawnAt: Math.round(first + slot * id + random() * slot * 0.8),
      x: SKY_LEFT + 60 + random() * (SKY_RIGHT - SKY_LEFT - 120),
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      flyMs: DUCK_MIN_FLY_MS + random() * (DUCK_MAX_FLY_MS - DUCK_MIN_FLY_MS),
      bob: 6 + random() * 14,
      bobRate: 5 + random() * 6,
    })
  }
  return ducks
}

export type DuckPlace = {
  x: number
  y: number
  // Which way it faces: 1 right, -1 left.
  facing: number
  flyingOff: boolean
}

// A value bouncing between `min` and `max`, and which way it is going (1 or -1).
function bounce(value: number, min: number, max: number): [number, number] {
  const span = max - min
  const period = span * 2
  const along = (((value - min) % period) + period) % period
  return along <= span ? [min + along, 1] : [min + period - along, -1]
}

// Where a duck is `at` ms into the run: undefined before it flies up and once it has flown off.
export function duckAt(duck: Duck, at: number): DuckPlace | undefined {
  const flying = at - duck.spawnAt
  if (flying < 0) return undefined
  const within = Math.min(flying, duck.flyMs) / 1000
  const [x, xWay] = bounce(duck.x + duck.vx * within, SKY_LEFT, SKY_RIGHT)
  const [y] = bounce(DUCK_REEDS + duck.vy * within, SKY_TOP, DUCK_REEDS)
  const bobbing = y + Math.sin(within * duck.bobRate) * duck.bob * Math.min(1, within * 2)
  const facing = Math.sign(duck.vx || 1) * xWay
  if (flying <= duck.flyMs) return { x, y: bobbing, facing, flyingOff: false }
  const up = bobbing - (FLY_OFF_SPEED * (flying - duck.flyMs)) / 1000
  return up < -40 ? undefined : { x, y: up, facing, flyingOff: true }
}

// The duck a shot at (x, y) hits `at` ms into the run, if any: the nearest in reach that is flying and not hit.
export function duckHit(ducks: readonly Duck[], hit: ReadonlySet<number>, x: number, y: number, at: number): Duck | undefined {
  let nearest: Duck | undefined
  let nearestDistance = DUCK_RADIUS
  for (const duck of ducks) {
    if (hit.has(duck.id) || duck.spawnAt > at) continue
    const place = duckAt(duck, at)
    if (!place) continue
    const distance = Math.hypot(place.x - x, place.y - y)
    if (distance <= nearestDistance) {
      nearest = duck
      nearestDistance = distance
    }
  }
  return nearest
}

export function rankDucks(scores: ReadonlyArray<{ playerId: string; score: number }>): Standing[] {
  return rankStandings(scores.map(({ playerId, score }) => ({
    playerId,
    score,
    detail: `${score} duck${score === 1 ? '' : 's'}`,
  })), 'higher')
}
