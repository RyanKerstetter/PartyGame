import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'
import { newSeed, seededRandom } from '../random.js'

// Estimation: three rounds of guessing by eye, one of each kind in a random order. A cluster of dots flashes up:
// how many were there? An angle is shown: make one the same. A line is shown: make one as long. Each is shown for a
// moment and hidden before anyone guesses, and the angle and line are made again turned another way, so nobody can
// just line theirs up. How far off each guess is counts as a share of the real answer; the least off, all told, wins.
//
// The server picks each round's answer and a seed for where things are drawn (so every page draws the same dots),
// sends them, and each page shows and hides them on its own clock from when the round arrives.

export const ESTIMATE_ROUNDS = 3
export const ESTIMATE_WIDTH = 640
export const ESTIMATE_HEIGHT = 400
export type EstimateKind = 'dots' | 'angle' | 'length'
export const ESTIMATE_KINDS: readonly EstimateKind[] = ['dots', 'angle', 'length']

// A round: a moment to get ready, the thing shown for a moment, then time to guess. Then the answers, for a while.
export const ESTIMATE_READY_MS = 1_500
export const ESTIMATE_SHOW_MS: Readonly<Record<EstimateKind, number>> = { dots: 1_500, angle: 2_000, length: 2_000 }
export const ESTIMATE_GUESS_MS = 12_000
export const ESTIMATE_REVEAL_MS = 5_000
export const ESTIMATE_SLACK_MS = 400

// What each kind's answer can be: dots, degrees, and board units.
export const ESTIMATE_RANGES: Readonly<Record<EstimateKind, { min: number; max: number }>> = {
  dots: { min: 15, max: 150 },
  angle: { min: 20, max: 160 },
  length: { min: 90, max: 520 },
}
// The most a guess can be, for each kind.
export const ESTIMATE_GUESS_LIMITS: Readonly<Record<EstimateKind, { min: number; max: number }>> = {
  dots: { min: 0, max: 999 },
  angle: { min: 0, max: 180 },
  length: { min: 10, max: 600 },
}
export const DOT_RADIUS = 5
// A guess this far off, or more, counts as this far off (as does no guess at all).
export const ESTIMATE_WORST = 100

const Round = z.number().int().min(1).max(ESTIMATE_ROUNDS)
const Kind = z.enum(['dots', 'angle', 'length'])

export const estimation = defineMinigame({
  id: 'estimation',
  name: 'Estimation',
  summary: 'Something flashes up (dots, an angle, a line): guess how many, or make one the same. Closest wins.',
  controls: 'Dots: type how many and press Enter. Angle and line: drag the slider until yours matches, then lock it in.',
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,
  protocol: {
    toServer: {
      guess: message(z.object({ round: Round, value: z.number().finite() }), delivery.acked),
    },
    toClient: {
      round: message(z.object({
        round: Round,
        kind: Kind,
        truth: z.number().int(),
        seed: z.number().int().nonnegative(),
        readyMs: z.number().int().nonnegative(),
        showMs: z.number().int().positive(),
        guessMs: z.number().int().positive(),
      }), delivery.reliable),
      // Someone has guessed (not what).
      guessed: message(z.object({ round: Round, playerId: z.string() }), delivery.reliable),
      reveal: message(z.object({
        round: Round,
        kind: Kind,
        truth: z.number().int(),
        guesses: z.array(z.object({ playerId: z.string(), value: z.number().nullable(), off: z.number() })),
      }), delivery.reliable),
    },
  },
})

export type EstimateRound = { kind: EstimateKind; truth: number; seed: number }

// The rounds of a game: one of each kind, in a random order, each with its answer and a seed for its drawing.
export function pickRounds(random: () => number): EstimateRound[] {
  const kinds = [...ESTIMATE_KINDS]
  for (let index = kinds.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1))
    ;[kinds[index], kinds[other]] = [kinds[other], kinds[index]]
  }
  return kinds.map((kind) => {
    const { min, max } = ESTIMATE_RANGES[kind]
    return { kind, truth: min + Math.floor(random() * (max - min + 1)), seed: newSeed(random) }
  })
}

// How far off a guess is, as a share (out of 100) of the answer: at most ESTIMATE_WORST, which no guess also counts as.
export function percentOff(guess: number | null, truth: number): number {
  if (guess === null || !Number.isFinite(guess)) return ESTIMATE_WORST
  return Math.min(ESTIMATE_WORST, Math.round((Math.abs(guess - truth) / truth) * 1000) / 10)
}

// Where `count` dots go: scattered over an oval in the middle of the board, none touching.
export function dotLayout(seed: number, count: number): Array<[number, number]> {
  const random = seededRandom(seed)
  const dots: Array<[number, number]> = []
  const gap = DOT_RADIUS * 2 + 3
  for (let attempt = 0; dots.length < count && attempt < count * 200; attempt += 1) {
    const angle = random() * Math.PI * 2
    const along = Math.sqrt(random())
    const x = ESTIMATE_WIDTH / 2 + Math.cos(angle) * along * 280
    const y = ESTIMATE_HEIGHT / 2 + Math.sin(angle) * along * 170
    if (dots.every(([ox, oy]) => Math.hypot(ox - x, oy - y) >= gap)) dots.push([x, y])
  }
  return dots
}

// Where an angle is drawn: its corner, and which way its first arm points (radians).
export function angleLayout(seed: number): { x: number; y: number; turn: number } {
  const random = seededRandom(seed)
  return { x: ESTIMATE_WIDTH / 2 + (random() - 0.5) * 120, y: ESTIMATE_HEIGHT / 2 + (random() - 0.5) * 60, turn: random() * Math.PI * 2 }
}

// Where a line `length` long is drawn: tilted a little, and somewhere it fits on the board.
export function lineLayout(seed: number, length: number): { x1: number; y1: number; x2: number; y2: number } {
  const random = seededRandom(seed)
  const tilt = (random() - 0.5) * (Math.PI / 2.5)
  const dx = (Math.cos(tilt) * length) / 2
  const dy = (Math.sin(tilt) * length) / 2
  const roomX = Math.max(0, ESTIMATE_WIDTH / 2 - 30 - Math.abs(dx))
  const roomY = Math.max(0, ESTIMATE_HEIGHT / 2 - 30 - Math.abs(dy))
  const cx = ESTIMATE_WIDTH / 2 + (random() * 2 - 1) * roomX
  const cy = ESTIMATE_HEIGHT / 2 + (random() * 2 - 1) * roomY
  return { x1: cx - dx, y1: cy - dy, x2: cx + dx, y2: cy + dy }
}

// The least off, all told, first.
export function rankEstimates(records: ReadonlyArray<{ playerId: string; offs: readonly number[] }>, rounds: number): Standing[] {
  return rankStandings(records.map(({ playerId, offs }) => {
    const total = offs.reduce((sum, off) => sum + off, 0) + Math.max(0, rounds - offs.length) * ESTIMATE_WORST
    return { playerId, score: Math.round(total * 10) / 10, detail: `${(total / Math.max(1, rounds)).toFixed(1)}% off on average` }
  }), 'lower')
}
