import { element } from '../ui/dom.ts'
import { sfx } from '../sound.ts'
import type { RunPlayer } from '../../../../packages/shared/src/index.ts'

// Small pieces most minigames want: a board to draw on that fits the screen, an animation loop, countdown beeps,
// movement keys, and a row of the players with a mark beside each. (Sound effects are in ../sound.ts; the pieces of a
// real-time minigame's netcode are in prediction.ts and snapshots.ts.)

export type Board = {
  readonly canvas: HTMLCanvasElement
  // Clears the board and returns its context set up to draw in board units.
  begin(): CanvasRenderingContext2D
  // Where a point on the screen (a pointer event's clientX and clientY) is on the board, in board units.
  toBoard(clientX: number, clientY: number): [number, number]
  destroy(): void
}

// A canvas `width` by `height` board units, as large as fits in `parent` (which it fills and is centred in), drawn at
// the screen's own resolution. It fits itself again whenever `parent` changes size.
export function createBoard(parent: HTMLElement, width: number, height: number): Board {
  const box = element('div', 'mg-board-box')
  const canvas = element('canvas', 'mg-board')
  box.append(canvas)
  parent.append(box)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser cannot draw on a canvas.')

  const fit = (): void => {
    const area = box.getBoundingClientRect()
    const scale = Math.max(0.05, Math.min(area.width / width, area.height / height))
    const cssWidth = Math.floor(width * scale)
    const cssHeight = Math.floor(height * scale)
    const pixels = window.devicePixelRatio || 1
    canvas.style.width = `${cssWidth}px`
    canvas.style.height = `${cssHeight}px`
    canvas.width = Math.max(1, Math.round(cssWidth * pixels))
    canvas.height = Math.max(1, Math.round(cssHeight * pixels))
  }
  const observer = new ResizeObserver(fit)
  observer.observe(box)
  fit()

  return {
    canvas,
    begin() {
      context.setTransform(1, 0, 0, 1, 0, 0)
      context.clearRect(0, 0, canvas.width, canvas.height)
      context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0)
      return context
    },
    toBoard(clientX, clientY) {
      const rect = canvas.getBoundingClientRect()
      return [((clientX - rect.left) / rect.width) * width, ((clientY - rect.top) / rect.height) * height]
    },
    destroy() {
      observer.disconnect()
      box.remove()
    },
  }
}

// A colour (#rrggbb) moved `amount` of the way (0 to 1) toward another: lighter toward white, darker toward black.
export function mixColor(from: string, to: string, amount: number): string {
  const read = (hex: string): number[] => [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16) || 0)
  const [a, b] = [read(from), read(to)]
  const mixed = a.map((value, index) => Math.round(value + (b[index] - value) * Math.min(1, Math.max(0, amount))))
  return `#${mixed.map((value) => value.toString(16).padStart(2, '0')).join('')}`
}

// How long a crash (drawCrash) lasts, and how long the board shakes with it.
export const CRASH_MS = 750
export const CRASH_SHAKE_MS = 320

// A crash at `x`, `y`, `age` ms ago: a white flash, a ring going out, and bits (in `color`, and white) flying out and
// falling, all gone by CRASH_MS. `size` scales it. Nothing is drawn once it is over.
export function drawCrash(context: CanvasRenderingContext2D, x: number, y: number, age: number, color: string, size = 1): void {
  const t = age / CRASH_MS
  if (t < 0 || t >= 1) return
  context.save()
  // The flash, quick.
  const flash = Math.max(0, 1 - t * 4)
  if (flash > 0) {
    context.fillStyle = `rgb(255 255 255 / ${Math.round(flash * 90)}%)`
    context.beginPath()
    context.arc(x, y, (18 + t * 60) * size, 0, Math.PI * 2)
    context.fill()
  }
  // The ring.
  context.strokeStyle = `rgb(255 220 120 / ${Math.round((1 - t) * 90)}%)`
  context.lineWidth = 4 * size * (1 - t) + 1
  context.beginPath()
  context.arc(x, y, (10 + t * 70) * size, 0, Math.PI * 2)
  context.stroke()
  // The bits: always the same twelve, out at their own angles and speeds, falling a little as they go.
  for (let bit = 0; bit < 12; bit += 1) {
    const angle = bit * 0.5236 + ((bit * 37) % 11) * 0.05
    const speed = (50 + ((bit * 53) % 7) * 12) * size
    const bx = x + Math.cos(angle) * speed * t
    const by = y + Math.sin(angle) * speed * t + 40 * size * t * t
    const piece = (5 - t * 4) * size
    context.globalAlpha = 1 - t
    context.fillStyle = bit % 3 === 0 ? '#ffffff' : color
    context.save()
    context.translate(bx, by)
    context.rotate(angle + t * 6)
    context.fillRect(-piece / 2, -piece / 2, piece, piece * 0.6)
    context.restore()
  }
  context.restore()
}

