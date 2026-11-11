import {
  bracketStandings,
  currentRound,
  isBye,
  startBracket,
  withNextRound,
  withWinner,
} from '../../../../packages/shared/src/bracket.js'
import {
  advancePuck,
  clampToSide,
  launchVelocity,
  puckCounts,
  sideOf,
  SLING_BRACKET_MS,
  SLING_CLEAR_MS,
  SLING_COUNTDOWN_MS,
  SLING_MATCH_MS,
  SLING_MAX_CATCH_UP_MS,
  SLING_OVERTIME_MS,
  SLING_RESULT_MS,
  shotStray,
  slingshot,
  startingPucks,
  stepPucks,
  type Puck,
  type Side,
} from '../../../../packages/shared/src/minigames/slingshot.js'
import { defineServerMinigame } from '../minigame.js'

// A puck a player has hold of, and which of their grabs it is.
type Hold = { grab: number; puck: number }

type Match = {
  // Its place in the round.
  slot: number
  // The first on the left (side 0), the second on the right.
  players: [string, string]
  pucks: Puck[]
  held: [Hold | undefined, Hold | undefined]
  // The last grab of each side's the server has finished with.
  ended: [number, number]
  // Since when each side has had no pucks on it.
  clearSince: [number | null, number | null]
  overtime: boolean
  // What its shots' strays are worked out from.
  seed: number
  winner: string | null
}

