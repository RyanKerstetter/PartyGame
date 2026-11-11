import { champion, currentRound, isBye, type Bracket } from '../../../../packages/shared/src/bracket.ts'
import {
  advancePuck,
  bandY,
  clampToSide,
  launchVelocity,
  puckCounts,
  pullDepth,
  shotStray,
  sideOf,
  SLING_BRACKET_MS,
  SLING_GAP_LEFT,
  SLING_GAP_RIGHT,
  SLING_HEIGHT,
  SLING_MIDDLE,
  SLING_PUCK_RADIUS,
  SLING_PUCKS_PER_SIDE,
  SLING_WALL,
  SLING_WIDTH,
  slingshot,
  type Puck,
  type Side,
} from '../../../../packages/shared/src/minigames/slingshot.ts'
import type { SnapshotOut, ToClient } from '../../../../packages/shared/src/index.ts'
import { sfx } from '../sound.ts'
import { renderBracket } from '../ui/bracket.ts'
import { element } from '../ui/dom.ts'
import { animate, countdownBeeps, countdownNumber, createBoard } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'
import { Correction } from './prediction.ts'
import { SnapshotBuffer, type Timed } from './snapshots.ts'

type State = SnapshotOut<typeof slingshot.protocol>
type MatchState = State['matches'][number]
type News = Extract<ToClient<typeof slingshot.protocol>, { type: 'bracket' }>['data']
type Mine = { slot: number; side: Side; opponent: string }

// How close to a puck a press has to be to take hold of it.
const REACH = SLING_PUCK_RADIUS + 14
// A shot is flown on the page until the server says it has it; if it has not in this long, it never will.
const SHOT_MS = 1_500
// A puck's correction is eased in over about this long, or jumped to if it is further than this.
const EASE_MS = 60
const SNAP_DISTANCE = 150

const TABLE = '#c49464'
const CUSHION = '#5b3a1f'
const BAND = '#262626'
const PUCK = '#f4ead5'
const PUCK_EDGE = '#2b1d10'
// Each half of the table is tinted this much with its player's colour.
const TINT = 0.22

