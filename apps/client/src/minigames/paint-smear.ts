import { svgElement } from '../ui/dom.ts'

// A smear of paint, as a loaded brush leaves it when it is dragged across a board: a thick, lumpy start on the left, and
// from it a fan of streaks that run on and thin out, each to a different length, so that the far edge is ragged and the
// board shows through between the streaks. It is a single flat colour (set in CSS from `--smudge`) with nothing laid over
// it, so that the colour can be judged by eye. The look is `.cm-smear` in style.css.

// It is drawn in a 200 by 100 box, of which the middle 60 tall is the part that is used.
const WIDTH = 200
const TOP = 20
const HEIGHT = 60
// How many streaks run from the start, and how many points make up each one's outline.
const STREAKS = 9
const STEPS = 28

// A repeatable stream of numbers from 0 up to (not including) 1, so that a seed always makes the same smear.
function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

type Point = readonly [number, number]

const outline = (points: readonly Point[]): string =>
  `M${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`

// The loaded start: a lumpy blob.
function blob(centreX: number, centreY: number, radiusX: number, radiusY: number, next: () => number): string {
  const turns = [next() * Math.PI * 2, next() * Math.PI * 2]
  const points: Point[] = []
  for (let step = 0; step < 40; step += 1) {
    const angle = (step / 40) * Math.PI * 2
    const lump = 1 + 0.1 * Math.sin(3 * angle + turns[0]) + 0.06 * Math.sin(5 * angle + turns[1])
    points.push([centreX + Math.cos(angle) * radiusX * lump, centreY + Math.sin(angle) * radiusY * lump])
  }
  return outline(points)
}

// One streak: it runs from the start to its end along an easing curve (all of them bowing the same way), as wide as `half`
// either side to begin with and thinning to a rounded tip.
function streak(from: Point, to: Point, half: number, bow: number, wobble: number, turn: number): string {
  const top: Point[] = []
  const bottom: Point[] = []
  for (let step = 0; step <= STEPS; step += 1) {
    const along = step / STEPS
    const eased = along * along * (3 - 2 * along)
    const x = from[0] + (to[0] - from[0]) * along
    const y = from[1] + (to[1] - from[1]) * eased + bow * Math.sin(Math.PI * along) + wobble * Math.sin(along * 9 + turn)
    // Full width for most of the way, then quickly to a rounded, bristly end.
    const width = half * Math.max(0, 1 - along ** 5) ** 0.6
    top.push([x, y - width])
    bottom.push([x, y + width])
  }
  return outline([...top, ...bottom.reverse()])
}

// The paths that make up the smear for a seed.
function smearPaths(seed: number): string[] {
  const next = random(seed)
  const bow = (next() - 0.5) * 14
  const paths = [blob(31, 50, 21, 25, next)]
  for (let index = 0; index < STREAKS; index += 1) {
    const side = (index - (STREAKS - 1) / 2) / ((STREAKS - 1) / 2)
    const edge = Math.abs(side)
    // The streaks in the middle run the furthest, and they fan out as they go.
    const from: Point = [20 + next() * 10, 50 + side * 19]
    const to: Point = [194 - edge ** 1.3 * 62 - next() * 15, 50 + side * 29 + (next() - 0.5) * 6]
    paths.push(streak(from, to, 4.4 + next() * 1.2, bow, 0.6 + next() * 1.2, next() * Math.PI * 2))
  }
  return paths
}

// A smear to put on the page, in the colour `--smudge` of whatever it is in.
export function createSmear(seed: number): SVGSVGElement {
  const smear = svgElement('svg', { viewBox: `0 ${TOP} ${WIDTH} ${HEIGHT}`, class: 'cm-smear', 'aria-hidden': 'true' })
  for (const d of smearPaths(seed)) smear.append(svgElement('path', { d }))
  return smear
}
