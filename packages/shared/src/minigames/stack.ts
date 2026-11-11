import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'

// Tower Stack: everyone builds a tower of their own. A block slides from side to side above the top of it, and a
// click drops it there. Whatever hangs over the edge of the block below is cut off, so the tower gets narrower, and a
// block that misses altogether ends that player's tower. Each block slides a little faster than the last. The
// highest tower when everyone has missed (or the time is up) wins.
//
// Where a block slides is worked out from its layer and how long it has been sliding (`slideLeft`), the same on both
// sides. As in Split Second, the page times its own player: each drop says how long that block had been sliding, on
// the page, so the distance to the server does not count. The server works out where it landed from that, and the
// server's word is final. It only makes sure a player has not taken longer, all told, than it has been.

export const STACK_WIDTH = 600
export const STACK_LAYER = 22
export const STACK_BASE_WIDTH = 200
// How far either side of the board's middle the centre of a sliding block goes: as far as a block of the base's
// width can go and still touch the base, so even the first block can miss.
export const STACK_SWING = 200
export const STACK_COUNTDOWN_MS = 3_000
// How long everyone has to build, from GO.
export const STACK_MAX_MS = 40_000
// Allowance for timers on the two sides not firing exactly when asked.
export const STACK_SLACK_MS = 250
// How fast the first block slides (units a second), how much faster each one after it, and the fastest.
export const STACK_START_SPEED = 260
export const STACK_SPEED_STEP = 14
export const STACK_MAX_SPEED = 820
// A block dropped this close to dead on lands dead on, and nothing is cut.
export const STACK_PERFECT = 4

// A block, by where its left edge is and how wide it is.
export type Block = { left: number; width: number }

// What everyone builds on.
export const STACK_BASE: Block = { left: (STACK_WIDTH - STACK_BASE_WIDTH) / 2, width: STACK_BASE_WIDTH }

const Layer = z.number().int().min(1).max(10_000)

export const stack = defineMinigame({
  id: 'stack',
  name: 'Tower Stack',
  summary: 'Drop each sliding block onto your tower: what hangs over is cut off. The highest tower wins.',
  controls: 'Click, or press Space, to drop the sliding block. Line it up with the one below: overhang is cut off.',
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,
  protocol: {
    toServer: {
      // A block dropped: which one (the first is layer 1) and how long it had been sliding. Each must arrive, once,
      // and they can arrive in any order.
      drop: message(z.object({ layer: Layer, ms: z.number().finite().nonnegative().max(10 * 60_000) }), delivery.acked),
    },
    toClient: {
      round: message(z.object({
        countdownMs: z.number().int().nonnegative(),
        maxMs: z.number().int().positive(),
      }), delivery.reliable),
      // Where someone's block landed, as the server has it. A width of 0 is a miss: their tower is done.
      placed: message(z.object({
        playerId: z.string(),
        layer: Layer,
        left: z.number().finite(),
        width: z.number().finite().nonnegative(),
        perfect: z.boolean(),
      }), delivery.acked),
    },
  },
})

// How fast a layer's block slides, in units a second.
export function layerSpeed(layer: number): number {
  return Math.min(STACK_MAX_SPEED, STACK_START_SPEED + (layer - 1) * STACK_SPEED_STEP)
}

// Where the left edge of a sliding block `width` wide is after `ms`: its centre goes from STACK_SWING left of the
// board's middle to STACK_SWING right of it and back, starting from the left for odd layers and the right for even.
export function slideLeft(layer: number, width: number, ms: number): number {
  const span = STACK_SWING * 2
  const travelled = (layerSpeed(layer) * Math.max(0, ms)) / 1000
  const along = travelled % (span * 2)
  const position = along <= span ? along : span * 2 - along
  return STACK_WIDTH / 2 - STACK_SWING + (layer % 2 === 1 ? position : span - position) - width / 2
}

export type Drop = {
  // What is left on the tower, or null if it missed.
  block: Block | null
  perfect: boolean
  // The part cut off (all of it, for a miss), or null if nothing was.
  cut: Block | null
}

// A block as wide as `below`, dropped with its left edge at `left`: only the part over `below` stays.
export function dropBlock(below: Block, left: number): Drop {
  const offset = left - below.left
  if (Math.abs(offset) <= STACK_PERFECT) return { block: { ...below }, perfect: true, cut: null }
  const overlap = below.width - Math.abs(offset)
  if (overlap < 1) return { block: null, perfect: false, cut: { left, width: below.width } }
  return {
    block: { left: Math.max(left, below.left), width: overlap },
    perfect: false,
    cut: { left: offset > 0 ? below.left + below.width : left, width: below.width - overlap },
  }
}

export function rankStack(towers: ReadonlyArray<{ playerId: string; height: number }>): Standing[] {
  return rankStandings(towers.map(({ playerId, height }) => ({
    playerId,
    score: height,
    detail: `${height} block${height === 1 ? '' : 's'}`,
  })), 'higher')
}
