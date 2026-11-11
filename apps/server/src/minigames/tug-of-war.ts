import {
  bracketStandings,
  currentRound,
  isBye,
  startBracket,
  withNextRound,
  withWinner,
} from '../../../../packages/shared/src/bracket.js'
import {
  clickCap,
  TUG_BRACKET_MS,
  TUG_COUNTDOWN_MS,
  TUG_MATCH_MS,
  TUG_RESULT_MS,
  tugOfWar,
  tugWinner,
} from '../../../../packages/shared/src/minigames/tug-of-war.js'
import { defineServerMinigame } from '../minigame.js'

type Match = { slot: number; players: [string, string]; pulls: [number, number]; winner: string | null }

// Tug of War on the server: the tournament (as Slingshot runs it), and every match in the round on: it counts each
// player's clicks (no faster than a hand can) and decides who has pulled the rope over.
export default defineServerMinigame(tugOfWar, (ctx) => {
  const present = new Set(ctx.players.map((player) => player.id))
  let bracket = startBracket(ctx.players.map((player) => player.id), ctx.random)
  let phase: 'bracket' | 'playing' | 'done' = 'bracket'
  let phaseFrom = 0
  let playFrom = 0
  let version = 0
  let matches: Match[] = []
  let roundDecidedAt: number | null = null

  const announce = (): void => {
    version += 1
    ctx.broadcast('bracket', { version, bracket, phase, phaseFrom: Math.round(phaseFrom), playFrom: Math.round(playFrom) })
  }

  const decide = (match: Match, winner: string): void => {
    if (match.winner !== null) return
    match.winner = winner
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
    playFrom = now + TUG_COUNTDOWN_MS
    roundDecidedAt = null
    matches = []
    currentRound(bracket)?.slots.forEach((slot, index) => {
      if (isBye(slot)) return
      const match: Match = { slot: index, players: slot.players as [string, string], pulls: [0, 0], winner: null }
      matches.push(match)
      if (!present.has(match.players[0])) decide(match, match.players[1])
      else if (!present.has(match.players[1])) decide(match, match.players[0])
    })
    announce()
  }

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

  return {
    start() {
      announce()
    },
    message(playerId, message) {
      if (phase !== 'playing' || message.type !== 'pull' || message.data.round !== bracket.rounds.length) return
      const now = ctx.now()
      if (now < playFrom) return
      const match = matches.find((each) => each.winner === null && each.players.includes(playerId))
      if (!match) return
      const side = match.players.indexOf(playerId)
      // Counted up to what a quick hand could have clicked by now, never back.
      match.pulls[side] = Math.max(match.pulls[side], Math.min(message.data.count, clickCap(now - playFrom)))
    },
    tick() {
      const now = ctx.now()
      if (phase === 'bracket' && now >= phaseFrom + TUG_BRACKET_MS) startRound(now)
      if (phase !== 'playing') return
      const before = matches.filter((match) => match.winner === null).length
      if (now >= playFrom) {
        for (const match of matches) {
          if (match.winner !== null) continue
          const side = tugWinner(match.pulls, now >= playFrom + TUG_MATCH_MS, () => (ctx.random() < 0.5 ? 0 : 1))
          if (side !== null) decide(match, match.players[side])
        }
      }
      if (matches.filter((match) => match.winner === null).length !== before) announce()
      if (roundDecidedAt === null && matches.every((match) => match.winner !== null)) roundDecidedAt = now
      if (roundDecidedAt !== null && now >= roundDecidedAt + TUG_RESULT_MS) nextRound(now)
    },
    snapshot() {
      return {
        elapsedMs: Math.max(0, Math.round(ctx.now())),
        matches: matches.map((match) => ({ slot: match.slot, pulls: match.pulls, winner: match.winner })),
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