// Slingshot on the server: the tournament (whose turn it is to see the bracket, to play, or to be told who won) and
// every match in the round on, each with its own table of pucks.
export default defineServerMinigame(slingshot, (ctx) => {
  const present = new Set(ctx.players.map((player) => player.id))
  let bracket = startBracket(ctx.players.map((player) => player.id), ctx.random)
  let phase: 'bracket' | 'playing' | 'done' = 'bracket'
  let phaseFrom = 0
  let playFrom = 0
  let version = 0
  let matches: Match[] = []
  // When the last match of the round was decided.
  let roundDecidedAt: number | null = null

  const announce = (): void => {
    version += 1
    ctx.broadcast('bracket', { version, bracket, phase, phaseFrom: Math.round(phaseFrom), playFrom: Math.round(playFrom) })
  }

  const decide = (match: Match, winner: string): void => {
    if (match.winner !== null) return
    match.winner = winner
    match.held = [undefined, undefined]
    bracket = withWinner(bracket, match.slot, winner)
  }

  const finishTournament = (now: number): void => {
    phase = 'done'
    phaseFrom = now
    matches = []
    announce()
    ctx.finish(bracketStandings(bracket, ctx.players.map((player) => player.id).filter((id) => present.has(id))))
  }

  const startRound = (now: number): void => {
    phase = 'playing'
    phaseFrom = now
    playFrom = now + SLING_COUNTDOWN_MS
    roundDecidedAt = null
    matches = []
    currentRound(bracket)?.slots.forEach((slot, index) => {
      if (isBye(slot)) return
      const players = slot.players as [string, string]
      const match: Match = {
        slot: index,
        players,
        pucks: startingPucks(),
        held: [undefined, undefined],
        ended: [0, 0],
        clearSince: [null, null],
        overtime: false,
        winner: null,
        seed: Math.floor(ctx.random() * 2 ** 31),
      }
      matches.push(match)
      // Someone who has left loses without playing (if both have, it does not matter who "wins").
      if (!present.has(players[0])) decide(match, players[1])
      else if (!present.has(players[1])) decide(match, players[0])
    })
    announce()
  }

  // The next round's bracket, or the end if there is a champion.
  const nextRound = (now: number): void => {
    const next = withNextRound(bracket, present, ctx.random)
    if (next === bracket) {
      finishTournament(now)
      return
    }
    bracket = next
    phase = 'bracket'
    phaseFrom = now
    matches = []
    announce()
  }

  // Whether the match is won: a side empty for long enough, or at the end of time, fewer pucks (or, level, the next
  // puck across; or, still level, a coin).
  const judge = (match: Match, now: number): void => {
    const counts = puckCounts(match.pucks)
    for (const side of [0, 1] as const) {
      if (counts[side] > 0) {
        match.clearSince[side] = null
        continue
      }
      match.clearSince[side] ??= now
      if (now - match.clearSince[side] >= SLING_CLEAR_MS) {
        decide(match, match.players[side])
        return
      }
    }
    if (now < playFrom + SLING_MATCH_MS) return
    if (counts[0] !== counts[1]) decide(match, match.players[counts[0] < counts[1] ? 0 : 1])
    else if (now >= playFrom + SLING_MATCH_MS + SLING_OVERTIME_MS) decide(match, match.players[ctx.random() < 0.5 ? 0 : 1])
    else match.overtime = true
  }

  // The match a player is playing in now, and their side of it.
  const playing = (playerId: string): { match: Match; side: Side } | undefined => {
    if (phase !== 'playing' || ctx.now() < playFrom) return undefined
    for (const match of matches) {
      const side = match.players.indexOf(playerId)
      if (side !== -1 && match.winner === null) return { match, side: side as Side }
    }
    return undefined
  }

  // A player may take hold of a puck that is on their side (or that they hold already).
  const mayHold = (match: Match, side: Side, puck: number): boolean => {
    const target = match.pucks[puck]
    const other = match.held[side === 0 ? 1 : 0]
    return target !== undefined && other?.puck !== puck && sideOf(target.y) === side
  }

  const holdAt = (match: Match, side: Side, puck: number, x: number, y: number): void => {
    match.pucks[puck] = { ...clampToSide(side, x, y), vx: 0, vy: 0 }
  }

  return {
    start() {
      announce()
    },
    message(playerId, message) {
      const found = playing(playerId)
      if (!found) return
      const { match, side } = found
      const { grab, puck } = message.data
      // A message about a grab that is over (a stream's late copy, or a shot already taken) changes nothing.
      if (grab <= match.ended[side]) return
      const current = match.held[side]
      if (current && current.grab > grab) return

      if (message.type === 'hold') {
        if (current?.grab === grab && current.puck === puck) {
          holdAt(match, side, puck, message.data.x, message.data.y)
          return
        }
        // A new grab. One still held from before is let go of where it is.
        if (current) match.ended[side] = current.grab
        match.held[side] = undefined
        if (!mayHold(match, side, puck)) {
          match.ended[side] = grab
          return
        }
        match.held[side] = { grab, puck }
        holdAt(match, side, puck, message.data.x, message.data.y)
        return
      }

      // Let go. It may come without any hold before it (a quick flick), or before its holds (they are not ordered).
      const allowed = (current?.grab === grab && current.puck === puck) || mayHold(match, side, puck)
      match.held[side] = undefined
      match.ended[side] = grab
      if (!allowed) return
      const at = clampToSide(side, message.data.x, message.data.y)
      const shot = { ...at, ...launchVelocity(side, at.x, at.y, shotStray(match.seed, side, grab)) }
      // It was let go of a little while ago on the page, which has been flying it since: catch up with it.
      const late = Math.min(SLING_MAX_CATCH_UP_MS, Math.max(0, ctx.now() - message.data.at))
      match.pucks[puck] = advancePuck(shot, late)
    },
    tick(dtMs) {
      const now = ctx.now()
      if (phase === 'bracket' && now >= phaseFrom + SLING_BRACKET_MS) startRound(now)
      if (phase !== 'playing') return
      const before = matches.filter((match) => match.winner === null).length
      for (const match of matches) {
        const ms = Math.min(dtMs, now - playFrom)
        if (ms <= 0) continue
        const held = new Set(match.held.flatMap((hold) => (hold ? [hold.puck] : [])))
        stepPucks(match.pucks, held, ms)
        if (match.winner === null) judge(match, now)
      }
      if (matches.filter((match) => match.winner === null).length !== before) announce()
      if (roundDecidedAt === null && matches.every((match) => match.winner !== null)) roundDecidedAt = now
      if (roundDecidedAt !== null && now >= roundDecidedAt + SLING_RESULT_MS) nextRound(now)
    },
    snapshot() {
      return {
        elapsedMs: Math.max(0, Math.round(ctx.now())),
        matches: matches.map((match) => ({
          slot: match.slot,
          pucks: match.pucks.map((puck): [number, number, number, number] => [
            Math.round(puck.x * 10) / 10,
            Math.round(puck.y * 10) / 10,
            Math.round(puck.vx),
            Math.round(puck.vy),
          ]),
          held: [match.held[0]?.puck ?? -1, match.held[1]?.puck ?? -1] as [number, number],
          ended: match.ended,
          overtime: match.overtime,
          seed: match.seed,
          winner: match.winner,
        })),
      }
    },
    playerLeft(playerId) {
      present.delete(playerId)
      if (phase === 'done') return
      for (const match of matches) {
        const side = match.players.indexOf(playerId)
        if (side !== -1 && match.winner === null) decide(match, match.players[side === 0 ? 1 : 0])
      }
      if (present.size <= 1) finishTournament(ctx.now())
      else announce()
    },
  }
})