// Slingshot on the page. During a round it shows the player's own match (the table turned so their side is at the
// bottom), or the one they choose to watch; between rounds, the bracket. Each half of the table is in its player's
// colour, and so are the pucks that started on it, wherever they go. Its own drag is the page's: a puck taken hold of
// moves with the pointer from where it was, and once it is dragged back past the band, the band stretches round it;
// let go there, it shoots, and flies from that moment. Every other puck is drawn where it is now, moved on from the
// newest snapshot, with any difference a newer one makes eased in.
// Sounds: a bracket, the countdown and GO, taking hold, the band's twang, a puck going through either way, and the
// end of the player's match.
export default defineClientMinigame(slingshot, (ctx) => {
  const banner = element('p', 'mg-banner', 'Get ready…')
  const tabs = element('div', 'ss-tabs')
  tabs.hidden = true
  const area = element('div', 'ss-area')
  const overlayTitle = element('h3', 'ss-overlay-title')
  const overlayNote = element('p', 'ss-overlay-note')
  const bracketView = element('div', 'bracket')
  const overlay = element('div', 'ss-overlay', overlayTitle, overlayNote, bracketView)
  ctx.root.append(element('div', 'ss', banner, tabs, area, overlay))
  const board = createBoard(area, SLING_WIDTH, SLING_HEIGHT)
  board.canvas.classList.add('ss-board')

  const snapshots = new SnapshotBuffer<State>()
  const everyone = new Set(ctx.players.map((player) => player.id))
  let news: News | undefined
  let startAt: number | undefined
  // The match this page watches, when its player is not in one.
  let watching: number | undefined
  let grabs = 0
  // The puck the page's player is dragging, and where on it they took hold (so it does not jump to the pointer).
  let holding: { grab: number; puck: number; x: number; y: number; offsetX: number; offsetY: number } | undefined
  let shot: { grab: number; puck: number; from: Puck; at: number } | undefined
  let base: Timed<State> | undefined
  let baseSlot: number | undefined
  const corrections = new Map<number, Correction>()
  // The pucks as drawn last frame, for what a press lands on.
  let drawn: Puck[] = []
  let lastFrame: number | undefined
  const beep = countdownBeeps()
  let goHeardFor = -1
  let countsHeard: [number, number] | undefined
  const resultsHeard = new Set<string>()

  const runTime = (now: number): number | undefined => (startAt === undefined ? undefined : now - startAt)

  // The page's player's match this round, while one is being played.
  const myMatch = (): Mine | undefined => {
    if (news?.phase !== 'playing') return undefined
    const slots = currentRound(news.bracket)?.slots ?? []
    for (let slot = 0; slot < slots.length; slot += 1) {
      const players = slots[slot].players as readonly string[]
      const side = players.indexOf(ctx.me.id)
      if (side !== -1 && players.length === 2) return { slot, side: side as Side, opponent: players[side === 0 ? 1 : 0] }
    }
    return undefined
  }

  // Which match is shown: the player's own, or the one they chose, or the first still being played.
  const shownSlot = (mine: Mine | undefined): number | undefined => {
    if (mine) return mine.slot
    const slots = news?.phase === 'playing' ? currentRound(news.bracket)?.slots ?? [] : []
    const matches = slots.flatMap((slot, index) => (isBye(slot) ? [] : [{ index, slot }]))
    if (watching !== undefined && matches.some((match) => match.index === watching)) return watching
    return (matches.find((match) => match.slot.winner === null) ?? matches[0])?.index
  }

  const correctionFor = (puck: number): Correction => {
    let correction = corrections.get(puck)
    if (!correction) corrections.set(puck, (correction = new Correction(EASE_MS, SNAP_DISTANCE)))
    return correction
  }

  // A match's pucks as the server had them in a snapshot, moved on to `now`.
  const movedOn = (snapshot: Timed<State>, match: MatchState, now: number): Puck[] =>
    match.pucks.map(([x, y, vx, vy]) => advancePuck({ x, y, vx, vy }, now - snapshot.serverTime))

  const mayPlay = (match: MatchState | undefined, now: number): boolean => {
    const run = runTime(now)
    return news?.phase === 'playing' && run !== undefined && run >= news.playFrom && match?.winner === null
  }

  // ---------------------------------------------------------------- the pointer

  // Where on the table a pointer is, for a page that shows it turned round (its player is at the top) or not.
  const pointerOnTable = (event: PointerEvent, turned: boolean): { x: number; y: number } => {
    const [x, y] = board.toBoard(event.clientX, event.clientY)
    return turned ? { x: SLING_WIDTH - x, y: SLING_HEIGHT - y } : { x, y }
  }

  board.canvas.addEventListener('pointerdown', (event) => {
    const now = ctx.serverNow()
    const mine = myMatch()
    const match = mine && snapshots.newest?.state.matches.find((each) => each.slot === mine.slot)
    if (!mine || !match || holding || !mayPlay(match, now)) return
    const at = pointerOnTable(event, mine.side === 1)
    const theirs = match.held[mine.side === 0 ? 1 : 0]
    let nearest: number | undefined
    let nearestDistance = REACH
    drawn.forEach((puck, index) => {
      const distance = Math.hypot(puck.x - at.x, puck.y - at.y)
      if (sideOf(puck.y) !== mine.side || index === theirs || distance > nearestDistance) return
      nearest = index
      nearestDistance = distance
    })
    if (nearest === undefined) return
    event.preventDefault()
    board.canvas.setPointerCapture(event.pointerId)
    grabs += 1
    if (shot?.puck === nearest) shot = undefined
    corrections.get(nearest)?.reset()
    const puck = clampToSide(mine.side, drawn[nearest].x, drawn[nearest].y)
    holding = { grab: grabs, puck: nearest, ...puck, offsetX: puck.x - at.x, offsetY: puck.y - at.y }
    ctx.send('hold', { grab: holding.grab, puck: holding.puck, x: holding.x, y: holding.y })
    sfx.grab()
  })

  board.canvas.addEventListener('pointermove', (event) => {
    const mine = myMatch()
    if (!holding || !mine) return
    const at = pointerOnTable(event, mine.side === 1)
    Object.assign(holding, clampToSide(mine.side, at.x + holding.offsetX, at.y + holding.offsetY))
  })

  const letGo = (): void => {
    const mine = myMatch()
    if (!holding || !mine) {
      holding = undefined
      return
    }
    const now = ctx.serverNow()
    const { grab, puck, x, y } = holding
    ctx.send('shoot', { grab, puck, x, y, at: Math.max(0, Math.round(runTime(now) ?? 0)) })
    // It strays the way the server will make it (the same seed and grab give the same stray).
    const seed = snapshots.newest?.state.matches.find((each) => each.slot === mine.slot)?.seed
    const velocity = launchVelocity(mine.side, x, y, seed === undefined ? undefined : shotStray(seed, mine.side, grab))
    shot = { grab, puck, from: { x, y, ...velocity }, at: now }
    holding = undefined
    if (velocity.vx !== 0 || velocity.vy !== 0) sfx.twang()
  }
  board.canvas.addEventListener('pointerup', letGo)
  board.canvas.addEventListener('pointercancel', letGo)

  // ---------------------------------------------------------------- the bracket and the tabs

  const nameOf = (playerId: string): string => ctx.nameOf(playerId)

  const showNews = (previous: News | undefined): void => {
    if (!news) return
    const winner = news.phase === 'done' ? champion(news.bracket, everyone) : undefined
    renderBracket(bracketView, news.bracket, { me: ctx.me.id, nameOf, colorOf: ctx.colorOf }, winner)
    if (news.phase === 'bracket' && previous && previous.phase !== 'bracket') sfx.pick()
    if (news.phase !== 'playing' || previous?.phaseFrom !== news.phaseFrom) {
      holding = undefined
      shot = undefined
      corrections.clear()
    }
    // Who to watch: a button for each match, for anyone not playing in one.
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
    if (isBye(mine)) return 'You have a bye this round: you go through without playing.'
    return `You play ${nameOf(mine.players.find((id) => id !== ctx.me.id) ?? '')}.`
  }

  // ---------------------------------------------------------------- drawing

  // A band straight across, between its posts, or stretched round the back of a puck pulled behind it.
  const drawBand = (context: CanvasRenderingContext2D, side: Side, puck: Puck | undefined): void => {
    const y = bandY(side)
    context.strokeStyle = BAND
    context.lineWidth = 3
    context.beginPath()
    context.moveTo(0, y)
    if (puck && pullDepth(side, puck.y) > 0) {
      const back = side === 0 ? 1 : -1
      context.lineTo(puck.x - SLING_PUCK_RADIUS * 0.6, puck.y + back * SLING_PUCK_RADIUS)
      context.lineTo(puck.x + SLING_PUCK_RADIUS * 0.6, puck.y + back * SLING_PUCK_RADIUS)
    }
    context.lineTo(SLING_WIDTH, y)
    context.stroke()
    context.fillStyle = CUSHION
    for (const x of [7, SLING_WIDTH - 7]) {
      context.beginPath()
      context.arc(x, y, 6, 0, Math.PI * 2)
      context.fill()
    }
  }

  // The table, each half tinted with its player's colour, and the middle wall with its gap.
  const drawTable = (context: CanvasRenderingContext2D, colors: readonly (string | undefined)[]): void => {
    context.fillStyle = TABLE
    context.fillRect(0, 0, SLING_WIDTH, SLING_HEIGHT)
    for (const side of [0, 1] as const) {
      const color = colors[side]
      if (!color) continue
      context.fillStyle = color
      context.globalAlpha = TINT
      context.fillRect(0, side === 0 ? SLING_MIDDLE : 0, SLING_WIDTH, SLING_MIDDLE)
      context.globalAlpha = 1
    }
    context.strokeStyle = CUSHION
    context.lineWidth = 8
    context.strokeRect(4, 4, SLING_WIDTH - 8, SLING_HEIGHT - 8)
    context.fillStyle = CUSHION
    context.fillRect(0, SLING_MIDDLE - SLING_WALL / 2, SLING_GAP_LEFT, SLING_WALL)
    context.fillRect(SLING_GAP_RIGHT, SLING_MIDDLE - SLING_WALL / 2, SLING_WIDTH - SLING_GAP_RIGHT, SLING_WALL)
  }

  const drawPuck = (context: CanvasRenderingContext2D, puck: Puck, color: string, held: boolean): void => {
    context.fillStyle = color
    context.strokeStyle = held ? '#ffffff' : PUCK_EDGE
    context.lineWidth = held ? 4 : 2
    context.beginPath()
    context.arc(puck.x, puck.y, SLING_PUCK_RADIUS, 0, Math.PI * 2)
    context.fill()
    context.stroke()
    context.strokeStyle = 'rgb(255 255 255 / 35%)'
    context.lineWidth = 2
    context.beginPath()
    context.arc(puck.x, puck.y, SLING_PUCK_RADIUS * 0.55, 0, Math.PI * 2)
    context.stroke()
  }

  // The countdown, GO, and who won, across the middle of the table.
  const bigText = (run: number | undefined, match: MatchState): string => {
    if (!news || run === undefined) return ''
    if (match.winner) return `${match.winner === ctx.me.id ? 'You' : nameOf(match.winner)} won!`
    if (run < news.playFrom) return String(countdownNumber(news.playFrom - run))
    return run - news.playFrom < 600 ? 'GO!' : ''
  }

  const bannerText = (now: number, mine: Mine | undefined, match: MatchState | undefined): string => {
    if (!news) return 'Get ready…'
    if (news.phase === 'done') return 'The tournament is over'
    if (news.phase === 'bracket') return `Round ${news.bracket.rounds.length}`
    const run = runTime(now) ?? 0
    if (!mine) {
      const players = match ? currentRound(news.bracket)?.slots[match.slot]?.players ?? [] : []
      return players.length === 2 ? `Watching ${players.map(nameOf).join(' vs ')}` : 'Watching'
    }
    if (run < news.playFrom) return `You play ${nameOf(mine.opponent)}`
    if (match?.winner) return match.winner === ctx.me.id ? 'You won the match!' : `${nameOf(mine.opponent)} won the match`
    if (match?.overtime) return 'Overtime: the next puck through wins'
    return 'Get every puck to the other side!'
  }

  // ---------------------------------------------------------------- every frame

  const stopAnimating = animate((frameTime) => {
    const frameMs = lastFrame === undefined ? 0 : Math.min(250, frameTime - lastFrame)
    lastFrame = frameTime
    const now = ctx.serverNow()
    const run = runTime(now)
    const mine = myMatch()
    const slot = shownSlot(mine)
    const newest = snapshots.newest
    const match = newest && slot !== undefined ? newest.state.matches.find((each) => each.slot === slot) : undefined
    const mySide = mine && mine.slot === slot ? mine.side : undefined
    const turned = mySide === 1
    const players = news && slot !== undefined ? currentRound(news.bracket)?.slots[slot]?.players ?? [] : []
    const colors = [0, 1].map((side) => (players[side] ? ctx.colorOf(players[side]!) : undefined))

    // Every puck where the server has it now, with what a newer snapshot changed eased in (but not the page's own,
    // held or just shot: those are where the page says).
    let pucks: Puck[] = []
    if (newest && match) {
      pucks = movedOn(newest, match, now)
      const before = base && baseSlot === slot ? base.state.matches.find((each) => each.slot === slot) : undefined
      if (base && before && base !== newest) {
        const was = movedOn(base, before, now)
        pucks.forEach((puck, index) => {
          if (index !== holding?.puck && index !== shot?.puck && was[index]) correctionFor(index).add(was[index], puck)
        })
      } else if (baseSlot !== slot) corrections.clear()
      base = newest
      baseSlot = slot
    }
    for (const correction of corrections.values()) correction.fade(frameMs)

    // The server has finished with a grab: a shot it has (the page's flight hands over to the server's), or one it
    // turned down.
    if (match && mySide !== undefined) {
      const ended = match.ended[mySide]
      if (holding && (ended >= holding.grab || !mayPlay(match, now))) {
        if (pucks[holding.puck]) correctionFor(holding.puck).add(holding, pucks[holding.puck])
        holding = undefined
      }
      if (shot && ended >= shot.grab) {
        if (pucks[shot.puck]) correctionFor(shot.puck).add(advancePuck(shot.from, now - shot.at), pucks[shot.puck])
        shot = undefined
      }
    }
    if (shot && now - shot.at > SHOT_MS) shot = undefined
    if (holding && mine) ctx.send('hold', { grab: holding.grab, puck: holding.puck, x: holding.x, y: holding.y })

    drawn = pucks.map((puck, index) => {
      if (holding?.puck === index) return { x: holding.x, y: holding.y, vx: 0, vy: 0 }
      if (shot?.puck === index) return advancePuck(shot.from, now - shot.at)
      const correction = corrections.get(index)
      return correction ? { ...puck, ...correction.apply(puck) } : puck
    })

    // Sounds: the countdown and GO, pucks going through, and how the page's player's match went.
    if (mine && news && run !== undefined) {
      if (run < news.playFrom) beep(news.playFrom - run)
      else if (goHeardFor !== news.playFrom) {
        goHeardFor = news.playFrom
        if (run - news.playFrom < 500) sfx.go()
      }
    }
    const counts = match ? puckCounts(match.pucks.map(([x, y]) => ({ x, y, vx: 0, vy: 0 }))) : undefined
    if (counts && mySide !== undefined && countsHeard) {
      if (counts[mySide] < countsHeard[mySide]) sfx.through()
      else if (counts[mySide] > countsHeard[mySide]) sfx.incoming()
    }
    countsHeard = counts && mySide !== undefined ? counts : undefined
    if (match?.winner && mySide !== undefined && news) {
      const key = `${news.phaseFrom}:${match.slot}`
      if (!resultsHeard.has(key)) {
        resultsHeard.add(key)
        if (match.winner === ctx.me.id) sfx.matchWon()
        else sfx.matchLost()
      }
    }

    // The banner, the bracket between rounds, and which match is being watched.
    const text = bannerText(now, mine, match)
    if (banner.textContent !== text) banner.textContent = text
    overlay.hidden = news === undefined || news.phase === 'playing'
    if (news && !overlay.hidden) {
      const winner = news.phase === 'done' ? champion(news.bracket, everyone) : undefined
      const title = news.phase === 'done'
        ? (winner ? `${nameOf(winner)} wins the tournament!` : 'The tournament is over')
        : `Round ${news.bracket.rounds.length} starts in ${countdownNumber(news.phaseFrom + SLING_BRACKET_MS - (run ?? 0))}…`
      if (overlayTitle.textContent !== title) overlayTitle.textContent = title
      const note = news.phase === 'done' ? '' : roundAbout(news.bracket)
      if (overlayNote.textContent !== note) overlayNote.textContent = note
    }
    for (const button of tabs.querySelectorAll('button')) button.classList.toggle('is-active', button.dataset.slot === String(slot))

    // The table, the bands and the pucks (turned round for the player at the top, so theirs is at the bottom), then
    // words.
    const context = board.begin()
    context.save()
    if (turned) {
      context.translate(SLING_WIDTH, SLING_HEIGHT)
      context.scale(-1, -1)
    }
    drawTable(context, colors)
    for (const side of [0, 1] as const) {
      const heldIndex = side === mySide ? holding?.puck : match?.held[side]
      drawBand(context, side, heldIndex !== undefined && heldIndex >= 0 ? drawn[heldIndex] : undefined)
    }
    // A puck keeps the colour of the side it started on, wherever it goes.
    drawn.forEach((puck, index) => {
      const startedOn = index < SLING_PUCKS_PER_SIDE ? 0 : 1
      drawPuck(context, puck, colors[startedOn] ?? PUCK, index === holding?.puck || (match?.held.includes(index) ?? false))
    })
    context.restore()

    if (match && news && slot !== undefined) {
      context.textAlign = 'center'
      const big = bigText(run, match)
      if (big) {
        context.font = '800 64px system-ui, sans-serif'
        context.fillStyle = '#ffffff'
        context.strokeStyle = 'rgb(0 0 0 / 50%)'
        context.lineWidth = 6
        context.strokeText(big, SLING_WIDTH / 2, SLING_HEIGHT / 2 + 22)
        context.fillText(big, SLING_WIDTH / 2, SLING_HEIGHT / 2 + 22)
      }
    }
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
      snapshots.add(state, serverTime, ctx.serverNow())
    },
    destroy() {
      stopAnimating()
      board.destroy()
    },
  }
})
