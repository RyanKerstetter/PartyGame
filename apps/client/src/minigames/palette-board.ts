import { svgElement } from '../ui/dom.ts'

// The board of a painter's palette, drawn in SVG: the classic kidney shape, with its bite out of the bottom edge and a thumb
// hole in the left lobe, in varnished wood with its grain, darkened towards the edge, with a bevelled rim. It is 300 by
// 210 and is stretched over the palette in style.css (`.cm-wood`), which places everything on it (the hole is in the
// bottom left, and the paints go round the rest).

const WIDTH = 300
const HEIGHT = 210

const OUTLINE =
  'M14 126C8 62 60 12 150 12C240 12 292 62 286 126C282 172 250 198 214 190C192 184 184 168 150 168C116 168 108 184 86 190C50 198 18 172 14 126Z'
// Where the thumb goes.
const HOLE = 'M38 150a14 12 0 1 0 28 0a14 12 0 1 0-28 0Z'

// Each board's gradients and filters need a name of their own (two boards on a page must not share them).
let boards = 0

export function createBoard(): SVGSVGElement {
  boards += 1
  const id = (name: string): string => `cm-${name}-${boards}`
  const board = svgElement('svg', { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, class: 'cm-wood', 'aria-hidden': 'true' })

  const stops = (colors: ReadonlyArray<readonly [string, string, number?]>): SVGStopElement[] =>
    colors.map(([offset, color, opacity]) =>
      svgElement('stop', { offset, 'stop-color': color, 'stop-opacity': opacity ?? 1 }))
  const defs = svgElement('defs')
  const wood = svgElement('linearGradient', { id: id('wood'), x1: 0, y1: 0, x2: 1, y2: 1 })
  wood.append(...stops([['0', '#ecd1a2'], ['0.55', '#d9b17b'], ['1', '#c2915a']]))
  const bevel = svgElement('linearGradient', { id: id('bevel'), x1: 0, y1: 0, x2: 1, y2: 1 })
  bevel.append(...stops([['0', '#ffffff', 0.7], ['0.45', '#ffffff', 0], ['0.6', '#3a2210', 0], ['1', '#3a2210', 0.5]]))
  const clip = svgElement('clipPath', { id: id('shape') })
  clip.append(svgElement('path', { d: `${OUTLINE}${HOLE}`, 'clip-rule': 'evenodd' }))
  // The grain: long streaks along the board, brown and faint, in noise stretched across it.
  const grain = svgElement('filter', { id: id('grain'), x: 0, y: 0, width: '100%', height: '100%' })
  grain.append(
    svgElement('feTurbulence', { type: 'fractalNoise', baseFrequency: '0.006 0.17', numOctaves: 3, seed: 7 }),
    svgElement('feColorMatrix', {
      type: 'matrix',
      values: '0 0 0 0 0.42  0 0 0 0 0.25  0 0 0 0 0.1  1.8 0 0 0 -0.7',
    }),
  )
  const soften = svgElement('filter', { id: id('soften'), x: '-10%', y: '-10%', width: '120%', height: '120%' })
  soften.append(svgElement('feGaussianBlur', { stdDeviation: 5 }))
  defs.append(wood, bevel, clip, grain, soften)

  const shape = { d: `${OUTLINE}${HOLE}`, 'fill-rule': 'evenodd' }
  board.append(
    defs,
    // The edge of the board, a little darker than the wood.
    svgElement('path', { ...shape, fill: '#8c5d2d', stroke: '#8c5d2d', 'stroke-width': 3, 'stroke-linejoin': 'round' }),
    svgElement('path', { ...shape, fill: `url(#${id('wood')})` }),
    svgElement('rect', { width: WIDTH, height: HEIGHT, filter: `url(#${id('grain')})`, 'clip-path': `url(#${id('shape')})` }),
    // Shade towards the edge, so that the board looks to have some thickness.
    svgElement('path', { ...shape, fill: 'none', stroke: '#5c3a17', 'stroke-opacity': 0.4, 'stroke-width': 11, filter: `url(#${id('soften')})`, 'clip-path': `url(#${id('shape')})` }),
    // Light from the top left catches the rim.
    svgElement('path', { ...shape, fill: 'none', stroke: `url(#${id('bevel')})`, 'stroke-width': 2.4, 'stroke-linejoin': 'round' }),
  )
  return board
}
