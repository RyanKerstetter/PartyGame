import { champion, currentRound, isBye, type Bracket } from '../../../../packages/shared/src/bracket.ts'
import {
  isFalseStart,
  QUICK_DRAW_BRACKET_MS,
  QUICK_DRAW_WINS,
  quickDraw,
} from '../../../../packages/shared/src/minigames/quick-draw.ts'
import type { ToClient } from '../../../../packages/shared/src/index.ts'
import { sfx } from '../sound.ts'
import { renderBracket } from '../ui/bracket.ts'
import { element } from '../ui/dom.ts'
import { animate, countdownNumber, createBoard, createHeldKeys, mixColor } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'

type Message = ToClient<typeof quickDraw.protocol>
type News = Extract<Message, { type: 'bracket' }>['data']
type DuelNews = Extract<Message, { type: 'duel' }>['data']
type ResultNews = Extract<Message, { type: 'result' }>['data']
type Mine = { slot: number; side: 0 | 1; opponent: string }
// A duel's round as this page has it: when its news arrived, and the frame DRAW was shown on.
type Showing = { news: DuelNews; at: number; drawnAt?: number }
// How a cowboy is drawn: gun in its holster or drawn (and when it fired), and whether (and when) it was hit.
type Stance = { drawn: boolean; firedAt?: number; hitAt?: number; label?: string }

const WIDTH = 900
const HEIGHT = 440
const GROUND = 350
const HORIZON = 280
// Where the two cowboys stand, each at their end.
const LEFT_X = 170
const RIGHT_X = WIDTH - 170
// Over each cowboy's head, the time they fired in. The words that say who won the round go higher, between the score
// at the top and these, so a long name (which makes the words wide) cannot cover a time.
const LABEL_Y = GROUND - 180
const RESULT_WORDS_Y = 118
const HEARTBEAT_MS = 800
const FLASH_MS = 120
const FALL_MS = 500

const SKY = ['#2b1d3a', '#5a2d4a', '#a2463a', '#d9733a']
const SUN = '#f5b041'
const MESA = '#5a2d24'
const SAND = '#c8915a'
const SAND_DARK = '#b07d4c'
const CACTUS = '#3d5a35'
const SKIN = '#e0b48a'
const HAT = '#5b3a1f'
const DENIM = '#2f3b55'
const GUN = '#9aa3ad'
const INK = '#fdf3e1'

