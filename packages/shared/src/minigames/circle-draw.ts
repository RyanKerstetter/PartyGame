import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'

// Perfect Circle: a circle's outline is shown for a moment and then taken away, and everyone draws it from memory in
// one stroke. The roundest drawing of the right size wins (where on the board it is drawn does not matter).
//
// Everything is in board units: the board is CIRCLE_BOARD_SIZE across whatever size it is shown at.

export const CIRCLE_BOARD_SIZE = 600
export const CIRCLE_MIN_RADIUS = 70
export const CIRCLE_MAX_RADIUS = 230
export const CIRCLE_COUNTDOWN_MS = 3_000
export const CIRCLE_SHOW_MS = 2_500
export const CIRCLE_DRAW_MS = 10_000
// How long after drawing time the server waits for drawings still on their way.
export const CIRCLE_GRACE_MS = 3_000
// A stroke is sent as at most this many points, evenly spaced along it, which is plenty for a circle and keeps the
// message (and the reveal, which has everyone's) small.
export const CIRCLE_MAX_POINTS = 160
// How a stroke is measured: this many points, evenly spaced, and this many slices of the circle to go round.
export const CIRCLE_SCORE_POINTS = 128
export const CIRCLE_COVERAGE_SLICES = 36
// How hard each kind of error is marked down: the mean wobble, as a share of the radius, and how far off the size is.
export const CIRCLE_ROUNDNESS_PENALTY = 5
export const CIRCLE_SIZE_PENALTY = 2
export const CIRCLE_ROUNDNESS_WEIGHT = 0.6

const BOARD_MARGIN = 200
const Coordinate = z.number().finite().min(-BOARD_MARGIN).max(CIRCLE_BOARD_SIZE + BOARD_MARGIN)
export const PointSchema = z.tuple([Coordinate, Coordinate])
export type Point = [number, number]

export const CircleScoreSchema = z.object({
  // Out of 100.
  score: z.number(),
  // Each part out of 1: how round it is, how near the size it is, and how much of the way round it goes.
  roundness: z.number(),
  size: z.number(),
  coverage: z.number(),
  // The radius of the circle it is nearest to.
  radius: z.number(),
})
export type CircleScore = z.infer<typeof CircleScoreSchema>

export const circleDraw = defineMinigame({
  id: 'circle-draw',
  name: 'Perfect Circle',
  summary: 'A circle flashes up and disappears. Draw it from memory in one stroke. The roundest circle of the right size wins.',
  controls: 'Hold the mouse button (or your finger) down and draw one stroke. Letting go hands it in.',
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,
  protocol: {
    toServer: {
      stroke: message(z.object({ points: z.array(PointSchema).max(CIRCLE_MAX_POINTS) }), delivery.acked),
    },
    toClient: {
      round: message(z.object({
        radius: z.number().positive(),
        center: PointSchema,
        countdownMs: z.number().int().nonnegative(),
        showMs: z.number().int().positive(),
        drawMs: z.number().int().positive(),
      }), delivery.reliable),
      submitted: message(z.object({ playerId: z.string() }), delivery.reliable),
      // Everyone's drawing at once is several kilobytes, too much to send ten times over: acknowledged instead.
      reveal: message(z.object({
        radius: z.number().positive(),
        center: PointSchema,
        drawings: z.array(z.object({
          playerId: z.string(),
          points: z.array(PointSchema),
          score: CircleScoreSchema.nullable(),
        })),
      }), delivery.acked),
    },
  },
})

export function pickRadius(random: () => number): number {
  return Math.round(CIRCLE_MIN_RADIUS + random() * (CIRCLE_MAX_RADIUS - CIRCLE_MIN_RADIUS))
}

