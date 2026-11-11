import { champion, currentRound, isBye, type Bracket } from '../../../../packages/shared/src/bracket.ts'
import {
  clickCap,
  ropeOf,
  TUG_BRACKET_MS,
  TUG_HEIGHT,
  TUG_MATCH_MS,
  TUG_WIDTH,
  TUG_WIN,
  tugOfWar,
} from '../../../../packages/shared/src/minigames/tug-of-war.ts'
import type { SnapshotOut, ToClient } from '../../../../packages/shared/src/index.ts'
import { sfx } from '../sound.ts'
import { renderBracket } from '../ui/bracket.ts'
import { element } from '../ui/dom.ts'
import { animate, countdownBeeps, countdownNumber, createBoard, createHeldKeys } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'
import { lerp, SnapshotBuffer } from './snapshots.ts'

type State = SnapshotOut<typeof tugOfWar.protocol>
type MatchState = State['matches'][number]
type News = Extract<ToClient<typeof tugOfWar.protocol>, { type: 'bracket' }>['data']
type Mine = { slot: number; side: 0 | 1; opponent: string }

// Others are drawn this far behind the server's clock, between snapshots.
const INTERPOLATION_MS = 80
const GROUND = 300
const ROPE_Y = 236
// Board units the ribbon moves for each unit of the rope, and where it is at the middle.
const SCALE = 2.6
const MIDDLE = TUG_WIDTH / 2
// Where each puller stands with the ribbon in the middle, how far from it, and how much of the ribbon's way they move
// with it: enough for the loser to end up in the mud, not so much that the winner goes off the board.
const PULLER_OFFSET = 220
const PULLER_FOLLOW = 0.7
// How long a puller leans back further after a tug.
const TUG_MS = 140
const TICK_SECONDS = 5

const SKY = '#6fb1e4'
const HILLS = '#5c9b4e'
const GRASS = '#4c8a3f'
const MUD = '#6b4a2b'
const ROPE = '#c9a36b'
const RIBBON = '#e5484d'
const SKIN = '#e0b48a'

