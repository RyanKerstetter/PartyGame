import {
  angleLayout,
  dotLayout,
  ESTIMATE_GUESS_LIMITS,
  ESTIMATE_HEIGHT,
  ESTIMATE_ROUNDS,
  ESTIMATE_WIDTH,
  DOT_RADIUS,
  estimation,
  lineLayout,
  type EstimateKind,
} from '../../../../packages/shared/src/minigames/estimation.ts'
import type { ToClient } from '../../../../packages/shared/src/index.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, createBoard, createPlayerStrip } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Message = ToClient<typeof estimation.protocol>
type RoundNews = Extract<Message, { type: 'round' }>['data']
type RevealNews = Extract<Message, { type: 'reveal' }>['data']
type Phase = 'waiting' | 'ready' | 'show' | 'guess' | 'locked' | 'reveal'

const QUESTIONS: Readonly<Record<EstimateKind, string>> = {
  dots: 'How many dots?',
  angle: 'Make the same angle',
  length: 'Make a line as long',
}
// Where the page's player makes their angle and line, turned from the one they saw.
const GUESS_TURN = 2.2
const ARM = 170
const TICK_SECONDS = 3

const BACKGROUND = '#0b1220'
const INK = '#e8f4ff'

// Estimation on the page. Each round's thing is shown and hidden on the page's own clock, from when the round
// arrives; then the player types a count, or drags a slider until their angle or line looks the same, and locks it in.
// At the end of the time a slider's guess is locked in as it stands. The answers show everyone's beside the real one.
// Sounds: a chime as the thing appears and a whoosh as it goes, a tick as a slider moves, the hand-in, ticks in the
// last seconds, and a blip (right on) or a softer one at the reveal.
export default defineClientMinigame(estimation, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const area = element('div', 'mg-area')
  const count = element('input', 'es-count')
  count.type = 'number'
  count.inputMode = 'numeric'
  count.placeholder = 'How many?'
  const slider = element('input', 'es-slider')
  slider.type = 'range'
  const lock = element('button', '', 'Lock in')
  lock.type = 'button'
  const controls = element('div', 'es-controls', count, slider, lock)
  const results = element('ol', 'es-results')
  ctx.root.append(element('div', 'mg-game', strip.element, banner, area, controls, results))
  const board = createBoard(area, ESTIMATE_WIDTH, ESTIMATE_HEIGHT)

  let phase: Phase = 'waiting'
  let round: RoundNews | undefined
  let reveal: RevealNews | undefined
  let showFrom = 0
  let guessFrom = 0
  let guessUntil = 0
  let dots: Array<[number, number]> = []
  let lastSlide = 0
  let lastTick = 0

  const setControls = (): void => {
    const kind = round?.kind
    const guessing = phase === 'guess'
    count.hidden = kind !== 'dots'
    slider.hidden = kind === 'dots' || kind === undefined
    count.disabled = !guessing
    slider.disabled = !guessing
    lock.disabled = !guessing
  }

  const value = (): number | null => {
    if (round?.kind === 'dots') return count.value.trim() === '' ? null : Number(count.value)
    return Number(slider.value)
  }

  const lockIn = (): void => {
    const guess = value()
    if (phase !== 'guess' || !round || guess === null || !Number.isFinite(guess)) return
    ctx.send('guess', { round: round.round, value: guess })
    phase = 'locked'
    strip.mark(ctx.me.id, '✓')
    sfx.handIn()
    setControls()
  }

  lock.addEventListener('click', lockIn)
  count.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') lockIn()
  })
  slider.addEventListener('input', () => {
    const now = performance.now()
    if (now - lastSlide > 40) {
      lastSlide = now
      sfx.slide()
    }
  })

  // ---------------------------------------------------------------- drawing

  // An angle of `degrees` with its corner at (x, y), its first arm pointing `turn` and its second turned from it.
  const drawAngle = (context: CanvasRenderingContext2D, x: number, y: number, turn: number, degrees: number, color: string, width = 6): void => {
    const second = turn - (degrees * Math.PI) / 180
    context.strokeStyle = color
    context.lineWidth = width
    context.lineCap = 'round'
    context.beginPath()
    context.moveTo(x + Math.cos(turn) * ARM, y + Math.sin(turn) * ARM)
    context.lineTo(x, y)
    context.lineTo(x + Math.cos(second) * ARM, y + Math.sin(second) * ARM)
    context.stroke()
    context.lineWidth = 2
    context.beginPath()
    context.arc(x, y, 34, second, turn)
    context.stroke()
  }

  const drawLine = (context: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, color: string, width = 6): void => {
    context.strokeStyle = color
    context.lineWidth = width
    context.lineCap = 'butt'
    context.beginPath()
    context.moveTo(x1, y1)
    context.lineTo(x2, y2)
    context.stroke()
    // A short bar across each end, so where it ends is plain.
    const length = Math.hypot(x2 - x1, y2 - y1) || 1
    const nx = (-(y2 - y1) / length) * 10
    const ny = ((x2 - x1) / length) * 10
    context.lineWidth = 3
    context.beginPath()
    context.moveTo(x1 - nx, y1 - ny)
    context.lineTo(x1 + nx, y1 + ny)
    context.moveTo(x2 - nx, y2 - ny)
    context.lineTo(x2 + nx, y2 + ny)
    context.stroke()
  }

  const drawThing = (context: CanvasRenderingContext2D, news: RoundNews): void => {
    if (news.kind === 'dots') {
      context.fillStyle = INK
      for (const [x, y] of dots) {
        context.beginPath()
        context.arc(x, y, DOT_RADIUS, 0, Math.PI * 2)
        context.fill()
      }
    } else if (news.kind === 'angle') {
      const { x, y, turn } = angleLayout(news.seed)
      drawAngle(context, x, y, turn, news.truth, INK)
    } else {
      const { x1, y1, x2, y2 } = lineLayout(news.seed, news.truth)
      drawLine(context, x1, y1, x2, y2, INK)
    }
  }

  // The page's own guess as it makes it: its angle or line, turned another way from the one it saw.
  const drawGuess = (context: CanvasRenderingContext2D, news: RoundNews): void => {
    const guess = Number(slider.value)
    if (news.kind === 'angle') {
      const { turn } = angleLayout(news.seed)
      drawAngle(context, ESTIMATE_WIDTH / 2, ESTIMATE_HEIGHT / 2 + 60, turn + GUESS_TURN, guess, ctx.colorOf(ctx.me.id))
    } else if (news.kind === 'length') {
      drawLine(context, (ESTIMATE_WIDTH - guess) / 2, ESTIMATE_HEIGHT / 2, (ESTIMATE_WIDTH + guess) / 2, ESTIMATE_HEIGHT / 2, ctx.colorOf(ctx.me.id))
    }
  }

  // The answer, with everyone's guesses beside it.
  const drawReveal = (context: CanvasRenderingContext2D, news: RoundNews, answers: RevealNews): void => {
    if (news.kind === 'dots') {
      context.globalAlpha = 0.5
      drawThing(context, news)
      context.globalAlpha = 1
      context.fillStyle = INK
      context.font = '800 72px system-ui, sans-serif'
      context.fillText(String(news.truth), ESTIMATE_WIDTH / 2, ESTIMATE_HEIGHT / 2 + 24)
      return
    }
    if (news.kind === 'angle') {
      const { x, y, turn } = angleLayout(news.seed)
      for (const guess of answers.guesses) {
        if (guess.value !== null) drawAngle(context, x, y, turn, guess.value, ctx.colorOf(guess.playerId), 3)
      }
      drawAngle(context, x, y, turn, news.truth, INK)
      return
    }
    // Lines, one under another from the same start: the real one first.
    const left = (ESTIMATE_WIDTH - 560) / 2
    const rows = [{ color: INK, length: news.truth }, ...answers.guesses.filter((guess) => guess.value !== null).map((guess) => ({
      color: ctx.colorOf(guess.playerId),
      length: guess.value!,
    }))]
    const spacing = Math.min(44, (ESTIMATE_HEIGHT - 60) / rows.length)
    rows.forEach((row, index) => {
      const y = 40 + index * spacing
      drawLine(context, left, y, left + Math.min(row.length, 580), y, row.color, index === 0 ? 6 : 4)
    })
  }

  const bannerText = (now: number): string => {
    if (!round) return 'Get ready…'
    const heading = `Round ${round.round} of ${ESTIMATE_ROUNDS}: ${QUESTIONS[round.kind]}`
    if (phase === 'ready') return heading
    if (phase === 'show') return `${heading} · look!`
    if (phase === 'guess') return `${heading} · ${Math.max(0, Math.ceil((guessUntil - now) / 1000))} s`
    if (phase === 'locked') return 'Locked in · waiting for the others'
    if (phase === 'reveal') return `The answer: ${round.truth}${round.kind === 'angle' ? '°' : round.kind === 'dots' ? ' dots' : ''}`
    return heading
  }

  const stopAnimating = animate((now) => {
    if (round && phase === 'ready' && now >= showFrom) {
      phase = 'show'
      sfx.show()
    }
    if (round && phase === 'show' && now >= guessFrom) {
      phase = 'guess'
      sfx.hide()
      setControls()
      if (round.kind === 'dots') count.focus()
    }
    if (round && phase === 'guess') {
      const left = Math.ceil((guessUntil - now) / 1000)
      if (left <= TICK_SECONDS && left > 0 && left !== lastTick) {
        lastTick = left
        sfx.tick()
      }
      // Time is up: a slider's guess goes in as it stands; a count only if one has been typed.
      if (now >= guessUntil) {
        if (value() !== null) lockIn()
        else {
          phase = 'locked'
          setControls()
          sfx.buzzer()
        }
      }
    }
    const text = bannerText(now)
    if (banner.textContent !== text) banner.textContent = text

    const context = board.begin()
    context.fillStyle = BACKGROUND
    context.fillRect(0, 0, ESTIMATE_WIDTH, ESTIMATE_HEIGHT)
    context.textAlign = 'center'
    if (!round) return
    if (phase === 'ready') {
      context.fillStyle = INK
      context.font = '700 30px system-ui, sans-serif'
      context.fillText(QUESTIONS[round.kind], ESTIMATE_WIDTH / 2, ESTIMATE_HEIGHT / 2)
    } else if (phase === 'show') drawThing(context, round)
    else if (phase === 'reveal' && reveal) drawReveal(context, round, reveal)
    else if (round.kind !== 'dots') drawGuess(context, round)
    else {
      context.fillStyle = '#8ea4bd'
      context.font = '700 30px system-ui, sans-serif'
      context.fillText(phase === 'locked' ? 'Locked in' : 'How many were there?', ESTIMATE_WIDTH / 2, ESTIMATE_HEIGHT / 2)
    }
  })

  setControls()

  return {
    message(message) {
      switch (message.type) {
        case 'round': {
          round = message.data
          reveal = undefined
          const now = performance.now()
          showFrom = now + round.readyMs
          guessFrom = showFrom + round.showMs
          guessUntil = guessFrom + round.guessMs
          phase = 'ready'
          lastTick = 0
          dots = round.kind === 'dots' ? dotLayout(round.seed, round.truth) : []
          const limits = ESTIMATE_GUESS_LIMITS[round.kind]
          slider.min = String(round.kind === 'angle' ? 5 : limits.min)
          slider.max = String(round.kind === 'angle' ? 175 : 580)
          slider.value = String(round.kind === 'angle' ? 90 : 300)
          count.value = ''
          results.replaceChildren()
          for (const player of ctx.players) strip.mark(player.id, '')
          setControls()
          return
        }
        case 'guessed':
          if (message.data.round === round?.round) strip.mark(message.data.playerId, '✓')
          return
        case 'reveal': {
          if (message.data.round !== round?.round) return
          reveal = message.data
          phase = 'reveal'
          setControls()
          const mine = message.data.guesses.find((guess) => guess.playerId === ctx.me.id)
          if (mine && mine.off <= 5) sfx.correct()
          else sfx.otherDone()
          const sorted = [...message.data.guesses].sort((a, b) => a.off - b.off)
          results.replaceChildren(...sorted.map((guess) => {
            const swatch = element('span', 'mg-swatch')
            swatch.style.background = ctx.colorOf(guess.playerId)
            const said = guess.value === null ? 'no guess' : `${guess.value}${message.data.kind === 'angle' ? '°' : ''}`
            return element('li', guess.playerId === ctx.me.id ? 'is-me' : '',
              swatch, ctx.nameOf(guess.playerId), element('span', '', `${said} · ${guess.off}% off`))
          }))
          for (const guess of message.data.guesses) strip.mark(guess.playerId, `${guess.off}%`)
          return
        }
      }
    },
    finished() {
      phase = 'reveal'
      setControls()
    },
    destroy() {
      stopAnimating()
      board.destroy()
    },
  }
})