// How far to move the board this frame for a shake that started `age` ms ago (nothing once it is over).
export function crashShake(age: number, strength = 9): [number, number] {
  const left = 1 - age / CRASH_SHAKE_MS
  if (age < 0 || left <= 0) return [0, 0]
  return [(Math.random() - 0.5) * strength * left * 2, (Math.random() - 0.5) * strength * left * 2]
}

// Calls `frame` on every animation frame, with the frame's time, until the returned function is called.
export function animate(frame: (now: number) => void): () => void {
  let handle = requestAnimationFrame(function step(now) {
    frame(now)
    handle = requestAnimationFrame(step)
  })
  return () => cancelAnimationFrame(handle)
}

// The number a countdown shows with `msLeft` to go: 3, 2, 1.
export function countdownNumber(msLeft: number): number {
  return Math.max(1, Math.ceil(msLeft / 1000))
}

// A beep for each number a countdown shows. Call what it returns every frame with the time left; what happens when
// it reaches 0 is the minigame's own (sfx.go(), say).
export function countdownBeeps(): (msLeft: number) => void {
  let shown = 0
  return (msLeft) => {
    if (msLeft <= 0) return
    const number = countdownNumber(msLeft)
    if (number === shown) return
    shown = number
    sfx.countdown()
  }
}

const DIRECTION_KEYS: Readonly<Record<string, readonly [number, number]>> = {
  KeyW: [0, -1], ArrowUp: [0, -1],
  KeyS: [0, 1], ArrowDown: [0, 1],
  KeyA: [-1, 0], ArrowLeft: [-1, 0],
  KeyD: [1, 0], ArrowRight: [1, 0],
}

export type DirectionKeys = {
  // Which way the keys held now push: -1, 0 or 1 on each axis.
  direction(): { x: number; y: number }
  destroy(): void
}

// Movement with WASD or the arrow keys. Opposite keys cancel out, and everything is let go when the page loses focus.
export function createDirectionKeys(): DirectionKeys {
  const held = new Set<string>()
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!DIRECTION_KEYS[event.code]) return
    event.preventDefault()
    held.add(event.code)
  }
  const onKeyUp = (event: KeyboardEvent): void => {
    held.delete(event.code)
  }
  const onBlur = (): void => held.clear()
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onBlur)
  return {
    direction() {
      let x = 0
      let y = 0
      for (const code of held) {
        const [dx, dy] = DIRECTION_KEYS[code] ?? [0, 0]
        x += dx
        y += dy
      }
      return { x: Math.sign(x), y: Math.sign(y) }
    },
    destroy() {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    },
  }
}

export type HeldKeys = {
  // Whether any of these keys (KeyboardEvent codes) is held now.
  down(...codes: string[]): boolean
  destroy(): void
}

// Keys a minigame plays with, besides (or instead of) the movement keys: which are held, and a call the moment one
// goes down (not again while it is held). The page does not scroll or click buttons with them while it is on, and
// everything is let go when the page loses focus.
export function createHeldKeys(codes: readonly string[], onPress?: (code: string, event: KeyboardEvent) => void): HeldKeys {
  const wanted = new Set(codes)
  const held = new Set<string>()
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!wanted.has(event.code)) return
    event.preventDefault()
    if (event.repeat || held.has(event.code)) return
    held.add(event.code)
    onPress?.(event.code, event)
  }
  const onKeyUp = (event: KeyboardEvent): void => {
    held.delete(event.code)
  }
  const onBlur = (): void => held.clear()
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onBlur)
  return {
    down: (...keys) => keys.some((code) => held.has(code)),
    destroy() {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    },
  }
}

export type PlayerStrip = {
  readonly element: HTMLUListElement
  // A mark beside a player's name ('' for none).
  mark(playerId: string, text: string): void
}

// Everyone in the minigame in a row, each in their colour, with room for a mark (✓ for done, say).
export function createPlayerStrip(players: readonly RunPlayer[], colorOf: (playerId: string) => string, meId: string): PlayerStrip {
  const list = element('ul', 'mg-players')
  const marks = new Map<string, HTMLSpanElement>()
  for (const player of players) {
    const swatch = element('span', 'mg-swatch')
    swatch.style.background = colorOf(player.id)
    const mark = element('span', 'mg-mark')
    marks.set(player.id, mark)
    list.append(element('li', player.id === meId ? 'is-me' : '', swatch, player.name, mark))
  }
  return {
    element: list,
    mark(playerId, text) {
      const mark = marks.get(playerId)
      if (mark) mark.textContent = text
    },
  }
}