// Tug of War on the page. During a round it shows the player's own match (turned so they pull to the left), or one
// they choose to watch; between rounds, the bracket. The page's own clicks move the rope at once (counted no faster
// than the server will count them), and the other player's come from the snapshots.
// Sounds: a bracket chime, the countdown and GO, a tug for each of the player's clicks, ticks in the last seconds, a
// splash as the loser is pulled into the mud, and the end of the player's match (a fanfare, or an "aww").
export default defineClientMinigame(tugOfWar, (ctx) => {
  const banner = element('p', 'mg-banner', 'Get ready…')
  const tabs = element('div', 'mg-tabs')
  tabs.hidden = true
  const area = element('div', 'mg-area')
  const hint = element('p', 'mg-hint', 'Click (or press Space) as fast as you can to pull the ribbon past your line.')
  const overlayTitle = element('h3', 'mg-overlay-title')
  const overlayNote = element('p', 'mg-overlay-note')
  const bracketView = element('div', 'bracket')
  const overlay = element('div', 'mg-overlay', overlayTitle, overlayNote, bracketView)
  ctx.root.append(element('div', 'mg-game', banner, tabs, area, hint, overlay))
  const board = createBoard(area, TUG_WIDTH, TUG_HEIGHT)
  board.canvas.classList.add('is-pointer')

  const snapshots = new SnapshotBuffer<State>()
  const everyone = new Set(ctx.players.map((player) => player.id))
  let news: News | undefined
  let startAt: number | undefined
  let watching: number | undefined
  // The page's own clicks this match, and when each puller last tugged (by side of the match shown).
  let clicks = 0
  const tuggedAt: [number, number] = [-Infinity, -Infinity]
  let heardPulls: [number, number] | undefined
  const beep = countdownBeeps()
  let goHeardFor = -1
  let lastTick = 0
  const resultsHeard = new Set<string>()

  const runTime = (now: number): number | undefined => (startAt === undefined ? undefined : now - startAt)
  const nameOf = (playerId: string): string => ctx.nameOf(playerId)

  const myMatch = (): Mine | undefined => {
    if (news?.phase !== 'playing') return undefined
    const slots = currentRound(news.bracket)?.slots ?? []
    for (let slot = 0; slot < slots.length; slot += 1) {
      const players = slots[slot].players as readonly string[]
      const side = players.indexOf(ctx.me.id)
      if (side !== -1 && players.length === 2) return { slot, side: side as 0 | 1, opponent: players[side === 0 ? 1 : 0] }
    }
    return undefined
  }

  const shownSlot = (mine: Mine | undefined): number | undefined => {
    if (mine) return mine.slot
    const slots = news?.phase === 'playing' ? currentRound(news.bracket)?.slots ?? [] : []
    const matches = slots.flatMap((slot, index) => (isBye(slot) ? [] : [{ index, slot }]))
    if (watching !== undefined && matches.some((match) => match.index === watching)) return watching
    return (matches.find((match) => match.slot.winner === null) ?? matches[0])?.index
  }

  const matchIn = (state: State | undefined, slot: number | undefined): MatchState | undefined =>
    slot === undefined ? undefined : state?.matches.find((match) => match.slot === slot)

  // ---------------------------------------------------------------- pulling

  const pull = (): void => {
    const mine = myMatch()
    const now = ctx.serverNow()
    const run = runTime(now)
    const match = matchIn(snapshots.newest?.state, mine?.slot)
    if (!mine || !news || run === undefined || run < news.playFrom || !match || match.winner !== null) return
    // No faster than the server will count.
    if (clicks >= clickCap(run - news.playFrom)) return
    clicks += 1
    tuggedAt[mine.side] = performance.now()
    sfx.tug()
  }

  board.canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    pull()
  })
  const keys = createHeldKeys(['Space', 'Enter'], () => pull())

  // ---------------------------------------------------------------- the bracket and the tabs

  const showNews = (previous: News | undefined): void => {
    if (!news) return
    const winner = news.phase === 'done' ? champion(news.bracket, everyone) : undefined
    renderBracket(bracketView, news.bracket, { me: ctx.me.id, nameOf, colorOf: ctx.colorOf }, winner)
    if (news.phase === 'bracket' && previous && previous.phase !== 'bracket') sfx.pick()
    if (news.phase !== 'playing' || previous?.phaseFrom !== news.phaseFrom) {
      clicks = 0
      heardPulls = undefined
      lastTick = 0
    }
    const slots = news.phase === 'playing' ? currentRound(news.bracket)?.slots ?? [] : []
    const buttons = myMatch() ? [] : slots.flatMap((slot, index) => {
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
    if (!mine) return 'You are out. You can watch any match.'
    if (isBye(mine)) return 'You have a bye this round: you go through without pulling.'
    return `You pull against ${nameOf(mine.players.find((id) => id !== ctx.me.id) ?? '')}.`
  }

  // ---------------------------------------------------------------- drawing

  const drawField = (context: CanvasRenderingContext2D): void => {
    context.fillStyle = SKY
    context.fillRect(0, 0, TUG_WIDTH, GROUND)
    context.fillStyle = HILLS
    context.beginPath()
    context.moveTo(0, GROUND - 40)
    context.quadraticCurveTo(220, GROUND - 120, 450, GROUND - 50)
    context.quadraticCurveTo(700, GROUND - 130, TUG_WIDTH, GROUND - 60)
    context.lineTo(TUG_WIDTH, GROUND)
    context.lineTo(0, GROUND)
    context.fill()
    context.fillStyle = GRASS
    context.fillRect(0, GROUND, TUG_WIDTH, TUG_HEIGHT - GROUND)
    // The mud pit in the middle, and a chalk line each side to pull the ribbon past.
    context.fillStyle = MUD
    context.beginPath()
    context.ellipse(MIDDLE, GROUND + 22, 120, 22, 0, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = '#ffffff'
    for (const x of [MIDDLE - TUG_WIN * SCALE, MIDDLE + TUG_WIN * SCALE]) context.fillRect(x - 3, GROUND - 4, 6, TUG_HEIGHT - GROUND + 4)
  }

  // A puller at `x` holding the rope towards `facing` (1: the rope is to their right), leaning back, more just after
  // a tug, and over into the mud (`fallen`, 0 to 1) if they lost.
  const drawPuller = (context: CanvasRenderingContext2D, x: number, facing: number, color: string, tugged: number, fallen: number, isMe: boolean): void => {
    const lean = 0.35 + (tugged > 0 ? 0.15 * (1 - tugged) : 0) - fallen * 1.2
    context.save()
    context.translate(x, GROUND)
    context.scale(facing, 1)
    context.rotate(-lean)
    context.fillStyle = '#2f3b55'
    context.fillRect(-12, -50, 10, 50)
    context.fillRect(2, -50, 10, 50)
    context.fillStyle = color
    context.fillRect(-15, -104, 30, 56)
    if (isMe) {
      context.strokeStyle = '#ffffff'
      context.lineWidth = 3
      context.strokeRect(-15, -104, 30, 56)
    }
    context.fillStyle = SKIN
    context.beginPath()
    context.arc(0, -118, 13, 0, Math.PI * 2)
    context.fill()
    context.restore()
  }

  const drawRope = (context: CanvasRenderingContext2D, leftX: number, rightX: number, ribbonX: number): void => {
    context.strokeStyle = ROPE
    context.lineWidth = 7
    context.beginPath()
    context.moveTo(leftX, ROPE_Y)
    context.quadraticCurveTo((leftX + rightX) / 2, ROPE_Y + 10, rightX, ROPE_Y)
    context.stroke()
    context.fillStyle = RIBBON
    context.beginPath()
    context.moveTo(ribbonX - 9, ROPE_Y + 2)
    context.lineTo(ribbonX + 9, ROPE_Y + 2)
    context.lineTo(ribbonX, ROPE_Y + 34)
    context.fill()
  }

  const bigText = (context: CanvasRenderingContext2D, text: string): void => {
    context.textAlign = 'center'
    context.font = '800 60px system-ui, sans-serif'
    context.lineWidth = 6
    context.strokeStyle = 'rgb(0 0 0 / 45%)'
    context.strokeText(text, MIDDLE, 130)
    context.fillStyle = '#ffffff'
    context.fillText(text, MIDDLE, 130)
  }

  // ---------------------------------------------------------------- every frame

  const stopAnimating = animate(() => {
    const now = ctx.serverNow()
    const real = performance.now()
    const run = runTime(now)
    const mine = myMatch()
    const slot = shownSlot(mine)
    const players = news && slot !== undefined ? ((currentRound(news.bracket)?.slots[slot]?.players ?? []) as readonly string[]) : []
    const mySide = mine && mine.slot === slot ? mine.side : undefined
    const turned = mySide === 1
    const newest = matchIn(snapshots.newest?.state, slot)

    // The page's player's clicks, sent all the time.
    if (mine && news) ctx.send('pull', { round: news.bracket.rounds.length, count: clicks })

    // The rope: between the snapshots a moment ago; the page's own clicks at once.
    let pulls: [number, number] = [0, 0]
    const around = snapshots.around(now - INTERPOLATION_MS)
    const after = matchIn(around?.after.state, slot)
    if (around && after) {
      const before = matchIn(around.before.state, slot) ?? after
      pulls = [lerp(before.pulls[0], after.pulls[0], around.t), lerp(before.pulls[1], after.pulls[1], around.t)]
    }
    if (mySide !== undefined && newest) pulls[mySide] = Math.max(newest.pulls[mySide], clicks)
    const rope = ropeOf(pulls)

    // Tugs by the others, from their counts going up.
    if (newest) {
      if (heardPulls) for (const side of [0, 1] as const) if (side !== mySide && newest.pulls[side] > heardPulls[side]) tuggedAt[side] = real
      heardPulls = [...newest.pulls]
    }

    // Sounds: the countdown and GO, ticks at the end, and how the match went.
    if (mine && news && run !== undefined) {
      if (run < news.playFrom) beep(news.playFrom - run)
      else if (goHeardFor !== news.playFrom) {
        goHeardFor = news.playFrom
        if (run - news.playFrom < 500) sfx.go()
      }
      const left = Math.ceil((news.playFrom + TUG_MATCH_MS - run) / 1000)
      if (newest?.winner === null && left > 0 && left <= TICK_SECONDS && left !== lastTick && run >= news.playFrom) {
        lastTick = left
        sfx.tick()
      }
    }
    if (newest?.winner && news) {
      const key = `${news.phaseFrom}:${newest.slot}`
      if (!resultsHeard.has(key)) {
        resultsHeard.add(key)
        sfx.splash()
        if (mySide !== undefined) {
          if (newest.winner === ctx.me.id) sfx.matchWon()
          else sfx.matchLost()
        }
      }
    }

    // The banner, the bracket between rounds, and which match is being watched.
    const bannerText = !news ? 'Get ready…'
      : news.phase === 'done' ? 'The tournament is over'
      : news.phase === 'bracket' ? `Round ${news.bracket.rounds.length}`
      : !mine ? (players.length === 2 ? `Watching ${players.map(nameOf).join(' vs ')}` : 'Watching')
      : run === undefined || run < news.playFrom ? `You pull against ${nameOf(mine.opponent)}`
      : newest?.winner ? (newest.winner === ctx.me.id ? 'You won the match!' : `${nameOf(mine.opponent)} won the match`)
      : `Pull! ${Math.max(0, Math.ceil((news.playFrom + TUG_MATCH_MS - run) / 1000))} s`
    if (banner.textContent !== bannerText) banner.textContent = bannerText
    overlay.hidden = news === undefined || news.phase === 'playing'
    if (news && !overlay.hidden) {
      const winner = news.phase === 'done' ? champion(news.bracket, everyone) : undefined
      const title = news.phase === 'done'
        ? (winner ? `${nameOf(winner)} wins the tournament!` : 'The tournament is over')
        : `Round ${news.bracket.rounds.length} starts in ${countdownNumber(news.phaseFrom + TUG_BRACKET_MS - (run ?? 0))}…`
      if (overlayTitle.textContent !== title) overlayTitle.textContent = title
      const note = news.phase === 'done' ? '' : roundAbout(news.bracket)
      if (overlayNote.textContent !== note) overlayNote.textContent = note
    }
    for (const button of tabs.querySelectorAll('button')) button.classList.toggle('is-active', button.dataset.slot === String(slot))

    const context = board.begin()
    drawField(context)
    if (slot === undefined || players.length !== 2) return
    // Turned so the page's own player pulls to the left.
    const shown = turned ? -rope : rope
    const ribbonX = MIDDLE + shown * SCALE
    const leftX = MIDDLE - PULLER_OFFSET + shown * SCALE * PULLER_FOLLOW
    const rightX = MIDDLE + PULLER_OFFSET + shown * SCALE * PULLER_FOLLOW
    const leftSide = turned ? 1 : 0
    const winner = newest?.winner ?? null
    drawRope(context, leftX + 20, rightX - 20, ribbonX)
    for (const [side, x, facing] of [[leftSide, leftX, 1], [1 - leftSide, rightX, -1]] as const) {
      const id = players[side]
      const tugged = Math.max(0, 1 - (real - tuggedAt[side]) / TUG_MS)
      const fallen = winner !== null && winner !== id ? 1 : 0
      drawPuller(context, x, facing, ctx.colorOf(id), tugged, fallen, id === ctx.me.id)
      context.fillStyle = '#ffffff'
      context.font = '700 16px system-ui, sans-serif'
      context.textAlign = 'center'
      context.fillText(nameOf(id), x, GROUND + 40)
    }
    if (news && run !== undefined && run < news.playFrom) bigText(context, String(countdownNumber(news.playFrom - run)))
    else if (news && run !== undefined && run - news.playFrom < 600) bigText(context, 'PULL!')
    else if (winner) bigText(context, `${winner === ctx.me.id ? 'You' : nameOf(winner)} won!`)
  })

  return {
    message(message) {
      if (message.type !== 'bracket') return
      if (news && message.data.version <= news.version) return
      const previous = news
      news = message.data
      showNews(previous)
    },
    snapshot(state, serverTime) {
      startAt ??= serverTime - state.elapsedMs
      snapshots.add(state, serverTime, ctx.serverNow() - INTERPOLATION_MS)
    },
    destroy() {
      stopAnimating()
      keys.destroy()
      board.destroy()
    },
  }
})