// Quick Draw on the page: a dusk desert with two cowboys at either end, the page's own player on the left. It times
// its own player, from the frame DRAW is shown on to the press (the event's own time stamp); a press before that frame
// is a false start. The page's own cowboy draws and fires the moment the player does; the other's is shown with the
// round's result, each with the time they fired in over their head, and who won the round across the top. Anyone not
// in a duel watches one, as in Slingshot.
// Sounds: a gust of wind as each round starts, a heartbeat while the duellists wait, a bell at DRAW, the shot (and an
// "aww" for a false start), the other's shot and a cowboy falling at the result, and the end of the player's duel.
export default defineClientMinigame(quickDraw, (ctx) => {
  const banner = element('p', 'mg-banner', 'Get ready…')
  const tabs = element('div', 'mg-tabs')
  tabs.hidden = true
  const area = element('div', 'mg-area')
  const hint = element('p', 'mg-hint', 'Press Space or click the moment it says DRAW. Fire early and the round goes to the other.')
  const overlayTitle = element('h3', 'mg-overlay-title')
  const overlayNote = element('p', 'mg-overlay-note')
  const bracketView = element('div', 'bracket')
  const overlay = element('div', 'mg-overlay', overlayTitle, overlayNote, bracketView)
  ctx.root.append(element('div', 'mg-game', banner, tabs, area, hint, overlay))
  const board = createBoard(area, WIDTH, HEIGHT)
  board.canvas.classList.add('is-pointer')

  const everyone = new Set(ctx.players.map((player) => player.id))
  let news: News | undefined
  let newsAt = 0
  let watching: number | undefined
  // Each duel's round on, and its last result, by slot.
  const showing = new Map<number, Showing>()
  const results = new Map<number, { news: ResultNews; at: number }>()
  // The page's own shot in its duel's round on.
  // The page's own shot in a round: when, whether it was a false start, and how long after DRAW (the page's own timing,
  // which the server may not have heard in time to say, if it had already decided the round).
  let myShot: { round: number; at: number; falseStart: boolean; reactionMs: number } | undefined
  let lastBeat = 0
  // Sounds waiting to be played a moment later (a fall after a shot).
  const later: Array<{ at: number; play: () => void }> = []
  const heard = new Set<string>()
  // A tumbleweed blowing across during each wait: where it starts, how fast, and how big.
  const tumbleweeds = new Map<string, { from: number; speed: number; size: number }>()

  const nameOf = (playerId: string): string => ctx.nameOf(playerId)

  const myDuel = (): Mine | undefined => {
    if (news?.phase !== 'playing') return undefined
    const slots = currentRound(news.bracket)?.slots ?? []
    for (let slot = 0; slot < slots.length; slot += 1) {
      const players = slots[slot].players as readonly string[]
      const side = players.indexOf(ctx.me.id)
      if (side !== -1 && players.length === 2 && slots[slot].winner === null) {
        return { slot, side: side as 0 | 1, opponent: players[side === 0 ? 1 : 0] }
      }
    }
    return undefined
  }

  // Which duel is shown: the player's own (and still, once it is over, until they choose another), or the one they
  // chose, or the first still being fought.
  const shownSlot = (): number | undefined => {
    if (news?.phase !== 'playing') return undefined
    const slots = currentRound(news.bracket)?.slots ?? []
    const mine = slots.findIndex((slot) => !isBye(slot) && (slot.players as readonly string[]).includes(ctx.me.id))
    if (mine !== -1 && (slots[mine].winner === null || watching === undefined)) return mine
    const duels = slots.flatMap((slot, index) => (isBye(slot) ? [] : [{ index, slot }]))
    if (watching !== undefined && duels.some((duel) => duel.index === watching)) return watching
    return (duels.find((duel) => duel.slot.winner === null) ?? duels[0])?.index
  }

  // Where a duel's round is, on this page's clock.
  const stageOf = (show: Showing, result: ResultNews | undefined, now: number): 'ready' | 'wait' | 'draw' | 'result' => {
    if (result && result.round === show.news.round) return 'result'
    const since = now - show.at
    if (since < show.news.readyMs) return 'ready'
    if (since < show.news.readyMs + show.news.waitMs) return 'wait'
    return 'draw'
  }

  // ---------------------------------------------------------------- firing

  const fire = (at: number): void => {
    const mine = myDuel()
    const show = mine && showing.get(mine.slot)
    if (!mine || !show || myShot?.round === show.news.round) return
    if (results.get(mine.slot)?.news.round === show.news.round) return
    // Before the frame DRAW was shown on, it is a false start, whatever the clock says.
    const early = show.drawnAt === undefined || at < show.drawnAt
    const reactionMs = early ? 0 : at - show.drawnAt!
    if (!early && reactionMs > show.news.pressMs) return
    ctx.send('press', { round: show.news.round, early, reactionMs })
    const falseStart = isFalseStart(early, reactionMs)
    myShot = { round: show.news.round, at: performance.now(), falseStart, reactionMs }
    if (falseStart) sfx.foul()
    else sfx.gunshot()
  }

  board.canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    fire(event.timeStamp)
  })
  const keys = createHeldKeys(['Space', 'Enter'], (_code, event) => fire(event.timeStamp))

  // ---------------------------------------------------------------- the bracket and the tabs

  const showNews = (previous: News | undefined): void => {
    if (!news) return
    const winner = news.phase === 'done' ? champion(news.bracket, everyone) : undefined
    renderBracket(bracketView, news.bracket, { me: ctx.me.id, nameOf, colorOf: ctx.colorOf }, winner)
    if (news.phase === 'bracket' && previous && previous.phase !== 'bracket') sfx.pick()
    if (news.phase !== 'playing' || previous?.phaseFrom !== news.phaseFrom) {
      showing.clear()
      results.clear()
      myShot = undefined
      watching = undefined
    }
    const slots = news.phase === 'playing' ? currentRound(news.bracket)?.slots ?? [] : []
    const inOne = myDuel() !== undefined
    const buttons = inOne ? [] : slots.flatMap((slot, index) => {
      if (isBye(slot)) return []
      const button = element('button', '', slot.players.map(nameOf).join(' vs '))
      button.type = 'button'
      button.dataset.slot = String(index)
      button.addEventListener('click', () => {
        watching = index
      })
      return [button]
    })
    tabs.replaceChildren(...buttons)
    tabs.hidden = buttons.length < 2
  }

  const roundAbout = (bracket: Bracket): string => {
    const slots = currentRound(bracket)?.slots ?? []
    const mine = slots.find((slot) => (slot.players as readonly string[]).includes(ctx.me.id))
    if (!mine) return 'You are out. You can watch any duel.'
    if (isBye(mine)) return 'You have a bye this round: you go through without a duel.'
    return `You duel ${nameOf(mine.players.find((id) => id !== ctx.me.id) ?? '')}.`
  }

  // ---------------------------------------------------------------- drawing

  const drawScene = (context: CanvasRenderingContext2D): void => {
    SKY.forEach((color, band) => {
      context.fillStyle = color
      context.fillRect(0, (band * HORIZON) / SKY.length, WIDTH, HORIZON / SKY.length + 1)
    })
    context.fillStyle = SUN
    context.beginPath()
    context.arc(WIDTH / 2, HORIZON, 70, Math.PI, 0)
    context.fill()
    // Mesas far off.
    context.fillStyle = MESA
    for (const [x, width, height] of [[40, 190, 70], [300, 120, 45], [610, 220, 85], [820, 120, 50]]) {
      context.beginPath()
      context.moveTo(x, HORIZON)
      context.lineTo(x + 18, HORIZON - height)
      context.lineTo(x + width - 18, HORIZON - height)
      context.lineTo(x + width, HORIZON)
      context.fill()
    }
    context.fillStyle = SAND
    context.fillRect(0, HORIZON, WIDTH, HEIGHT - HORIZON)
    context.fillStyle = SAND_DARK
    for (let row = 0; row < 5; row += 1) {
      const y = HORIZON + 14 + row * 30
      for (let x = (row * 57) % 120; x < WIDTH; x += 120) context.fillRect(x, y, 40 - row * 4, 3)
    }
    // A cactus at each side, far back.
    for (const x of [50, WIDTH - 60]) {
      context.fillStyle = CACTUS
      context.fillRect(x, HORIZON - 60, 12, 75)
      context.fillRect(x - 14, HORIZON - 35, 8, 22)
      context.fillRect(x - 14, HORIZON - 19, 18, 7)
      context.fillRect(x + 18, HORIZON - 48, 8, 26)
      context.fillRect(x + 8, HORIZON - 28, 18, 7)
    }
  }

  // A cowboy at `x`, facing `facing` (1 right, -1 left), in their colour.
  const drawCowboy = (context: CanvasRenderingContext2D, x: number, facing: number, color: string, stance: Stance, now: number): void => {
    const falling = stance.hitAt === undefined ? 0 : Math.min(1, Math.max(0, (now - stance.hitAt) / FALL_MS))
    context.save()
    context.translate(x, GROUND)
    context.scale(facing, 1)
    // Knocked back and over.
    context.rotate(-falling * 1.3)
    context.fillStyle = DENIM
    context.fillRect(-14, -58, 11, 58)
    context.fillRect(3, -58, 11, 58)
    context.fillStyle = '#3b2716'
    context.fillRect(-16, -4, 14, 6)
    context.fillRect(2, -4, 14, 6)
    // Shirt, belt and holster.
    context.fillStyle = color
    context.fillRect(-18, -118, 36, 62)
    context.fillStyle = mixColor(color, '#000000', 0.4)
    context.fillRect(-18, -64, 36, 7)
    context.fillStyle = '#3b2716'
    context.fillRect(12, -64, 9, 22)
    // Head, bandana and hat.
    context.fillStyle = SKIN
    context.beginPath()
    context.arc(0, -132, 14, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = mixColor(color, '#000000', 0.25)
    context.beginPath()
    context.moveTo(-12, -122)
    context.lineTo(12, -122)
    context.lineTo(4, -110)
    context.fill()
    if (stance.hitAt === undefined || now < stance.hitAt) {
      context.fillStyle = HAT
      context.fillRect(-12, -162, 24, 18)
      context.fillRect(-28, -146, 56, 6)
    }
    // The arm: hand on the holster, or out with the gun at the other.
    context.strokeStyle = color
    context.lineWidth = 9
    context.lineCap = 'round'
    context.beginPath()
    context.moveTo(8, -110)
    if (stance.drawn) context.lineTo(40, -106)
    else context.lineTo(18, -70)
    context.stroke()
    context.fillStyle = GUN
    if (stance.drawn) {
      context.fillRect(38, -111, 24, 6)
      context.fillRect(40, -107, 6, 10)
      if (stance.firedAt !== undefined && now - stance.firedAt < FLASH_MS) {
        context.fillStyle = '#ffe28a'
        context.beginPath()
        for (let point = 0; point < 10; point += 1) {
          const angle = (point / 10) * Math.PI * 2
          const reach = point % 2 === 0 ? 16 : 6
          context.lineTo(68 + Math.cos(angle) * reach, -108 + Math.sin(angle) * reach)
        }
        context.fill()
      } else if (stance.firedAt !== undefined && now - stance.firedAt < 900) {
        // A curl of smoke from the barrel.
        const age = (now - stance.firedAt) / 900
        context.fillStyle = `rgb(240 240 240 / ${Math.round((1 - age) * 50)}%)`
        context.beginPath()
        context.arc(66 + age * 6, -112 - age * 30, 5 + age * 8, 0, Math.PI * 2)
        context.fill()
      }
    } else context.fillRect(14, -66, 6, 12)
    context.restore()
    // The hat flies off as they go down.
    if (stance.hitAt !== undefined && now >= stance.hitAt) {
      const flight = Math.min(1, (now - stance.hitAt) / 700)
      context.fillStyle = HAT
      context.save()
      context.translate(x - facing * flight * 60, GROUND - 160 - Math.sin(flight * Math.PI) * 50 + flight * 140)
      context.rotate(-facing * flight * 2.5)
      context.fillRect(-12, -10, 24, 14)
      context.fillRect(-26, 4, 52, 5)
      context.restore()
    }
    // The time a player fired in (or that it was too early or too late), over their head. It is outlined to read against
    // the sky, and the words across the middle are kept clear of it (see RESULT_WORDS_Y).
    if (stance.label) {
      context.textAlign = 'center'
      context.font = '700 21px Georgia, serif'
      context.lineWidth = 5
      context.lineJoin = 'round'
      context.strokeStyle = 'rgb(40 20 10 / 75%)'
      context.strokeText(stance.label, x, LABEL_Y)
      context.fillStyle = INK
      context.fillText(stance.label, x, LABEL_Y)
    }
  }

  const drawScore = (context: CanvasRenderingContext2D, players: readonly string[], score: readonly number[], turned: boolean): void => {
    context.font = '700 18px Georgia, serif'
    for (const side of [0, 1] as const) {
      const id = players[side]
      if (!id) continue
      const onLeft = (side === 0) !== turned
      const x = onLeft ? 30 : WIDTH - 30
      context.textAlign = onLeft ? 'left' : 'right'
      context.fillStyle = INK
      context.fillText(nameOf(id), x, 34)
      for (let win = 0; win < QUICK_DRAW_WINS; win += 1) {
        context.fillStyle = win < (score[side] ?? 0) ? '#f5c518' : 'rgb(0 0 0 / 30%)'
        const starX = onLeft ? x + 10 + win * 26 : x - 10 - win * 26
        context.beginPath()
        for (let point = 0; point < 10; point += 1) {
          const angle = -Math.PI / 2 + (point / 10) * Math.PI * 2
          const reach = point % 2 === 0 ? 10 : 4
          context.lineTo(starX + Math.cos(angle) * reach, 54 + Math.sin(angle) * reach)
        }
        context.fill()
      }
    }
  }

  // Words across the middle, made smaller if they would not fit (a long name in "… wins the round").
  const bigText = (context: CanvasRenderingContext2D, text: string, color = INK, size = 64, y = 170): void => {
    context.textAlign = 'center'
    context.font = `800 ${size}px Georgia, serif`
    const room = WIDTH - 40
    const wide = context.measureText(text).width
    if (wide > room) context.font = `800 ${Math.max(14, Math.floor((size * room) / wide))}px Georgia, serif`
    context.lineWidth = 6
    context.lineJoin = 'round'
    context.strokeStyle = 'rgb(40 20 10 / 70%)'
    context.strokeText(text, WIDTH / 2, y)
    context.fillStyle = color
    context.fillText(text, WIDTH / 2, y)
  }

  // ---------------------------------------------------------------- every frame

  const stopAnimating = animate((now) => {
    const real = performance.now()
    for (let index = later.length - 1; index >= 0; index -= 1) {
      if (later[index].at > real) continue
      later[index].play()
      later.splice(index, 1)
    }
    const mine = myDuel()
    const slot = shownSlot()
    const slots = news?.phase === 'playing' ? currentRound(news.bracket)?.slots ?? [] : []
    const players = slot === undefined ? [] : ((slots[slot]?.players ?? []) as readonly string[])
    const turned = players.indexOf(ctx.me.id) === 1
    const show = slot === undefined ? undefined : showing.get(slot)
    const result = slot === undefined ? undefined : results.get(slot)

    // The round's stages, and their sounds.
    let stage: ReturnType<typeof stageOf> | undefined
    if (show) {
      stage = stageOf(show, result?.news, real)
      const key = `${slot}:${show.news.round}`
      if (stage === 'draw' && show.drawnAt === undefined) show.drawnAt = now
      if (!heard.has(`${key}:wind`)) {
        heard.add(`${key}:wind`)
        sfx.wind()
      }
      if (stage === 'wait' && mine?.slot === slot && myShot?.round !== show.news.round && real - lastBeat >= HEARTBEAT_MS) {
        lastBeat = real
        sfx.heartbeat()
      }
      if (stage === 'draw' && !heard.has(`${key}:draw`)) {
        heard.add(`${key}:draw`)
        sfx.drawBell()
      }
    }

    // The banner, the bracket between rounds, and which duel is being watched.
    const bannerText = !news ? 'Get ready…'
      : news.phase === 'done' ? 'The tournament is over'
      : news.phase === 'bracket' ? `Round ${news.bracket.rounds.length}`
      : mine ? `Duel with ${nameOf(mine.opponent)} · first to ${QUICK_DRAW_WINS}`
      : players.length === 2 ? `Watching ${players.map(nameOf).join(' vs ')}` : 'Watching'
    if (banner.textContent !== bannerText) banner.textContent = bannerText
    overlay.hidden = news === undefined || news.phase === 'playing'
    if (news && !overlay.hidden) {
      const winner = news.phase === 'done' ? champion(news.bracket, everyone) : undefined
      const title = news.phase === 'done'
        ? (winner ? `${nameOf(winner)} is the fastest gun in the west!` : 'The tournament is over')
        : `Round ${news.bracket.rounds.length} starts in ${countdownNumber(newsAt + QUICK_DRAW_BRACKET_MS - real)}…`
      if (overlayTitle.textContent !== title) overlayTitle.textContent = title
      const note = news.phase === 'done' ? '' : roundAbout(news.bracket)
      if (overlayNote.textContent !== note) overlayNote.textContent = note
    }
    for (const button of tabs.querySelectorAll('button')) button.classList.toggle('is-active', button.dataset.slot === String(slot))

    const context = board.begin()
    drawScene(context)
    if (slot === undefined || players.length !== 2) return

    // A tumbleweed blowing across while they wait.
    if (show && stage === 'wait') {
      const key = `${slot}:${show.news.round}`
      let weed = tumbleweeds.get(key)
      if (!weed) {
        weed = { from: Math.random() < 0.5 ? -40 : WIDTH + 40, speed: 120 + Math.random() * 80, size: 14 + Math.random() * 8 }
        tumbleweeds.set(key, weed)
      }
      const since = (real - show.at - show.news.readyMs) / 1000
      const x = weed.from + (weed.from < 0 ? 1 : -1) * weed.speed * since
      const y = GROUND + 30 - Math.abs(Math.sin(since * 5)) * 18
      context.strokeStyle = '#8a6a3e'
      context.lineWidth = 2
      for (let loop = 0; loop < 4; loop += 1) {
        context.beginPath()
        context.ellipse(x, y, weed.size, weed.size * 0.8, since * 6 + loop, 0, Math.PI * 2)
        context.stroke()
      }
    }

    // Each cowboy's stance: drawn once they fire (the page's own at once, the other at the result), and hit if the
    // other won the round by shooting first.
    const roundResult = stage === 'result' ? result?.news : undefined
    drawScore(context, players, roundResult?.score ?? show?.news.score ?? [0, 0], turned)
    for (const side of [0, 1] as const) {
      const id = players[side]
      const stance: Stance = { drawn: false }
      if (id === ctx.me.id && myShot && show && myShot.round === show.news.round) {
        stance.drawn = true
        stance.firedAt = myShot.at
        if (myShot.falseStart) stance.label = 'False start!'
      }
      const shot = roundResult?.shots.find((each) => each.playerId === id)
      if (roundResult && shot) {
        if (shot.reactionMs !== null) {
          stance.drawn = true
          stance.firedAt ??= result!.at
          stance.label = `${(shot.reactionMs / 1000).toFixed(3)} s`
        } else if (shot.falseStart) {
          stance.drawn = true
          stance.label = 'False start!'
        } else if (id === ctx.me.id && myShot?.round === roundResult.round && !myShot.falseStart) {
          // The round was decided before the server heard this page's shot, but the page timed it: it is still the
          // time the player fired in, and they can see it (it was slower than the winner's).
          stance.drawn = true
          stance.label = `${(myShot.reactionMs / 1000).toFixed(3)} s`
        } else stance.label = 'Too slow'
        const winnerShot = roundResult.shots.find((each) => each.playerId === roundResult.winner)
        if (roundResult.winner !== null && roundResult.winner !== id && winnerShot?.reactionMs !== null) stance.hitAt = result!.at + 120
      }
      const onLeft = (side === 0) !== turned
      drawCowboy(context, onLeft ? LEFT_X : RIGHT_X, onLeft ? 1 : -1, ctx.colorOf(id), stance, real)
    }

    // The words across the middle.
    if (stage === 'ready') bigText(context, 'Ready…', INK, 48)
    else if (stage === 'wait') bigText(context, '…', INK, 48)
    else if (stage === 'draw') bigText(context, 'DRAW!', '#ff5a3c', 88)
    else if (roundResult) {
      const { winner, duelWinner } = roundResult
      const who = (id: string): string => (id === ctx.me.id ? 'You' : nameOf(id))
      if (duelWinner) bigText(context, `${who(duelWinner)} won the duel!`, '#f5c518', 48, RESULT_WORDS_Y)
      else if (winner) bigText(context, `${who(winner)} ${winner === ctx.me.id ? 'win' : 'wins'} the round`, INK, 40, RESULT_WORDS_Y)
      else bigText(context, 'No winner: again!', INK, 40, RESULT_WORDS_Y)
    }
  })

  return {
    message(message) {
      switch (message.type) {
        case 'bracket': {
          if (news && message.data.version <= news.version) return
          const previous = news
          news = message.data
          if (previous?.phaseFrom !== news.phaseFrom) newsAt = performance.now()
          showNews(previous)
          return
        }
        case 'duel':
          showing.set(message.data.slot, { news: message.data, at: performance.now() })
          // Answer at once: how long that takes to reach the server is how much later than a nearer player's this page's
          // shot will be heard, which the server allows for when it decides the round.
          if (myDuel()?.slot === message.data.slot) ctx.send('seen', { round: message.data.round })
          return
        case 'result': {
          const data = message.data
          const at = performance.now()
          results.set(data.slot, { news: data, at })
          const mine = data.shots.some((shot) => shot.playerId === ctx.me.id)
          if (!mine && data.slot !== shownSlot()) return
          // The winner's shot (the page's own was heard when it fired), then the loser going down.
          const winnerShot = data.shots.find((shot) => shot.playerId === data.winner)
          if (winnerShot && winnerShot.reactionMs !== null) {
            if (data.winner !== ctx.me.id) sfx.gunshot()
            later.push({ at: at + 150, play: () => sfx.thud() })
          }
          if (data.duelWinner && mine) later.push({ at: at + 600, play: () => (data.duelWinner === ctx.me.id ? sfx.matchWon() : sfx.matchLost()) })
          return
        }
      }
    },
    destroy() {
      stopAnimating()
      keys.destroy()
      board.destroy()
    },
  }
})
