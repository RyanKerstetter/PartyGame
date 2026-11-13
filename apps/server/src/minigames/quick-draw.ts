import {
  bracketStandings,
  currentRound,
  isBye,
  startBracket,
  withNextRound,
  withWinner,
} from '../../../../packages/shared/src/bracket.js'
import {
  isFalseStart,
  pickWait,
  QUICK_DRAW_BRACKET_MS,
  QUICK_DRAW_INTRO_MS,
  QUICK_DRAW_MAX_ROUNDS,
  QUICK_DRAW_MAX_RTT_MS,
  QUICK_DRAW_PRESS_MS,
  QUICK_DRAW_READY_MS,
  QUICK_DRAW_RESULT_MS,
  QUICK_DRAW_SLACK_MS,
  QUICK_DRAW_WINS,
  quickDraw,
  roundWinner,
  shotDeadlineMs,
  type Shot,
} from '../../../../packages/shared/src/minigames/quick-draw.js'
import { defineServerMinigame } from '../minigame.js'

type Duel = {
  // Its place in the tournament round.
  slot: number
  players: [string, string]
  score: [number, number]
  // The round of the duel on, its wait, when it was sent, and the shots in it so far.
  round: number
  waitMs: number
  sentAt: number
  shots: Map<string, Omit<Shot, 'playerId'>>
  // How long each player's page took to answer the round (there and back), once it has.
  rtts: Map<string, number>
  open: boolean
  // Whether the round is about to be decided (someone has fired).
  deciding: boolean
  cancel: () => void
  winner: string | null
}

