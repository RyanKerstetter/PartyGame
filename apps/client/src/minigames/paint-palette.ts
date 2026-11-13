import { rgbText, type Rgb } from '../../../../packages/shared/src/minigames/color-mixer.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { createBoard } from './palette-board.ts'
import { createSmear } from './paint-smear.ts'

// Color Mixer's painter's palette: a wooden kidney-shaped board with a thumb hole (palette-board.ts), a smear of the colour
// to match, and below it a smear of the colour that is being mixed, on the same board, and a blob of each of the three
// paints, red, green and blue, round them. Drag a paint up to add more of it, down to add less (the blob grows and
// shrinks, and its number follows; Shift drags slowly, and the arrow keys work too). The look is `.cm-*` in style.css.

const PAINTS = [
  { name: 'Red', color: '#e5322d' },
  { name: 'Green', color: '#2faa4a' },
  { name: 'Blue', color: '#2a6fe0' },
] as const

// What there is of each paint to begin with.
export const PALETTE_START: Rgb = [128, 128, 128]
// Dragging a paint this far up (in pixels) adds as much as there is, and as far down takes it all away. With Shift held
// it is much slower, for fine work.
const FULL_DRAG_PX = 170
const FINE_DIVISOR = 6

export type Palette = {
  // The palette, to put on the page.
  readonly element: HTMLElement
  // The colour mixed now.
  rgb(): Rgb
  // Sets the colour (a round starting).
  set(rgb: Rgb): void
  // Whether the paints can be moved; they cannot be while it is not the player's turn to mix.
  setEnabled(enabled: boolean): void
  // The words on the tag.
  setCaption(text: string): void
  // The colour to match, smeared on above the player's own (null for none yet, until the round gives it), and the words on
  // its tag.
  setTarget(rgb: Rgb | null): void
  setTargetCaption(text: string): void
}

// A palette, mixed to PALETTE_START, with the tags of the two smears (the target's is blank until the round gives it).
export function createPalette(options: { caption: string; targetCaption: string }): Palette {
  // A smear and its name tag. The smear takes the colour `--smudge` of the swatch it is in.
  const swatchOf = (kind: 'target' | 'mine', seed: number, words: string) => {
    const tag = element('figcaption', 'cm-tag', words)
    const swatch = element('div', `cm-swatch is-${kind}`, createSmear(seed), tag)
    return { swatch, tag }
  }
  const target = swatchOf('target', 11, options.targetCaption)
  target.swatch.classList.add('is-blank')
  const { swatch: mine, tag: caption } = swatchOf('mine', 4, options.caption)
  // How much of each paint is mixed in (0 to 255). Whole numbers only count, but a drag moves by less than one.
  const amounts: number[] = [...PALETTE_START]
  let enabled = false
  let lastSlide = 0

  const paints = PAINTS.map((paint, index) => {
    const dab = element('div', 'cm-dab', element('span', '', paint.name[0]))
    const well = element('div', 'cm-well', dab)
    well.tabIndex = 0
    well.setAttribute('role', 'slider')
    well.setAttribute('aria-label', paint.name)
    well.setAttribute('aria-orientation', 'vertical')
    well.setAttribute('aria-valuemin', '0')
    well.setAttribute('aria-valuemax', '255')
    const shown = element('output', 'cm-value', String(PALETTE_START[index]))
    const arrows = element('span', 'cm-arrows', element('span', '', '▲'), element('span', '', '▼'))
    arrows.setAttribute('aria-hidden', 'true')
    const holder = element('div', 'cm-paint', well, arrows, shown)
    holder.style.setProperty('--paint', paint.color)
    return { index, well, shown, holder }
  })
  const board = element('figure', 'cm-palette',
    createBoard(),
    element('div', 'cm-paints', ...paints.map((paint) => paint.holder)),
    target.swatch,
    mine)

  const rgb = (): Rgb => amounts.map((amount) => Math.round(amount)) as Rgb

  // The smudge, and each paint's number and size.
  const paint = (): void => {
    const now = rgb()
    mine.style.setProperty('--smudge', rgbText(now))
    for (const each of paints) {
      each.shown.textContent = String(now[each.index])
      each.holder.style.setProperty('--amount', String(now[each.index] / 255))
      each.well.setAttribute('aria-valuenow', String(now[each.index]))
    }
  }

  // Sets how much of a paint there is, with a tick (not too often) as it changes.
  const setAmount = (index: number, to: number): void => {
    const next = Math.min(255, Math.max(0, to))
    if (next === amounts[index]) return
    const changed = Math.round(next) !== Math.round(amounts[index])
    amounts[index] = next
    if (!changed) return
    paint()
    const now = performance.now()
    if (now - lastSlide > 40) {
      lastSlide = now
      sfx.slide()
    }
  }

  // Dragging a paint: up adds more of it, down adds less, however far the pointer goes (it is captured).
  for (const each of paints) {
    let drag: { pointer: number; y: number } | undefined
    each.well.addEventListener('pointerdown', (event) => {
      if (!enabled) return
      event.preventDefault()
      each.well.setPointerCapture(event.pointerId)
      each.well.focus()
      each.well.classList.add('is-dragging')
      drag = { pointer: event.pointerId, y: event.clientY }
    })
    each.well.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.pointer || !enabled) return
      const rate = 255 / FULL_DRAG_PX / (event.shiftKey ? FINE_DIVISOR : 1)
      setAmount(each.index, amounts[each.index] + (drag.y - event.clientY) * rate)
      drag.y = event.clientY
    })
    const stop = (event: PointerEvent): void => {
      if (!drag || event.pointerId !== drag.pointer) return
      drag = undefined
      each.well.classList.remove('is-dragging')
    }
    each.well.addEventListener('pointerup', stop)
    each.well.addEventListener('pointercancel', stop)
    each.well.addEventListener('keydown', (event) => {
      if (!enabled) return
      const step = event.shiftKey ? 10 : 1
      const change: Record<string, number> = { ArrowUp: step, ArrowRight: step, ArrowDown: -step, ArrowLeft: -step, PageUp: 25, PageDown: -25 }
      const now = Math.round(amounts[each.index])
      if (event.key === 'Home') setAmount(each.index, 0)
      else if (event.key === 'End') setAmount(each.index, 255)
      else if (event.key in change) setAmount(each.index, now + change[event.key])
      else return
      event.preventDefault()
    })
  }

  const palette: Palette = {
    element: board,
    rgb,
    set(to) {
      amounts.splice(0, amounts.length, ...to)
      paint()
    },
    setEnabled(next) {
      enabled = next
      for (const each of paints) {
        each.well.classList.toggle('is-disabled', !next)
        each.well.setAttribute('aria-disabled', String(!next))
        if (!next) each.well.classList.remove('is-dragging')
      }
    },
    setCaption(text) {
      caption.textContent = text
    },
    setTarget(to) {
      if (to) target.swatch.style.setProperty('--smudge', rgbText(to))
      target.swatch.classList.toggle('is-blank', !to)
    },
    setTargetCaption(text) {
      target.tag.textContent = text
    },
  }
  paint()
  palette.setEnabled(false)
  return palette
}
