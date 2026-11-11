import {
  channelOffsets,
  colorMixer,
  MIXER_ROUNDS,
  rgbText,
  type Rgb,
} from '../../../../packages/shared/src/minigames/color-mixer.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, createPlayerStrip } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Phase = 'waiting' | 'ready' | 'mixing' | 'locked' | 'reveal'

const CHANNELS = ['Red', 'Green', 'Blue'] as const
const TICK_SECONDS = 5
// A match this good or better gets the happy sound at the reveal.
const GREAT_MATCH = 90

const channels = (rgb: Rgb): string => rgb.join(', ')
// A difference with its sign: +8, −11 (a real minus, as elsewhere), or ±0.
const signed = (value: number): string => (value > 0 ? `+${value}` : value < 0 ? `−${Math.abs(value)}` : '±0')

// Color Mixer on the page: the target and the player's own colour side by side, and a slider for each of red, green
// and blue, each one's track showing what moving it would do. Locking in sends the colour; when the time runs out it
// is sent as it stands.
// At the reveal the real values are shown: the target's red, green and blue under its swatch, and for each player what
// they mixed and how far each channel was out (+8 is 8 too much, −11 is 11 too little).
// Sounds: a chime as each target appears, a tick as a slider moves, the hand-in, ticks in the last seconds, a whistle
// at time, and a blip for a great match (a softer one otherwise) at the reveal.
export default defineClientMinigame(colorMixer, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const target = element('div', 'cm-color')
  const mine = element('div', 'cm-color')
  const targetCaption = element('figcaption', '', 'Target')
  const mineCaption = element('figcaption', '', 'Yours')
  const swatches = element('div', 'cm-swatches',
    element('figure', 'cm-swatch', target, targetCaption),
    element('figure', 'cm-swatch', mine, mineCaption))
  const sliders = CHANNELS.map((name) => {
    const input = element('input', 'cm-slider')
    input.type = 'range'
    input.min = '0'
    input.max = '255'
    input.value = '128'
    input.setAttribute('aria-label', name)
    const shown = element('output', 'cm-value', '128')
    return { input, shown, row: element('label', 'cm-row', element('span', '', name[0]), input, shown) }
  })
  const lock = element('button', 'cm-lock', 'Lock in')
  lock.type = 'button'
  const results = element('ol', 'cm-results')
  ctx.root.append(element('div', 'mg-game', strip.element, banner,
    element('div', 'cm-main', swatches, element('div', 'cm-sliders', ...sliders.map((slider) => slider.row)), lock, results)))

  let phase: Phase = 'waiting'
  let round = 0
  let goal: Rgb = [0, 0, 0]
  let mixFrom = 0
  let mixUntil = 0
  let lastSlide = 0
  let lastTick = 0

  const current = (): Rgb => sliders.map((slider) => Number(slider.input.value)) as Rgb

  // The player's colour, each value beside its slider, and each track running from that channel at 0 to it at 255
  // with the other two as they are.
  const paint = (): void => {
    const rgb = current()
    mine.style.background = rgbText(rgb)
    sliders.forEach((slider, index) => {
      slider.shown.textContent = String(rgb[index])
      const low = [...rgb] as Rgb
      const high = [...rgb] as Rgb
      low[index] = 0
      high[index] = 255
      slider.input.style.background = `linear-gradient(to right, ${rgbText(low)}, ${rgbText(high)})`
    })
  }

  const setEnabled = (): void => {
    const mixing = phase === 'mixing'
    for (const slider of sliders) slider.input.disabled = !mixing
    lock.disabled = !mixing
  }

  const lockIn = (): void => {
    if (phase !== 'mixing') return
    ctx.send('lock', { round, rgb: current() })
    phase = 'locked'
    strip.mark(ctx.me.id, '✓')
    setEnabled()
  }

  for (const slider of sliders) {
    slider.input.addEventListener('input', () => {
      paint()
      const now = performance.now()
      if (now - lastSlide > 40) {
        lastSlide = now
        sfx.slide()
      }
    })
  }
  lock.addEventListener('click', () => {
    if (phase !== 'mixing') return
    lockIn()
    sfx.handIn()
  })

  const bannerText = (now: number): string => {
    if (phase === 'waiting') return 'Get ready…'
    const heading = `Round ${round} of ${MIXER_ROUNDS}`
    if (phase === 'ready') return `${heading}: here comes the colour`
    if (phase === 'mixing') return `${heading}: match it! ${Math.max(0, Math.ceil((mixUntil - now) / 1000))} s`
    if (phase === 'locked') return `${heading}: locked in, waiting for the others`
    return heading
  }

  const stopAnimating = animate((now) => {
    if (phase === 'ready' && now >= mixFrom) {
      phase = 'mixing'
      target.style.background = rgbText(goal)
      sfx.show()
      setEnabled()
    }
    if (phase === 'mixing') {
      const left = Math.ceil((mixUntil - now) / 1000)
      if (left <= TICK_SECONDS && left > 0 && left !== lastTick) {
        lastTick = left
        sfx.tick()
      }
      if (now >= mixUntil) {
        sfx.whistle()
        lockIn()
      }
    }
    const text = bannerText(now)
    if (banner.textContent !== text) banner.textContent = text
  })

  paint()
  setEnabled()

  return {
    message(message) {
      switch (message.type) {
        case 'round': {
          round = message.data.round
          goal = message.data.target
          const now = performance.now()
          mixFrom = now + message.data.readyMs
          mixUntil = mixFrom + message.data.mixMs
          phase = 'ready'
          lastTick = 0
          target.style.background = '#24344c'
          targetCaption.textContent = 'Target'
          mineCaption.textContent = 'Yours'
          for (const slider of sliders) slider.input.value = '128'
          paint()
          setEnabled()
          results.replaceChildren()
          for (const player of ctx.players) strip.mark(player.id, '')
          return
        }
        case 'locked':
          if (message.data.round === round) strip.mark(message.data.playerId, '✓')
          return
        case 'reveal': {
          if (message.data.round !== round) return
          phase = 'reveal'
          setEnabled()
          const own = message.data.mixes.find((mix) => mix.playerId === ctx.me.id)
          if (own && own.match >= GREAT_MATCH) sfx.correct()
          else sfx.otherDone()
          // The real colour, and what the player locked in.
          const answer = message.data.target
          target.style.background = rgbText(answer)
          targetCaption.textContent = `Target: ${channels(answer)}`
          if (own?.rgb) mineCaption.textContent = `Yours: ${channels(own.rgb)}`
          const sorted = [...message.data.mixes].sort((a, b) => b.match - a.match)
          results.replaceChildren(...sorted.map((mix) => {
            const swatch = element('span', 'cm-chip')
            swatch.style.background = mix.rgb ? rgbText(mix.rgb) : 'transparent'
            const name = element('span', 'cm-name', ctx.nameOf(mix.playerId))
            name.style.borderColor = ctx.colorOf(mix.playerId)
            const [r, g, b] = mix.rgb ? channelOffsets(mix.rgb, answer) : [0, 0, 0]
            const detail = mix.rgb ? `${channels(mix.rgb)} · R ${signed(r)} G ${signed(g)} B ${signed(b)}` : ''
            return element('li', mix.playerId === ctx.me.id ? 'is-me' : '',
              swatch, name, element('span', 'cm-rgb', detail), element('span', '', mix.rgb ? `${mix.match}% match` : 'no colour'))
          }))
          for (const mix of message.data.mixes) strip.mark(mix.playerId, `${mix.match}%`)
          return
        }
      }
    },
    finished() {
      phase = 'reveal'
      setEnabled()
    },
    destroy() {
      stopAnimating()
    },
  }
})
