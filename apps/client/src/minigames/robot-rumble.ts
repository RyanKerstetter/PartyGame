import { champion, currentRound, isBye, type Bracket } from '../../../../packages/shared/src/bracket.ts'
import {
  attackStart,
  ATTACKS,
  GUARD_DROP_MS,
  ROBOT_BLOCKED_STUN_MS,
  ROBOT_UPPERCUT_STUN_MS,
  ROBOT_X,
  RUMBLE_BRACKET_MS,
  RUMBLE_HEIGHT,
  RUMBLE_HITS_TO_WIN,
  RUMBLE_MATCH_MS,
  RUMBLE_WIDTH,
  robotRumble,
  type AttackKind,
  type Side,
} from '../../../../packages/shared/src/minigames/robot-rumble.ts'
import type { SnapshotOut, ToClient } from '../../../../packages/shared/src/index.ts'
import { sfx } from '../sound.ts'
import { renderBracket } from '../ui/bracket.ts'
import { element } from '../ui/dom.ts'
import { animate, countdownBeeps, countdownNumber, createBoard, createHeldKeys, mixColor } from './kit.ts'
import { defineClientMinigame } from './minigame-client.ts'
import { SnapshotBuffer, type Timed } from './snapshots.ts'

type State = SnapshotOut<typeof robotRumble.protocol>
type MatchState = State['matches'][number]
type News = Extract<ToClient<typeof robotRumble.protocol>, { type: 'bracket' }>['data']
type Mine = { slot: number; side: Side; opponent: string }
// A robot as it is drawn.
type Pose = { blocking: boolean; attack: AttackKind | null; attackMs: number; stunMs: number }

// Others are drawn this far behind the server's clock: a fighting game wants it short.
const INTERPOLATION_MS = 50
const FLOOR = 390
const SPARK_MS = 260

const BLOCK_KEYS = ['KeyS', 'ArrowDown']
const JAB_KEYS = ['KeyJ', 'Space']
const UPPERCUT_KEYS = ['KeyK']

const RING = '#1c2a40'
const RING_FLOOR = '#3a4d68'
const ROPES = '#e5484d'
const METAL = '#c9d4e2'
const JOINT = '#2a3346'

