import {
  ECHO_MAX_ANSWER_MS,
  ECHO_PADS,
  echoPads,
  echoSequence,
} from '../../../../packages/shared/src/minigames/echo-sequence.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, createHeldKeys, createPlayerStrip } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Phase = 'waiting' | 'watch' | 'repeat' | 'passed' | 'failed' | 'out'

// Of each step of the playback, how much the pad is lit (the rest is a gap, so a pad lit twice reads as twice).
const LIT_SHARE = 0.7
// How long a pad stays lit when pressed.
const PRESS_LIGHT_MS = 180
const TICK_SECONDS = 3

// 1 to 9 on the top row of the keyboard, left to right from the grid's top row; and on the number pad, as it is
// laid out (7, 8, 9 on top).
const PAD_KEYS: Readonly<Record<string, number>> = {
  Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3, Digit5: 4, Digit6: 5, Digit7: 6, Digit8: 7, Digit9: 8,
  Numpad7: 0, Numpad8: 1, Numpad9: 2, Numpad4: 3, Numpad5: 4, Numpad6: 5, Numpad1: 6, Numpad2: 7, Numpad3: 8,
}

// Echo Sequence on the page. It plays each round's sequence on its own clock, from when the round arrives, then takes
// the player's presses, telling them at once if one is wrong. It sends their answer when they finish, slip, or run
// out of time, with how long it took (from when the sequence finished playing to the last press, by the presses' own
// time stamps), which settles a tie; the server's say on who is out comes in the result.
// The pads are all alike but for the small number in the middle of each (the key that presses it), and the note it
// plays. They are spaced well apart, so a click that is a little off lands between them instead of on the wrong one.
// A bar along the bottom shows how much of the time to repeat it is left, draining as it runs, red for the last few
// seconds (when the ticks sound); when the player finishes or slips it stops, to show what they had left.
// Sounds: each pad's own note as it lights or is pressed, ticks as time runs out, a blip for a sequence done, and a
// buzzer for a mistake.
export default defineClientMinigame(echoSequence, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const pads = Array.from({ length: ECHO_PADS }, (_, index) => {
    // A small number in the middle: which key it is (1 to 9, left to right, top row first).
    const pad = element('button', 'ep-pad', element('span', 'ep-number', String(index + 1)))
    pad.type = 'button'
    pad.setAttribute('aria-label', `Pad ${index + 1}`)
    return pad
  })
  const progress = element('p', 'ep-progress', '')
  const timeLeft = element('div', 'ep-time-left')
  const timeBar = element('div', 'ep-time', timeLeft)
  // The banner says the seconds left for anyone who cannot see the bar.
  timeBar.setAttribute('aria-hidden', 'true')
  ctx.root.append(element('div', 'mg-game', strip.element, banner,
    element('div', 'ep-main', element('div', 'ep-pads', ...pads), progress), timeBar))

  let phase: Phase = 'waiting'
  let round = 0
  let sequence: number[] = []
  let playFrom = 0
  let stepMs = 0
  let inputUntil = 0
  // When the sequence finished playing, which is when the time to repeat it starts.
  let inputFrom = 0
  let inputMs = 0
  let playing = false
  const pressed: number[] = []
  let heardStep = -1
  let lastTick = 0
  const pressedAt = new Map<number, number>()

  // `at` is when the last press was made (or the time was up).
  const send = (at: number): void => {
    ctx.send('answer', { round, pads: [...pressed], ms: Math.round(Math.min(ECHO_MAX_ANSWER_MS, Math.max(0, at - inputFrom))) })
  }

  const press = (pad: number, at: number): void => {
    if (phase !== 'repeat') return
    pressedAt.set(pad, performance.now())
    sfx.pad(pad)
    pressed.push(pad)
    const index = pressed.length - 1
    if (pad !== sequence[index]) {
      phase = 'failed'
      sfx.buzzer()
      send(at)
      return
    }
    if (pressed.length === sequence.length) {
      phase = 'passed'
      sfx.correct()
      send(at)
    }
  }

  pads.forEach((pad, index) => {
    pad.addEventListener('pointerdown', (event) => {
      event.preventDefault()
      press(index, event.timeStamp)
    })
  })
  const keys = createHeldKeys(Object.keys(PAD_KEYS), (code, event) => press(PAD_KEYS[code], event.timeStamp))

  const bannerText = (now: number): string => {
    if (phase === 'waiting') return 'Get ready…'
    // The length, not the round number: the two are three apart, which is confusing next to each other.
    if (phase === 'out') return `You are out · ${sequence.length} long`
    if (phase === 'watch') return `Watch and listen: ${sequence.length} long`
    if (phase === 'repeat') return `Your turn! ${Math.max(0, Math.ceil((inputUntil - now) / 1000))} s`
    if (phase === 'passed') return 'Got it! Waiting for the others…'
    return 'Wrong!'
  }

  const stopAnimating = animate((now) => {
    // The playback: which step is on, whether its pad is lit, and its note once.
    let lit: number | undefined
    if (phase === 'watch' || (phase === 'out' && now < playFrom + stepMs * sequence.length)) {
      const since = now - playFrom
      const step = Math.floor(since / stepMs)
      if (since >= 0 && step < sequence.length) {
        if (since - step * stepMs < stepMs * LIT_SHARE) lit = sequence[step]
        if (step !== heardStep) {
          heardStep = step
          sfx.pad(sequence[step])
        }
      } else if (since >= stepMs * sequence.length && phase === 'watch') {
        if (playing) {
          phase = 'repeat'
          inputFrom = playFrom + stepMs * sequence.length
          inputUntil = now + inputMs
          lastTick = 0
        } else phase = 'out'
      }
    }
    if (phase === 'repeat') {
      const left = Math.ceil((inputUntil - now) / 1000)
      timeLeft.style.transform = `scaleX(${Math.min(1, Math.max(0, (inputUntil - now) / inputMs))})`
      timeBar.classList.toggle('is-low', left <= TICK_SECONDS)
      if (left <= TICK_SECONDS && left > 0 && left !== lastTick) {
        lastTick = left
        sfx.tick()
      }
      if (now >= inputUntil) {
        phase = 'failed'
        sfx.buzzer()
        send(now)
      }
    }
    pads.forEach((pad, index) => {
      const pressedRecently = now - (pressedAt.get(index) ?? -Infinity) < PRESS_LIGHT_MS
      pad.classList.toggle('is-lit', lit === index || pressedRecently)
      pad.disabled = phase !== 'repeat'
    })
    // Shown while repeating, and kept (stopped) once the player is done, to show what they had left.
    timeBar.classList.toggle('is-shown', phase === 'repeat' || phase === 'passed' || phase === 'failed')
    timeBar.classList.toggle('is-passed', phase === 'passed')
    timeBar.classList.toggle('is-failed', phase === 'failed')
    const text = bannerText(now)
    if (banner.textContent !== text) banner.textContent = text
    const steps = phase === 'repeat' || phase === 'passed' || phase === 'failed' ? `${pressed.length} of ${sequence.length}` : ''
    if (progress.textContent !== steps) progress.textContent = steps
  })

  return {
    message(message) {
      switch (message.type) {
        case 'round': {
          const data = message.data
          round = data.round
          sequence = echoPads(data.seed, data.length)
          stepMs = data.stepMs
          inputMs = data.inputMs
          playFrom = performance.now() + data.leadMs
          playing = data.players.includes(ctx.me.id)
          pressed.length = 0
          heardStep = -1
          timeLeft.style.transform = 'scaleX(1)'
          timeBar.classList.remove('is-low')
          phase = playing ? 'watch' : 'out'
          for (const player of ctx.players) if (data.players.includes(player.id)) strip.mark(player.id, '')
          return
        }
        case 'result':
          for (const id of message.data.passed) strip.mark(id, `✓ ${sequence.length}`)
          for (const id of message.data.failed) strip.mark(id, '✗')
          if (message.data.failed.includes(ctx.me.id)) {
            playing = false
            if (phase !== 'failed') sfx.buzzer()
            phase = 'out'
          }
          return
      }
    },
    finished() {
      if (phase === 'repeat' || phase === 'watch') phase = 'out'
      playing = false
    },
    destroy() {
      stopAnimating()
      keys.destroy()
    },
  }
})
