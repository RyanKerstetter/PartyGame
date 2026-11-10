import {
  exactTime,
  formatOffset,
  formatSeconds,
  rankPresses,
} from '../../../../packages/shared/src/minigames/exact-time.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { placeName } from '../ui/standings.ts'
import { animate, countdownBeeps, countdownNumber, createPlayerStrip } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Phase = 'waiting' | 'countdown' | 'go' | 'pressed' | 'missed' | 'revealed'

// Split Second on the page. The page times its own player: from the frame GO was shown on to the moment of the press
// (the event's own time stamp, not when the page got round to it), so the server's distance does not count.
// Sounds: the countdown, GO, the press, and a buzzer if it is too late. Others' presses make none, so nobody can time
// theirs by ear from someone else's.
export default defineClientMinigame(exactTime, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const targetLine = element('p', 'xt-target', 'Get ready…')
  const big = element('p', 'xt-big')
  big.setAttribute('aria-live', 'polite')
  const button = element('button', 'xt-button', 'STOP')
  button.type = 'button'
  button.disabled = true
  button.style.setProperty('--player', ctx.colorOf(ctx.me.id))
  const hint = element('p', 'xt-hint', 'Click the button or press Space when you think the time is up.')
  const reveal = element('div', 'xt-reveal')
  reveal.hidden = true
  ctx.root.append(element('div', 'xt', strip.element, element('div', 'xt-main', targetLine, big, button, hint), reveal))

  let phase: Phase = 'waiting'
  let goTime = 0
  let goAt = 0
  let timeoutMs = 0
  const beep = countdownBeeps()

  const press = (at: number): void => {
    if (phase !== 'go') return
    phase = 'pressed'
    sfx.press()
    ctx.send('press', { elapsedMs: Math.max(0, at - goAt) })
    big.textContent = 'Locked in!'
    big.className = 'xt-big'
    button.disabled = true
    strip.mark(ctx.me.id, '✓')
  }

  // The press is when the button went down, not when it came back up.
  button.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    press(event.timeStamp)
  })
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.code !== 'Space' && event.code !== 'Enter') return
    event.preventDefault()
    if (!event.repeat) press(event.timeStamp)
  }
  window.addEventListener('keydown', onKeyDown)

  const stopAnimating = animate((now) => {
    if (phase === 'countdown') {
      if (now >= goTime) {
        phase = 'go'
        goAt = now
        sfx.go()
        big.textContent = 'GO!'
        big.className = 'xt-big is-go'
        button.disabled = false
      } else {
        big.textContent = String(countdownNumber(goTime - now))
        beep(goTime - now)
      }
    } else if (phase === 'go' && now - goAt > timeoutMs) {
      phase = 'missed'
      sfx.buzzer()
      big.textContent = 'Too late!'
      big.className = 'xt-big'
      button.disabled = true
    }
  })

  const showReveal = (targetMs: number, presses: ReadonlyArray<{ playerId: string; elapsedMs: number | null }>): void => {
    phase = 'revealed'
    button.disabled = true
    const mine = presses.find((entry) => entry.playerId === ctx.me.id)?.elapsedMs
    big.className = 'xt-big'
    big.textContent = mine === null || mine === undefined
      ? 'No time'
      : `${formatSeconds(mine)} (${formatOffset(mine - targetMs)})`
    hint.textContent = ''

    // Everyone on one scale, from nothing to a little past the target or the latest press, closest first.
    const latest = Math.max(targetMs, ...presses.map((entry) => entry.elapsedMs ?? 0))
    const scale = Math.max(targetMs * 1.4, latest * 1.05)
    const percent = (ms: number): string => `${Math.min(100, (ms / scale) * 100)}%`
    const rows = rankPresses(targetMs, presses).map((standing) => {
      const elapsed = presses.find((entry) => entry.playerId === standing.playerId)?.elapsedMs ?? null
      const track = element('div', 'xt-track')
      const targetMark = element('span', 'xt-target-mark')
      targetMark.style.left = percent(targetMs)
      track.append(targetMark)
      if (elapsed !== null) {
        const dot = element('span', 'xt-dot')
        dot.style.left = percent(elapsed)
        dot.style.background = ctx.colorOf(standing.playerId)
        track.append(dot)
      }
      return element('li', standing.playerId === ctx.me.id ? 'is-me' : '',
        element('span', 'xt-place', placeName(standing.place)),
        element('span', 'xt-name', ctx.nameOf(standing.playerId)),
        track,
        element('span', 'xt-detail', standing.detail),
      )
    })
    reveal.replaceChildren(
      element('p', 'xt-reveal-title', `The target was ${formatSeconds(targetMs, 2)}`),
      element('ol', 'xt-rows', ...rows),
    )
    reveal.hidden = false
  }

  return {
    message(message) {
      switch (message.type) {
        case 'round':
          if (phase !== 'waiting') return
          targetLine.replaceChildren('Stop the clock at ', element('strong', '', formatSeconds(message.data.targetMs, 2)))
          goTime = performance.now() + message.data.countdownMs
          timeoutMs = message.data.timeoutMs
          phase = 'countdown'
          return
        case 'pressed':
          strip.mark(message.data.playerId, '✓')
          return
        case 'reveal':
          showReveal(message.data.targetMs, message.data.presses)
          return
      }
    },
    destroy() {
      stopAnimating()
      window.removeEventListener('keydown', onKeyDown)
    },
  }
})