// Robot Rumble on the page. During a round it shows the player's own match (turned so their robot is on the left), or
// one they choose to watch; between rounds, the bracket. The page's own robot guards the moment the key says (unless
// the server has it stunned or mid-attack), and its own punches start at once; whether they land is the server's say.
// Dropping the guard takes a moment here as on the server (GUARD_DROP_MS), so a punch thrown from a block starts late.
// Sounds: a bracket chime, the countdown and GO, a swish for a jab and a swoosh for an uppercut, a clang for every
// hit, a clank and a dazed whistle when a jab is blocked, and the end of the player's match (a fanfare, or their robot
// powering down).
export default defineClientMinigame(robotRumble, (ctx) => {
  const banner = element('p', 'mg-banner', 'Get ready…')
  const tabs = element('div', 'mg-tabs')
  tabs.hidden = true
  const area = element('div', 'mg-area')
  const hint = element('p', 'mg-hint',
    'J or Space jab · K uppercut · hold S to block. Block beats jab (the jabber is stunned), jab beats uppercut (it '
    + 'stops it winding up), uppercut beats block. Dropping your guard to punch takes a moment.')
  const overlayTitle = element('h3', 'mg-overlay-title')
  const overlayNote = element('p', 'mg-overlay-note')
  const bracketView = element('div', 'bracket')
  const overlay = element('div', 'mg-overlay', overlayTitle, overlayNote, bracketView)
  ctx.root.append(element('div', 'mg-game', banner, tabs, area, hint, overlay))
  const board = createBoard(area, RUMBLE_WIDTH, RUMBLE_HEIGHT)

  const snapshots = new SnapshotBuffer<State>()
  const everyone = new Set(ctx.players.map((player) => player.id))
  let news: News | undefined
  let startAt: number | undefined
  let watching: number | undefined
  let blockHeld = false
  // Until when the page's own robot's guard is still dropping, after its player let go of block.
  let guardUntil = 0
  let seq = 0
  let attacks = 0
  // The page's own attack, shown from the press.
  let swinging: { kind: AttackKind; at: number } | undefined
  const beep = countdownBeeps()
  let goHeardFor = -1
  // What the last snapshot of each match had, to hear what has changed.
  const heard = new Map<number, { hits: [number, number]; blocks: [number, number]; attacks: [string | null, string | null] }>()
  const resultsHeard = new Set<string>()
  const sparks: Array<{ x: number; y: number; at: number; blocked: boolean }> = []

  const runTime = (now: number): number | undefined => (startAt === undefined ? undefined : now - startAt)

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

  const shownSlot = (mine: Mine | undefined): number | undefined => {
    if (mine) return mine.slot
    const slots = news?.phase === 'playing' ? currentRound(news.bracket)?.slots ?? [] : []
    const matches = slots.flatMap((slot, index) => (isBye(slot) ? [] : [{ index, slot }]))
    if (watching !== undefined && matches.some((match) => match.index === watching)) return watching
    return (matches.find((match) => match.slot.winner === null) ?? matches[0])?.index
  }

  const matchIn = (snapshot: Timed<State> | undefined, slot: number | undefined): MatchState | undefined =>
    slot === undefined ? undefined : snapshot?.state.matches.find((match) => match.slot === slot)

  const fighting = (match: MatchState | undefined, now: number): boolean => {
    const run = runTime(now)
    return news?.phase === 'playing' && run !== undefined && run >= news.playFrom && match?.winner === null
  }

  const mySwing = (now: number): { kind: AttackKind; at: number } | undefined =>
    swinging && now - swinging.at < ATTACKS[swinging.kind].total ? swinging : undefined

  // ---------------------------------------------------------------- the keys

  const keys = createHeldKeys([...BLOCK_KEYS, ...JAB_KEYS, ...UPPERCUT_KEYS], (code) => {
    const kind: AttackKind | undefined = JAB_KEYS.includes(code) ? 'jab' : UPPERCUT_KEYS.includes(code) ? 'uppercut' : undefined
    const mine = myMatch()
    const now = ctx.serverNow()
    const match = matchIn(snapshots.newest, mine?.slot)
    if (!kind || !mine || !match || !fighting(match, now)) return
    if (match.robots[mine.side].stunMs > 0 || mySwing(now)) return
    attacks += 1
    ctx.send('attack', { n: attacks, kind })
    // Out of a block, it winds up once the guard has dropped.
    const blocking = keys.down(...BLOCK_KEYS)
    swinging = { kind, at: attackStart({ blocking, guardUntil }, now) }
    guardUntil = Math.max(guardUntil, swinging.at)
    if (kind === 'jab') sfx.jab()
    else sfx.uppercut()
  })

  // ---------------------------------------------------------------- the bracket and the tabs

  const nameOf = (playerId: string): string => ctx.nameOf(playerId)

  const showNews = (previous: News | undefined): void => {
    if (!news) return
    const winner = news.phase === 'done' ? champion(news.bracket, everyone) : undefined
    renderBracket(bracketView, news.bracket, { me: ctx.me.id, nameOf, colorOf: ctx.colorOf }, winner)
    if (news.phase === 'bracket' && previous && previous.phase !== 'bracket') sfx.pick()
    if (news.phase !== 'playing' || previous?.phaseFrom !== news.phaseFrom) {
      swinging = undefined
      heard.clear()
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
    if (isBye(mine)) return 'You have a bye this round: you go through without fighting.'
    return `You fight ${nameOf(mine.players.find((id) => id !== ctx.me.id) ?? '')}.`
  }

  // ---------------------------------------------------------------- drawing

  // A robot standing at `x`, facing `facing` (1 right, -1 left), its arms where its attack or guard puts them.
  const drawRobot = (context: CanvasRenderingContext2D, x: number, facing: number, color: string, pose: Pose, isMe: boolean): void => {
    context.save()
    context.translate(x, FLOOR)
    context.scale(facing, 1)
    if (pose.stunMs > 0) context.rotate(-0.12)
    // Legs and body.
    context.fillStyle = JOINT
    context.fillRect(-24, -62, 16, 62)
    context.fillRect(8, -62, 16, 62)
    context.fillStyle = color
    context.fillRect(-34, -152, 68, 94)
    if (isMe) {
      context.strokeStyle = '#ffffff'
      context.lineWidth = 3
      context.strokeRect(-34, -152, 68, 94)
    }
    context.fillStyle = mixColor(color, '#000000', 0.35)
    context.fillRect(-20, -130, 40, 14)
    // Head, visor and antenna.
    context.fillStyle = METAL
    context.fillRect(-22, -196, 44, 40)
    context.fillStyle = '#0b1220'
    context.fillRect(0, -184, 20, 10)
    context.fillStyle = pose.stunMs > 0 ? '#ff9d9d' : mixColor(color, '#ffffff', 0.4)
    context.fillRect(8, -182, 8, 6)
    context.strokeStyle = METAL
    context.lineWidth = 3
    context.beginPath()
    context.moveTo(-8, -196)
    context.lineTo(-12, -214)
    context.stroke()
    // The arms: where each fist is.
    let front: [number, number] = [44, -120]
    let back: [number, number] = [26, -108]
    if (pose.blocking) {
      front = [36, -178]
      back = [34, -146]
    } else if (pose.attack) {
      const spec = ATTACKS[pose.attack]
      const into = pose.attackMs
      if (pose.attack === 'jab') {
        const out = into < spec.windUp ? (-into / spec.windUp) * 0.2 : Math.max(0, 1 - (into - spec.windUp) / (spec.total - spec.windUp))
        front = [44 + out * 90, -126]
      } else if (into < spec.windUp) {
        const down = into / spec.windUp
        front = [40 - down * 14, -120 + down * 46]
      } else {
        const up = Math.min(1, (into - spec.windUp) / 120)
        const settle = Math.max(0, (into - spec.windUp - 160) / (spec.total - spec.windUp - 160))
        front = [26 + up * 56 - settle * 40, -74 - up * 120 + settle * 70]
      }
    }
    context.strokeStyle = JOINT
    context.lineWidth = 12
    context.lineCap = 'round'
    for (const [fist, shoulder] of [[back, [-10, -136]], [front, [12, -136]]] as const) {
      context.beginPath()
      context.moveTo(shoulder[0], shoulder[1])
      context.lineTo(fist[0], fist[1])
      context.stroke()
      context.fillStyle = mixColor(color, '#000000', 0.25)
      context.beginPath()
      context.arc(fist[0], fist[1], 13, 0, Math.PI * 2)
      context.fill()
    }
    context.restore()
    if (pose.stunMs > 0) {
      context.textAlign = 'center'
      context.fillStyle = '#f5c518'
      context.font = '700 16px system-ui, sans-serif'
      context.fillText('✦ ✦', x, FLOOR - 222)
      // A long stun (a jab blocked) says so, with how long is left.
      if (pose.stunMs > ROBOT_UPPERCUT_STUN_MS) {
        context.fillText('DAZED', x, FLOOR - 242)
        context.fillStyle = '#24344c'
        context.fillRect(x - 30, FLOOR + 14, 60, 6)
        context.fillStyle = '#f5c518'
        context.fillRect(x - 30, FLOOR + 14, 60 * Math.min(1, pose.stunMs / ROBOT_BLOCKED_STUN_MS), 6)
      }
    }
  }

  const drawRing = (context: CanvasRenderingContext2D): void => {
    context.fillStyle = RING
    context.fillRect(0, 0, RUMBLE_WIDTH, RUMBLE_HEIGHT)
    context.fillStyle = RING_FLOOR
    context.fillRect(0, FLOOR, RUMBLE_WIDTH, RUMBLE_HEIGHT - FLOOR)
    context.strokeStyle = ROPES
    context.lineWidth = 4
    for (const y of [FLOOR - 70, FLOOR - 130, FLOOR - 190]) {
      context.beginPath()
      context.moveTo(20, y)
      context.lineTo(RUMBLE_WIDTH - 20, y)
      context.stroke()
    }
    context.fillStyle = '#8ea4bd'
    context.fillRect(12, FLOOR - 200, 14, 200)
    context.fillRect(RUMBLE_WIDTH - 26, FLOOR - 200, 14, 200)
  }

  // Each robot's hits left, as pips across the top, with its name.
  const drawHealth = (context: CanvasRenderingContext2D, players: readonly string[], match: MatchState, turned: boolean): void => {
    context.font = '700 16px system-ui, sans-serif'
    for (const side of [0, 1] as const) {
      const id = players[side]
      if (!id) continue
      const onLeft = (side === 0) !== turned
      const taken = match.robots[side === 0 ? 1 : 0].hits
      const x = onLeft ? 30 : RUMBLE_WIDTH - 30
      context.textAlign = onLeft ? 'left' : 'right'
      context.fillStyle = '#e8f4ff'
      context.fillText(nameOf(id), x, 30)
      for (let pip = 0; pip < RUMBLE_HITS_TO_WIN; pip += 1) {
        context.fillStyle = pip < RUMBLE_HITS_TO_WIN - taken ? ctx.colorOf(id) : '#24344c'
        context.fillRect(onLeft ? x + pip * 30 : x - 24 - pip * 30, 40, 24, 12)
      }
    }
  }

  const bigText = (run: number | undefined, match: MatchState): string => {
    if (!news || run === undefined) return ''
    if (match.winner) return `${match.winner === ctx.me.id ? 'You' : nameOf(match.winner)} won!`
    if (run < news.playFrom) return String(countdownNumber(news.playFrom - run))
    return run - news.playFrom < 600 ? 'FIGHT!' : ''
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
    if (run < news.playFrom) return `You fight ${nameOf(mine.opponent)}`
    if (match?.winner) return match.winner === ctx.me.id ? 'You won the match!' : `${nameOf(mine.opponent)} won the match`
    if (match?.overtime) return 'Overtime: the next hit wins'
    return `${Math.max(0, Math.ceil((news.playFrom + RUMBLE_MATCH_MS - run) / 1000))} s`
  }

  // A robot as the server had it a moment ago, its attack and stun moved on to then.
  const poseAt = (time: number, slot: number, side: Side): Pose | undefined => {
    const around = snapshots.around(time)
    const robot = matchIn(around?.after, slot)?.robots[side]
    if (!around || !robot) return undefined
    const since = Math.max(0, time - around.after.serverTime)
    return { ...robot, attackMs: robot.attackMs + since, stunMs: Math.max(0, robot.stunMs - since) }
  }

  // Sounds and sparks for what changed in a match since the last snapshot.
  const listen = (match: MatchState, mine: Mine | undefined, turned: boolean): void => {
    const was = heard.get(match.slot)
    const robots = match.robots
    if (was) {
      for (const side of [0, 1] as const) {
        const other = side === 0 ? 1 : 0
        const target = turned ? RUMBLE_WIDTH - ROBOT_X[other] : ROBOT_X[other]
        if (robots[side].hits > was.hits[side]) {
          sfx.punchHit()
          sparks.push({ x: target, y: FLOOR - 150, at: performance.now(), blocked: false })
        }
        if (robots[other].blocks > was.blocks[other]) {
          sfx.punchBlocked()
          sfx.dazed()
          sparks.push({ x: target, y: FLOOR - 165, at: performance.now(), blocked: true })
        }
        // The other robot starts an attack (the page's own was heard when it was pressed).
        if (robots[side].attack && robots[side].attack !== was.attacks[side] && side !== mine?.side) {
          if (robots[side].attack === 'jab') sfx.jab()
          else sfx.uppercut()
        }
      }
    }
    heard.set(match.slot, {
      hits: [robots[0].hits, robots[1].hits],
      blocks: [robots[0].blocks, robots[1].blocks],
      attacks: [robots[0].attack, robots[1].attack],
    })
  }

  // ---------------------------------------------------------------- every frame

  const stopAnimating = animate(() => {
    const now = ctx.serverNow()
    const run = runTime(now)
    const mine = myMatch()
    const slot = shownSlot(mine)
    const newest = snapshots.newest
    const match = matchIn(newest, slot)
    const mySide = mine && mine.slot === slot ? mine.side : undefined
    const turned = mySide === 1
    const players = news && slot !== undefined ? currentRound(news.bracket)?.slots[slot]?.players ?? [] : []

    // Whether the page's player holds block, sent all the time, numbered when it changes.
    if (mySide !== undefined && match && fighting(match, now)) {
      const holding = keys.down(...BLOCK_KEYS)
      if (holding !== blockHeld) seq += 1
      if (blockHeld && !holding) guardUntil = Math.max(guardUntil, now + GUARD_DROP_MS)
      blockHeld = holding
      ctx.send('input', { seq, block: blockHeld })
    }

    // Sounds: the countdown and GO, what happened in the match shown, and how the page's player's match went.
    if (match) listen(match, mine, turned)
    if (mine && news && run !== undefined) {
      if (run < news.playFrom) beep(news.playFrom - run)
      else if (goHeardFor !== news.playFrom) {
        goHeardFor = news.playFrom
        if (run - news.playFrom < 500) sfx.go()
      }
    }
    if (match?.winner && mySide !== undefined && news) {
      const key = `${news.phaseFrom}:${match.slot}`
      if (!resultsHeard.has(key)) {
        resultsHeard.add(key)
        if (match.winner === ctx.me.id) sfx.matchWon()
        else sfx.powerDown()
      }
    }

    const text = bannerText(now, mine, match)
    if (banner.textContent !== text) banner.textContent = text
    overlay.hidden = news === undefined || news.phase === 'playing'
    if (news && !overlay.hidden) {
      const winner = news.phase === 'done' ? champion(news.bracket, everyone) : undefined
      const title = news.phase === 'done'
        ? (winner ? `${nameOf(winner)} wins the tournament!` : 'The tournament is over')
        : `Round ${news.bracket.rounds.length} starts in ${countdownNumber(news.phaseFrom + RUMBLE_BRACKET_MS - (run ?? 0))}…`
      if (overlayTitle.textContent !== title) overlayTitle.textContent = title
      const note = news.phase === 'done' ? '' : roundAbout(news.bracket)
      if (overlayNote.textContent !== note) overlayNote.textContent = note
    }
    for (const button of tabs.querySelectorAll('button')) button.classList.toggle('is-active', button.dataset.slot === String(slot))

    const context = board.begin()
    drawRing(context)
    if (!match || slot === undefined) return
    drawHealth(context, players, match, turned)
    const poses = new Map<Side, Pose>()
    for (const side of [0, 1] as const) {
      let pose = poseAt(now - INTERPOLATION_MS, slot, side)
      if (!pose) continue
      if (side === mySide) {
        // The page's own robot: guarding as the key says, unless the server has it stunned or mid-attack; and
        // swinging from the press.
        const robot = match.robots[side]
        const swing = robot.stunMs === 0 ? mySwing(now) : undefined
        const free = robot.stunMs === 0 && !swing && robot.attack === null && fighting(match, now)
        pose = {
          blocking: free && blockHeld,
          attack: swing?.kind ?? null,
          attackMs: swing ? Math.max(0, now - swing.at) : 0,
          stunMs: robot.stunMs,
        }
      }
      poses.set(side, pose)
    }
    for (const [side, pose] of poses) {
      const id = players[side]
      if (!id) continue
      const facing = (side === 0 ? 1 : -1) * (turned ? -1 : 1)
      drawRobot(context, turned ? RUMBLE_WIDTH - ROBOT_X[side] : ROBOT_X[side], facing, ctx.colorOf(id), pose, id === ctx.me.id)
    }
    const real = performance.now()
    for (let index = sparks.length - 1; index >= 0; index -= 1) {
      const spark = sparks[index]
      const age = (real - spark.at) / SPARK_MS
      if (age >= 1) {
        sparks.splice(index, 1)
        continue
      }
      context.strokeStyle = spark.blocked ? '#8ea4bd' : '#f5c518'
      context.lineWidth = 4
      context.beginPath()
      for (let ray = 0; ray < 8; ray += 1) {
        const angle = (ray / 8) * Math.PI * 2
        context.moveTo(spark.x + Math.cos(angle) * (8 + age * 16), spark.y + Math.sin(angle) * (8 + age * 16))
        context.lineTo(spark.x + Math.cos(angle) * (18 + age * 30), spark.y + Math.sin(angle) * (18 + age * 30))
      }
      context.stroke()
    }
    const big = bigText(run, match)
    if (big) {
      context.textAlign = 'center'
      context.font = '800 64px system-ui, sans-serif'
      context.fillStyle = '#ffffff'
      context.strokeStyle = 'rgb(0 0 0 / 50%)'
      context.lineWidth = 6
      context.strokeText(big, RUMBLE_WIDTH / 2, RUMBLE_HEIGHT / 2 - 40)
      context.fillText(big, RUMBLE_WIDTH / 2, RUMBLE_HEIGHT / 2 - 40)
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
      snapshots.add(state, serverTime, ctx.serverNow() - INTERPOLATION_MS)
    },
    destroy() {
      stopAnimating()
      keys.destroy()
      board.destroy()
    },
  }
})
