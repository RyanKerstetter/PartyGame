import {
  CLASH_COLORS,
  COLOR_CLASH_WORDS,
  colorClash,
  isMatch,
  makeCards,
  type Card,
} from '../../../../packages/shared/src/minigames/color-clash.ts'
import { sfx } from '../sound.ts'
import { element } from '../ui/dom.ts'
import { animate, countdownBeeps, countdownNumber, createHeldKeys, createPlayerStrip } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Phase = 'waiting' | 'countdown' | 'go' | 'done' | 'missed'

const ACCEPT_KEYS = ['ArrowLeft', 'KeyA']
const REJECT_KEYS = ['ArrowRight', 'KeyD']
// How long a right or wrong answer's outline stays on the next word.
const FLASH_MS = 180

// Color Clash on the page. It times its own player, from the frame the first word is shown on to each answer (the
// event's own time stamp), and tells them at once whether each was right.
// Sounds: the countdown and GO, a blip for a right answer and a buzz for a wrong one, the hand-in sound when the last
// word is done, and a buzzer if time runs out.
export default defineClientMinigame(colorClash, (ctx) => {
  const strip = createPlayerStrip(ctx.players, ctx.colorOf, ctx.me.id)
  const banner = element('p', 'mg-banner', 'Get ready…')
  const word = element('p', 'cw-word', '…')
  const acceptButton = element('button', '', '✓ Accept', element('small', '', '← or A'))
  const rejectButton = element('button', '', '✗ Reject', element('small', '', '→ or D'))
  for (const button of [acceptButton, rejectButton]) {
    button.type = 'button'
    button.disabled = true
  }
  const bar = element('span')
  bar.style.width = '0%'
  const stats = element('p', 'cw-stats', `Accept a word only if its ink is the colour it names.`)
  ctx.root.append(element('div', 'mg-game', strip.element, banner,
    element('div', 'cw-main', word, element('div', 'cw-buttons', acceptButton, rejectButton), element('div', 'cw-progress', bar), stats)))

  let phase: Phase = 'waiting'
  let cards: Card[] = []
  let index = 0
  let mistakes = 0
  let goTime = 0
  let goAt = 0
  let timeoutMs = 0
  let flashUntil = 0
  const beep = countdownBeeps()

  const show = (): void => {
    const card = cards[index]
    if (!card) return
    word.textContent = CLASH_COLORS[card.word].name
    word.style.color = CLASH_COLORS[card.ink].ink
  }

  const answer = (accept: boolean, at: number): void => {
    if (phase !== 'go') return
    const card = cards[index]
    const ms = Math.max(0, at - goAt)
    ctx.send('answer', { index, accept, ms })
    const right = accept === isMatch(card)
    if (!right) mistakes += 1
    word.classList.toggle('is-right', right)
    word.classList.toggle('is-wrong', !right)
    flashUntil = performance.now() + FLASH_MS
    index += 1
    bar.style.width = `${(index / COLOR_CLASH_WORDS) * 100}%`
    strip.mark(ctx.me.id, `${index}/${COLOR_CLASH_WORDS}`)
    if (index < cards.length) {
      if (right) sfx.correct()
      else sfx.wrong()
      show()
      return
    }
    phase = 'done'
    if (right) sfx.handIn()
    else sfx.wrong()
    acceptButton.disabled = true
    rejectButton.disabled = true
    word.textContent = 'Done!'
    word.style.color = ''
    stats.textContent = `${(ms / 1000).toFixed(2)} s · ${mistakes} mistake${mistakes === 1 ? '' : 's'}`
    banner.textContent = 'Waiting for the others…'
  }

  acceptButton.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    answer(true, event.timeStamp)
  })
  rejectButton.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    answer(false, event.timeStamp)
  })
  const keys = createHeldKeys([...ACCEPT_KEYS, ...REJECT_KEYS], (code, event) => answer(ACCEPT_KEYS.includes(code), event.timeStamp))

  const stopAnimating = animate((now) => {
    if (flashUntil && now > flashUntil) {
      flashUntil = 0
      word.classList.remove('is-right', 'is-wrong')
    }
    if (phase === 'countdown') {
      if (now >= goTime) {
        phase = 'go'
        goAt = now
        sfx.go()
        acceptButton.disabled = false
        rejectButton.disabled = false
        show()
      } else {
        banner.textContent = `Get ready… ${countdownNumber(goTime - now)}`
        beep(goTime - now)
      }
    }
    if (phase === 'go') {
      const elapsed = now - goAt
      if (elapsed > timeoutMs) {
        phase = 'missed'
        sfx.buzzer()
        acceptButton.disabled = true
        rejectButton.disabled = true
        word.textContent = 'Time!'
        word.style.color = ''
        banner.textContent = 'Out of time'
        return
      }
      const text = `${(elapsed / 1000).toFixed(1)} s · ${mistakes} mistake${mistakes === 1 ? '' : 's'}`
      if (stats.textContent !== text) stats.textContent = text
      const left = `Word ${index + 1} of ${COLOR_CLASH_WORDS}`
      if (banner.textContent !== left) banner.textContent = left
    }
  })

  return {
    message(message) {
      switch (message.type) {
        case 'round':
          if (phase !== 'waiting') return
          cards = makeCards(message.data.seed)
          goTime = performance.now() + message.data.countdownMs
          timeoutMs = message.data.timeoutMs
          phase = 'countdown'
          for (const player of ctx.players) strip.mark(player.id, `0/${COLOR_CLASH_WORDS}`)
          return
        case 'progress':
          if (message.data.playerId !== ctx.me.id) strip.mark(message.data.playerId, `${message.data.done}/${COLOR_CLASH_WORDS}`)
          return
      }
    },
    finished() {
      acceptButton.disabled = true
      rejectButton.disabled = true
      if (phase === 'go' || phase === 'countdown') phase = 'missed'
      banner.textContent = 'Over!'
    },
    destroy() {
      stopAnimating()
      keys.destroy()
    },
  }
})