// Quick Draw on the server: the tournament (as Slingshot runs it) and every duel in the round on, each played a round
// at a time on its own timers.
export default defineServerMinigame(quickDraw, (ctx) => {
  const present = new Set(ctx.players.map((player) => player.id))
  let bracket = startBracket(ctx.players.map((player) => player.id), ctx.random)
  let phase: 'bracket' | 'playing' | 'done' = 'bracket'
  let phaseFrom = 0
  let version = 0
  let duels: Duel[] = []
  let roundEnding = false

  const announce = (): void => {
    version += 1
    ctx.broadcast('bracket', { version, bracket, phase, phaseFrom: Math.round(phaseFrom) })
  }

  const finishTournament = (): void => {
    if (phase === 'done') return
    phase = 'done'
    phaseFrom = ctx.now()
    for (const duel of duels) duel.cancel()
    duels = []
    announce()
    ctx.finish(bracketStandings(bracket, ctx.players.map((player) => player.id).filter((id) => present.has(id))))
  }

  // The next tournament round's bracket, or the end if there is a champion.
  const nextRound = (): void => {
    const next = withNextRound(bracket, present, ctx.random)
    if (next === bracket) {
      finishTournament()
      return
    }
    bracket = next
    phase = 'bracket'
    phaseFrom = ctx.now()
    duels = []
    roundEnding = false
    announce()
    ctx.after(QUICK_DRAW_BRACKET_MS, startRound)
  }

  // Once every duel of the round is decided, the bracket shows again a little after.
  const checkRoundOver = (): void => {
    if (roundEnding || phase !== 'playing' || !duels.every((duel) => duel.winner !== null)) return
    roundEnding = true
    ctx.after(QUICK_DRAW_RESULT_MS, nextRound)
  }

  const decide = (duel: Duel, winner: string): void => {
    if (duel.winner !== null) return
    duel.winner = winner
    duel.open = false
    duel.cancel()
    bracket = withWinner(bracket, duel.slot, winner)
    announce()
    checkRoundOver()
  }

  // The duel's next round: a fresh wait, sent to everyone (any page may be watching it).
  const nextDuelRound = (duel: Duel): void => {
    if (duel.winner !== null || phase !== 'playing') return
    if (duel.round >= QUICK_DRAW_MAX_ROUNDS) {
      const [a, b] = duel.score
      decide(duel, duel.players[a > b ? 0 : b > a ? 1 : ctx.random() < 0.5 ? 0 : 1])
      return
    }
    duel.round += 1
    duel.waitMs = pickWait(ctx.random)
    duel.sentAt = ctx.now()
    duel.shots = new Map()
    duel.rtts = new Map()
    duel.open = true
    duel.deciding = false
    ctx.broadcast('duel', {
      slot: duel.slot,
      round: duel.round,
      readyMs: QUICK_DRAW_READY_MS,
      waitMs: duel.waitMs,
      pressMs: QUICK_DRAW_PRESS_MS,
      score: duel.score,
    })
    // Nobody firing is decided once the last page could have, however far away it is.
    duel.cancel = ctx.after(
      QUICK_DRAW_READY_MS + duel.waitMs + QUICK_DRAW_PRESS_MS + QUICK_DRAW_SLACK_MS * 2 + QUICK_DRAW_MAX_RTT_MS,
      () => resolve(duel),
    )
  }

  const resolve = (duel: Duel): void => {
    if (!duel.open) return
    duel.open = false
    duel.cancel()
    const shots = duel.players.map((playerId) => ({
      playerId,
      ...(duel.shots.get(playerId) ?? { reactionMs: null, falseStart: false }),
    })) as [Shot, Shot]
    const winner = roundWinner(shots)
    if (winner !== null) duel.score[duel.players.indexOf(winner)] += 1
    const won = duel.score.findIndex((score) => score >= QUICK_DRAW_WINS)
    const duelWinner = won === -1 ? null : duel.players[won]
    ctx.broadcast('result', { slot: duel.slot, round: duel.round, shots, winner, score: duel.score, duelWinner })
    if (duelWinner !== null) decide(duel, duelWinner)
    else ctx.after(QUICK_DRAW_RESULT_MS, () => nextDuelRound(duel))
  }

  const startRound = (): void => {
    if (phase !== 'bracket') return
    phase = 'playing'
    phaseFrom = ctx.now()
    roundEnding = false
    duels = []
    currentRound(bracket)?.slots.forEach((slot, index) => {
      if (isBye(slot)) return
      duels.push({
        slot: index,
        players: slot.players as [string, string],
        score: [0, 0],
        round: 0,
        waitMs: 0,
        sentAt: 0,
        shots: new Map(),
        rtts: new Map(),
        open: false,
        deciding: false,
        cancel: () => {},
        winner: null,
      })
    })
    announce()
    for (const duel of duels) {
      // Someone who has left loses without playing.
      if (!present.has(duel.players[0])) decide(duel, duel.players[1])
      else if (!present.has(duel.players[1])) decide(duel, duel.players[0])
      else ctx.after(QUICK_DRAW_INTRO_MS, () => nextDuelRound(duel))
    }
    checkRoundOver()
  }

  return {
    start() {
      announce()
      ctx.after(QUICK_DRAW_BRACKET_MS, startRound)
    },
    message(playerId, message) {
      const duel = duels.find((each) => each.winner === null && each.players.includes(playerId))
      if (!duel || !duel.open || message.data.round !== duel.round) return
      const since = ctx.now() - duel.sentAt
      if (message.type === 'seen') {
        // The page had the round the moment it arrived, so the time to hear back is how long a message takes there and
        // back. The first answer is the one that counts.
        if (!duel.rtts.has(playerId)) duel.rtts.set(playerId, Math.min(since, QUICK_DRAW_MAX_RTT_MS))
        return
      }
      if (message.type !== 'press' || duel.shots.has(playerId)) return
      const drawAt = QUICK_DRAW_READY_MS + duel.waitMs
      // A shot that reached the server before DRAW could have been shown anywhere is a false start, whatever the page
      // says; and no reaction can be longer than the server has waited since DRAW.
      const tooSoon = since < drawAt - QUICK_DRAW_SLACK_MS
      const reactionMs = Math.min(message.data.reactionMs, Math.max(0, since - drawAt + QUICK_DRAW_SLACK_MS))
      const falseStart = tooSoon || isFalseStart(message.data.early, reactionMs)
      duel.shots.set(playerId, { reactionMs: falseStart ? null : Math.round(reactionMs), falseStart })
      // A false start gives the round away at once, as does the other's shot once they have both fired. Otherwise a shot
      // decides the round once the other player's would no longer be in time to beat it: a player further away hears
      // DRAW later and is heard later, so what counts is not who is heard first but who reacted first. A player nearer
      // than the one who fired has had that long already, so it is decided at once.
      if (falseStart || duel.players.every((id) => duel.shots.has(id))) resolve(duel)
      else if (!duel.deciding) {
        duel.deciding = true
        const other = duel.players.find((id) => id !== playerId)!
        const wait = duel.sentAt + shotDeadlineMs(duel.rtts.get(other), drawAt, reactionMs) - ctx.now()
        if (wait <= 0) resolve(duel)
        else {
          const round = duel.round
          ctx.after(wait, () => {
            if (duel.round === round) resolve(duel)
          })
        }
      }
    },
    playerLeft(playerId) {
      present.delete(playerId)
      if (phase === 'done') return
      if (present.size <= 1) {
        // The one left wins whatever is on.
        for (const duel of duels) {
          const side = duel.players.indexOf(playerId)
          if (side !== -1 && duel.winner === null) {
            duel.winner = duel.players[side === 0 ? 1 : 0]
            bracket = withWinner(bracket, duel.slot, duel.winner)
          }
        }
        finishTournament()
        return
      }
      for (const duel of duels) {
        const side = duel.players.indexOf(playerId)
        if (side !== -1 && duel.winner === null) decide(duel, duel.players[side === 0 ? 1 : 0])
      }
      announce()
    },
  }
})
