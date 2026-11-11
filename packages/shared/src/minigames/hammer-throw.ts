import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'
import { seededRandom } from '../random.js'

// Hammer Throw: three throws each, everyone at once on a field of their own (with everyone else's throws marked on
// it). Hold to spin: the hammer whirls round faster and faster for as long as it is held. Let go to throw: it flies
// off the way it was going at that moment, as far as it was going fast. It has to land between the two lines of the
// throwing sector, or it is a foul and counts for nothing, and only one let go of dead centre goes its full distance.
// The longer the spin, the further it can go, but the faster the hammer comes round and the shorter the moment to let
// go: hold on too long and it is let go of anyway. The longest fair throw wins.
//
// Where the hammer is and how fast it goes are worked out from how long the throw was held (`throwOf`), the same on
// both sides. As in Split Second, the page times its own player, from the press to the release (the events' own time
// stamps), so how far a player is from the server does not count; the server works out the throw from that hold, and
// only makes sure no player has held for longer, all told, than there has been time. Each throw starts from another
// place on the circle (from a seed), so there is no one hold time to learn.

export const HAMMER_THROWS = 3
export const HAMMER_COUNTDOWN_MS = 3_000
// How long everyone has for all their throws, from GO.
export const HAMMER_TIME_MS = 30_000
// Allowance for timers on the two sides not firing exactly when asked.
export const HAMMER_SLACK_MS = 300
// A throw held this long is let go of anyway.
export const HAMMER_MAX_HOLD_MS = 6_500
// How fast the spin speeds up (radians a second, each second held): after 4 s, two turns a second.
export const HAMMER_SPIN_UP = 3.2
// How far a throw goes for each radian a second it was going round, let go of dead centre (metres).
export const HAMMER_METRES_PER_SPEED = 4.4
// How much of its distance a throw let go of at the very edge of the sector loses (less, the nearer the middle).
export const HAMMER_EDGE_LOSS = 0.3
// The throwing sector: this wide (radians), straight up the field.
export const HAMMER_SECTOR = (40 * Math.PI) / 180
export const HAMMER_FIELD_DIRECTION = Math.PI / 2

const ThrowNumber = z.number().int().min(1).max(HAMMER_THROWS)

export const hammerThrow = defineMinigame({
  id: 'hammer-throw',
  name: 'Hammer Throw',
  summary: 'Hold to spin up, and let go at just the right moment to throw as far as you can inside the lines.',
  controls: 'Hold Space (or the mouse button) to spin, faster the longer you hold; let go to throw it up the middle.',
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,
  protocol: {
    toServer: {
      // A throw: which (in order), and how long it was held, on the page. It must arrive, once.
      throw: message(z.object({ n: ThrowNumber, holdMs: z.number().finite().nonnegative().max(HAMMER_MAX_HOLD_MS) }), delivery.acked),
    },
    toClient: {
      begin: message(z.object({
        seed: z.number().int().nonnegative(),
        countdownMs: z.number().int().nonnegative(),
        timeMs: z.number().int().positive(),
      }), delivery.reliable),
      // Where someone's throw went, as the server worked it out.
      thrown: message(z.object({
        playerId: z.string(),
        n: ThrowNumber,
        direction: z.number().finite(),
        distance: z.number().finite().nonnegative(),
        fair: z.boolean(),
      }), delivery.reliable),
    },
  },
})

// How fast the hammer is going after being held `holdMs` (radians a second): faster and faster.
export function spinRate(holdMs: number): number {
  return (HAMMER_SPIN_UP * Math.max(0, holdMs)) / 1000
}

// Where the hammer is on its circle after being held `holdMs`, having started at `start` (radians, anticlockwise from
// the right, looking down on the field with it running up).
export function spinAngle(start: number, holdMs: number): number {
  const seconds = Math.max(0, holdMs) / 1000
  return start + (HAMMER_SPIN_UP * seconds * seconds) / 2
}

// The furthest a throw can go: let go of dead centre at the last moment.
export const HAMMER_MAX_DISTANCE = HAMMER_METRES_PER_SPEED * spinRate(HAMMER_MAX_HOLD_MS)

// Where a throw's hammer starts on the circle: somewhere new each throw.
export function throwStart(seed: number, n: number): number {
  return seededRandom((seed ^ Math.imul(n, 0x9e3779b1)) >>> 0)() * Math.PI * 2
}

export type Throw = { direction: number; distance: number; fair: boolean }

// A throw let go after `holdMs`: it flies off along the circle (the hammer goes round anticlockwise), as far as it
// was going fast, less the further from dead centre it went, and is fair if it goes between the sector's lines.
export function throwOf(seed: number, n: number, holdMs: number): Throw {
  const direction = spinAngle(throwStart(seed, n), holdMs) + Math.PI / 2
  const off = Math.atan2(Math.sin(direction - HAMMER_FIELD_DIRECTION), Math.cos(direction - HAMMER_FIELD_DIRECTION))
  const fair = Math.abs(off) <= HAMMER_SECTOR / 2
  const aim = Math.min(1, Math.abs(off) / (HAMMER_SECTOR / 2))
  const distance = HAMMER_METRES_PER_SPEED * spinRate(holdMs) * (1 - HAMMER_EDGE_LOSS * aim * aim)
  return { direction: Math.atan2(Math.sin(direction), Math.cos(direction)), distance: Math.round(distance * 100) / 100, fair }
}

// The longest fair throw first. Anyone with none comes last.
export function rankThrows(records: ReadonlyArray<{ playerId: string; throws: readonly Throw[] }>): Standing[] {
  return rankStandings(records.map(({ playerId, throws }) => {
    const fair = throws.filter((each) => each.fair)
    if (fair.length === 0) return { playerId, score: null, detail: throws.length === 0 ? 'No throws' : 'No fair throw' }
    const best = Math.max(...fair.map((each) => each.distance))
    return { playerId, score: best, detail: `${best.toFixed(2)} m` }
  }), 'higher')
}