// `count` points evenly spaced along the stroke, from its first point to its last. A stroke with no length is its
// first point.
export function resampleStroke(points: readonly Point[], count: number): Point[] {
  if (points.length === 0) return []
  let length = 0
  for (let index = 1; index < points.length; index += 1) length += distance(points[index - 1], points[index])
  if (length === 0 || count < 2) return [points[0]]
  const spacing = length / (count - 1)
  const result: Point[] = [points[0]]
  let carried = 0
  for (let index = 1; index < points.length && result.length < count; index += 1) {
    const [ax, ay] = points[index - 1]
    const [bx, by] = points[index]
    const segment = distance(points[index - 1], points[index])
    let along = spacing - carried
    while (along <= segment && result.length < count) {
      const t = along / segment
      result.push([ax + (bx - ax) * t, ay + (by - ay) * t])
      along += spacing
    }
    carried = segment - (along - spacing)
  }
  if (result.length < count) result.push(points[points.length - 1])
  return result
}

// The circle nearest to the points, by least squares (the algebraic fit, worked from the points' middle so it stays
// accurate). Nothing for points that are all in a line, or too few to say.
export function fitCircle(points: readonly Point[]): { cx: number; cy: number; r: number } | undefined {
  const n = points.length
  if (n < 3) return undefined
  let mx = 0
  let my = 0
  for (const [x, y] of points) {
    mx += x
    my += y
  }
  mx /= n
  my /= n
  let suu = 0
  let svv = 0
  let suv = 0
  let suuu = 0
  let svvv = 0
  let suvv = 0
  let svuu = 0
  for (const [x, y] of points) {
    const u = x - mx
    const v = y - my
    suu += u * u
    svv += v * v
    suv += u * v
    suuu += u * u * u
    svvv += v * v * v
    suvv += u * v * v
    svuu += v * u * u
  }
  const det = suu * svv - suv * suv
  if (Math.abs(det) < 1e-9 * Math.max(1, suu * svv)) return undefined
  const bu = (suuu + suvv) / 2
  const bv = (svvv + svuu) / 2
  const uc = (bu * svv - bv * suv) / det
  const vc = (bv * suu - bu * suv) / det
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n)
  if (!Number.isFinite(r)) return undefined
  return { cx: uc + mx, cy: vc + my, r }
}

// How good a drawing of a circle of `targetRadius` is: how round it is (its mean distance from the circle it is
// nearest to, as a share of that circle's radius), how near that circle's size is to the target, and how far round it
// goes (the share of slices of the circle it passes through). Nothing for a stroke too small or straight to be a
// circle at all.
export function scoreCircle(points: readonly Point[], targetRadius: number): CircleScore | null {
  const even = resampleStroke(points, CIRCLE_SCORE_POINTS)
  if (even.length < 8) return null
  const fit = fitCircle(even)
  if (!fit || fit.r < 5 || fit.r > CIRCLE_BOARD_SIZE * 4) return null

  let wobble = 0
  const slices = new Set<number>()
  for (const [x, y] of even) {
    const dx = x - fit.cx
    const dy = y - fit.cy
    wobble += Math.abs(Math.hypot(dx, dy) - fit.r)
    const angle = Math.atan2(dy, dx) + Math.PI
    slices.add(Math.min(CIRCLE_COVERAGE_SLICES - 1, Math.floor((angle / (2 * Math.PI)) * CIRCLE_COVERAGE_SLICES)))
  }
  const roundness = clamp01(1 - (wobble / even.length / fit.r) * CIRCLE_ROUNDNESS_PENALTY)
  const size = clamp01(1 - (Math.abs(fit.r - targetRadius) / targetRadius) * CIRCLE_SIZE_PENALTY)
  const coverage = slices.size / CIRCLE_COVERAGE_SLICES
  const quality = CIRCLE_ROUNDNESS_WEIGHT * roundness + (1 - CIRCLE_ROUNDNESS_WEIGHT) * size
  const score = Math.round(1000 * coverage * coverage * quality) / 10
  return { score, roundness, size, coverage, radius: fit.r }
}

export function rankCircles(
  drawings: ReadonlyArray<{ playerId: string; score: CircleScore | null; drew: boolean }>,
): Standing[] {
  return rankStandings(drawings.map(({ playerId, score, drew }) => ({
    playerId,
    score: score ? score.score : drew ? 0 : null,
    detail: score
      ? `${score.score.toFixed(1)} points`
      : drew ? 'Not a circle' : 'Did not draw',
  })), 'higher')
}

function distance(a: Point, b: Point): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1])
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}
