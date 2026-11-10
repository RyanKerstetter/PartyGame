import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CIRCLE_MAX_POINTS,
  fitCircle,
  rankCircles,
  resampleStroke,
  scoreCircle,
  type Point,
} from '../packages/shared/src/minigames/circle-draw.ts'

// A stroke round a circle (or an ellipse, with ry), from `from` to `to` turns, with `wobble` added to the radius.
function arc(cx: number, cy: number, rx: number, options: { ry?: number; from?: number; to?: number; wobble?: (angle: number) => number; steps?: number } = {}): Point[] {
  const { ry = rx, from = 0, to = 1, wobble = () => 0, steps = 300 } = options
  return Array.from({ length: steps + 1 }, (_, index) => {
    const angle = (from + ((to - from) * index) / steps) * Math.PI * 2
    const extra = wobble(angle)
    return [cx + Math.cos(angle) * (rx + extra), cy + Math.sin(angle) * (ry + extra)] as Point
  })
}

// ---------------------------------------------------------------------------- resampling

test('a stroke is resampled to points evenly spaced along it, from its first point to its last', () => {
  const points = resampleStroke([[0, 0], [10, 0], [10, 10]], 5)
  assert.equal(points.length, 5)
  assert.deepEqual(points[0], [0, 0])
  assert.deepEqual(points.at(-1), [10, 10])
  for (let index = 1; index < points.length; index += 1) {
    const step = Math.hypot(points[index][0] - points[index - 1][0], points[index][1] - points[index - 1][1])
    assert.ok(Math.abs(step - 5) < 1e-9, `step ${index} is ${step}`)
  }
})

test('a stroke with no length is its first point, and no stroke is none', () => {
  assert.deepEqual(resampleStroke([[3, 4], [3, 4]], 10), [[3, 4]])
  assert.deepEqual(resampleStroke([], 10), [])
})

test('repeated points and long strokes do not change how many points come out', () => {
  const stroke: Point[] = [[0, 0], [0, 0], [5, 0], [5, 0], [100, 0]]
  assert.equal(resampleStroke(stroke, 20).length, 20)
  assert.equal(resampleStroke(arc(300, 300, 100, { steps: 5000 }), CIRCLE_MAX_POINTS).length, CIRCLE_MAX_POINTS)
})

// ---------------------------------------------------------------------------- the nearest circle

test('the circle nearest to points on a circle is that circle', () => {
  const fit = fitCircle(arc(250, 320, 140))
  assert.ok(fit)
  assert.ok(Math.abs(fit.cx - 250) < 1e-6 && Math.abs(fit.cy - 320) < 1e-6 && Math.abs(fit.r - 140) < 1e-6)
})

test('it is found from part of a circle too, and not from a straight line', () => {
  const fit = fitCircle(arc(300, 300, 100, { to: 0.25 }))
  assert.ok(fit && Math.abs(fit.r - 100) < 1e-6)
  assert.equal(fitCircle([[0, 0], [10, 10], [20, 20], [30, 30]]), undefined)
})

// ---------------------------------------------------------------------------- scoring

test('a perfect circle of the right size scores full marks, wherever on the board it is drawn', () => {
  for (const [cx, cy] of [[300, 300], [180, 420]]) {
    const score = scoreCircle(arc(cx, cy, 150), 150)
    assert.ok(score)
    assert.equal(score.score, 100)
    assert.equal(score.coverage, 1)
  }
})

test('a circle of the wrong size loses marks for its size and not its roundness', () => {
  const score = scoreCircle(arc(300, 300, 120), 150)
  assert.ok(score)
  assert.ok(score.roundness > 0.999)
  assert.ok(Math.abs(score.size - 0.6) < 1e-3, `size ${score.size}`)
  assert.ok(score.score < 90 && score.score > 70, `score ${score.score}`)
})

test('an ellipse, a wobbly circle and a half circle all score less than a round one', () => {
  const round = scoreCircle(arc(300, 300, 150), 150)!.score
  const ellipse = scoreCircle(arc(300, 300, 170, { ry: 130 }), 150)!.score
  const wobbly = scoreCircle(arc(300, 300, 150, { wobble: (angle) => Math.sin(angle * 9) * 15 }), 150)!.score
  const half = scoreCircle(arc(300, 300, 150, { to: 0.5 }), 150)!.score
  assert.ok(ellipse < round && wobbly < round && half < round, `${round} ${ellipse} ${wobbly} ${half}`)
  assert.ok(half < 30, 'a half circle is far from a circle')
})

test('going round more than once is not marked down, but stopping short is', () => {
  assert.equal(scoreCircle(arc(300, 300, 150, { to: 1.3 }), 150)!.score, 100)
  const short = scoreCircle(arc(300, 300, 150, { to: 0.8 }), 150)!
  assert.ok(short.coverage < 0.85 && short.score < 75)
})

test('a dot, a line and a tiny scribble are not circles', () => {
  assert.equal(scoreCircle([[10, 10]], 100), null)
  assert.equal(scoreCircle([[0, 0], [100, 100]], 100), null)
  assert.equal(scoreCircle(arc(300, 300, 2), 100), null)
})

test('the best drawing comes first, then any that were not circles, then whoever did not draw', () => {
  const good = scoreCircle(arc(300, 300, 150), 150)
  const fair = scoreCircle(arc(300, 300, 120), 150)
  const standings = rankCircles([
    { playerId: 'none', score: null, drew: false },
    { playerId: 'fair', score: fair, drew: true },
    { playerId: 'line', score: null, drew: true },
    { playerId: 'good', score: good, drew: true },
  ])
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place]), [['good', 1], ['fair', 2], ['line', 3], ['none', 4]])
  assert.equal(standings[3].detail, 'Did not draw')
})
