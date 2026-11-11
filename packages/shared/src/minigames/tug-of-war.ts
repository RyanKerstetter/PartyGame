import { z } from 'zod'
import { BracketSchema } from '../bracket.js'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message } from '../minigame.js'

// Tug of War: a knockout tournament of one-against-one pulls. Two players hold a rope with a ribbon in the middle, and
// every click pulls it a little towards the one who clicked. Whoever gets the ribbon past their line wins; if neither
// does in time, whoever has it on their side.
//
// The tournament runs as Slingshot's does (packages/shared/src/bracket.ts): every match of a round at once, with
// everyone not in one watching. Each page streams how many times its player has clicked this match (a count, so a lost
// message loses nothing), and the server moves the rope by the difference: no more than TUG_MAX_RATE clicks a second
// are counted, so holding a key or a script does no better than a quick hand. Each page moves the rope by its own
// clicks the moment they are made, and the server's count catches up.

export const TUG_WIDTH = 900
export const TUG_HEIGHT = 400
// How far the ribbon has to go from the middle to win, and how far each click pulls it.
export const TUG_WIN = 100
export const TUG_PULL = 3
// The most clicks a second that count, and a few more allowed in a burst.
export const TUG_MAX_RATE = 16
export const TUG_BURST = 3
export const TUG_MATCH_MS = 30_000
export const TUG_COUNTDOWN_MS = 3_000
export const TUG_BRACKET_MS = 6_000
// How long a round's results are shown before the bracket.
export const TUG_RESULT_MS = 2_500

export type Side = 0 | 1

const RunTime = z.number().int().nonnegative()

export const tugOfWar = defineMinigame({
  id: 'tug-of-war',
  name: 'Tug of War',
  summary: 'Knockout tournament: click faster than your opponent to pull the rope your way. Past your line, you win.',
  controls: 'Click (or press Space) as fast as you can. Each one pulls the rope a little towards you.',
  minPlayers: 2,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 30,
  protocol: {
    toServer: {
      // How many times the player has clicked in the match on (the tournament round's number says which), newest
      // sent up to 30 times a second.
      pull: message(z.object({ round: z.number().int().positive(), count: z.number().int().nonnegative().max(100_000) }), delivery.latest(30)),
    },
    toClient: {
      // The tournament so far and what is on (as in Slingshot): `version` says which is newest.
      bracket: message(z.object({
        version: z.number().int().nonnegative(),
        bracket: BracketSchema,
        phase: z.enum(['bracket', 'playing', 'done']),
        phaseFrom: RunTime,
        playFrom: RunTime,
      }), delivery.acked),
    },
    snapshot: {
      hz: 20,
      schema: z.object({
        elapsedMs: RunTime,
        matches: z.array(z.object({
          slot: z.number().int().nonnegative(),
          // The clicks counted for the first player of the match (on the left) and the second.
          pulls: z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]),
          winner: z.string().nullable(),
        })),
      }),
    },
  },
})

// Where the ribbon is: below 0 towards the first player (on the left), above towards the second, at most TUG_WIN
// either way.
export function ropeOf(pulls: readonly [number, number]): number {
  return Math.max(-TUG_WIN, Math.min(TUG_WIN, (pulls[1] - pulls[0]) * TUG_PULL))
}

// The most clicks that can count `ms` into a match.
export function clickCap(ms: number): number {
  return Math.floor((Math.max(0, ms) / 1000) * TUG_MAX_RATE) + TUG_BURST
}

// Who has won a match, if anyone: past their line, or, at the end of time, on their side (level, whoever clicked
// more; still level, `coin`).
export function tugWinner(pulls: readonly [number, number], timeUp: boolean, coin: () => Side): Side | null {
  const rope = ropeOf(pulls)
  if (rope <= -TUG_WIN) return 0
  if (rope >= TUG_WIN) return 1
  if (!timeUp) return null
  if (rope !== 0) return rope < 0 ? 0 : 1
  if (pulls[0] !== pulls[1]) return pulls[0] > pulls[1] ? 0 : 1
  return coin()
}
