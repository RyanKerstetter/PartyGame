import {
  CIRCLE_BOARD_SIZE,
  CIRCLE_COUNTDOWN_MS,
  CIRCLE_DRAW_MS,
  CIRCLE_GRACE_MS,
  CIRCLE_MAX_POINTS,
  CIRCLE_SHOW_MS,
  circleDraw,
  pickRadius,
  rankCircles,
  resampleStroke,
  scoreCircle,
  type CircleScore,
  type Point,
} from '../../../../packages/shared/src/minigames/circle-draw.js'
import { defineServerMinigame } from '../minigame.js'

// Perfect Circle on the server: it picks the circle, scores each drawing as it comes in, and when everyone has drawn
// (or drawing time and a little more is up) shows everyone every drawing and ranks them.
export default defineServerMinigame(circleDraw, (ctx) => {
  const radius = pickRadius(ctx.random)
  const center: Point = [CIRCLE_BOARD_SIZE / 2, CIRCLE_BOARD_SIZE / 2]
  const drawings = new Map<string, { points: Point[]; score: CircleScore | null }>()
  let over = false

  const everyoneDrew = (): boolean => ctx.activePlayerIds().every((id) => drawings.has(id))

  const reveal = (): void => {
    if (over) return
    over = true
    const all = ctx.players.map((player) => {
      const drawing = drawings.get(player.id)
      return { playerId: player.id, points: drawing?.points ?? [], score: drawing?.score ?? null, drew: drawing !== undefined }
    })
    ctx.broadcast('reveal', { radius, center, drawings: all.map(({ drew: _drew, ...drawing }) => drawing) })
    ctx.finish(rankCircles(all))
  }

  return {
    start() {
      ctx.broadcast('round', { radius, center, countdownMs: CIRCLE_COUNTDOWN_MS, showMs: CIRCLE_SHOW_MS, drawMs: CIRCLE_DRAW_MS })
      ctx.after(CIRCLE_COUNTDOWN_MS + CIRCLE_SHOW_MS + CIRCLE_DRAW_MS + CIRCLE_GRACE_MS, reveal)
    },
    message(playerId, message) {
      if (over || message.type !== 'stroke' || drawings.has(playerId)) return
      // Evenly spaced again here, so every drawing is scored from points the same distance apart, whatever the page sent.
      const points = resampleStroke(message.data.points, CIRCLE_MAX_POINTS)
        .map(([x, y]): Point => [Math.round(x * 10) / 10, Math.round(y * 10) / 10])
      drawings.set(playerId, { points, score: scoreCircle(points, radius) })
      ctx.broadcast('submitted', { playerId })
      if (everyoneDrew()) reveal()
    },
    playerLeft() {
      if (!over && drawings.size > 0 && everyoneDrew()) reveal()
    },
  }
})
