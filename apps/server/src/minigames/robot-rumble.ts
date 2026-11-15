import {
  bracketStandings,
  currentRound,
  isBye,
  startBracket,
  withNextRound,
  withWinner,
} from '../../../../packages/shared/src/bracket.js'
import {
  applyBlock,
  newRobot,
  RUMBLE_BRACKET_MS,
  RUMBLE_COUNTDOWN_MS,
  RUMBLE_HITS_TO_WIN,
  RUMBLE_MATCH_MS,
  RUMBLE_OVERTIME_MS,
  RUMBLE_RESULT_MS,
  resolveAttacks,
  robotRumble,
  startAttack,
  type Robot,
  type Side,
} from '../../../../packages/shared/src/minigames/robot-rumble.js'
import { InputWatch } from '../input-watch.js'
import { defineServerMinigame } from '../minigame.js'

// A robot in a match, with whether its player is holding block and how far the server has got through their input.
type Fighter = Robot & { wantsBlock: boolean; seq: number; attacksHeard: number }

type Match = {
  slot: number
  players: [string, string]
  robots: [Fighter, Fighter]
  overtime: boolean
  winner: string | null
}

const fighter = (): Fighter => ({ ...newRobot(), wantsBlock: false, seq: 0, attacksHeard: 0 })

// Robot Rumble on the server: the tournament (as Slingshot runs it) and every match in the round on.
export default defineServerMinigame(robotRumble, (ctx) => {
  const present = new Set(ctx.players.map((player) => player.id))
  let bracket = startBracket(ctx.players.map((player) => player.id), ctx.random)
  let phase: 'bracket' | 'playing' | 'done' = 'bracket'
  let phaseFrom = 0
  let playFrom = 0
  let version = 0
  let matches: Match[] = []
  let roundDecidedAt: number | null = null
  // A page that goes quiet (a tab in the background) has let go of block, whatever its last input said.
  const watch = new InputWatch()

  const announce = (): void => {
    version += 1
    ctx.broadcast('bracket', { version, bracket, phase, phaseFrom: Math.round(phaseFrom), playFrom: Math.round(playFrom) })
  }

  const decide = (match: Match, winner: string): void => {
    if (match.winner !== null) return
    match.winner = winner
    for (const robot of match.robots) {
      robot.attack = null
      robot.blocking = false
    }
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
    playFrom = now + RUMBLE_COUNTDOWN_MS
    roundDecidedAt = null
    matches = []
    currentRound(bracket)?.slots.forEach((slot, index) => {
      if (isBye(slot)) return
      const players = slot.players as [string, string]
      const match: Match = { slot: index, players, robots: [fighter(), fighter()], overtime: false, winner: null }
      matches.push(match)
      if (!present.has(players[0])) decide(match, players[1])
      else if (!present.has(players[1])) decide(match, players[0])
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

  // The match a player is fighting in now, and their side of it.
  const fighting = (playerId: string): { match: Match; side: Side } | undefined => {
    if (phase !== 'playing') return undefined
    for (const match of matches) {
      const side = match.players.indexOf(playerId)
      if (side !== -1 && match.winner === null) return { match, side: side as Side }
    }
    return undefined
  }

  // One tick of a match: whether each robot blocks, then attacks landing, then whether anyone has won.
  const fight = (match: Match, now: number): void => {
    match.robots.forEach((robot, side) => applyBlock(robot, robot.wantsBlock && !watch.stale(match.players[side], now), now))
    const [left, right] = match.robots
    resolveAttacks([left, right], now)
    for (const side of [0, 1] as const) {
      if (match.robots[side].hits >= RUMBLE_HITS_TO_WIN) {
        decide(match, match.players[side])
        return
      }
    }
    if (now < playFrom + RUMBLE_MATCH_MS) return
    if (left.hits !== right.hits) decide(match, match.players[left.hits > right.hits ? 0 : 1])
    else if (now >= playFrom + RUMBLE_MATCH_MS + RUMBLE_OVERTIME_MS) decide(match, match.players[ctx.random() < 0.5 ? 0 : 1])
    else match.overtime = true
  }

  return {
    start() {
      announce()
    },
    message(playerId, message) {
      const found = fighting(playerId)
      if (!found) return
      const robot = found.match.robots[found.side]
      if (message.type === 'input') {
        watch.hear(playerId, ctx.now())
        // The same input comes many times (it is a stream), and an older one can arrive after a newer.
        if (message.data.seq <= robot.seq) return
        robot.seq = message.data.seq
        robot.wantsBlock = message.data.block
        return
      }
      const now = ctx.now()
      if (now < playFrom || message.data.n <= robot.attacksHeard) return
      robot.attacksHeard = message.data.n
      startAttack(robot, message.data.kind, now)
    },
    tick() {
      const now = ctx.now()
      if (phase === 'bracket' && now >= phaseFrom + RUMBLE_BRACKET_MS) startRound(now)
      if (phase !== 'playing') return
      const before = matches.filter((match) => match.winner === null).length
      if (now >= playFrom) for (const match of matches) if (match.winner === null) fight(match, now)
      if (matches.filter((match) => match.winner === null).length !== before) announce()
      if (roundDecidedAt === null && matches.every((match) => match.winner !== null)) roundDecidedAt = now
      if (roundDecidedAt !== null && now >= roundDecidedAt + RUMBLE_RESULT_MS) nextRound(now)
    },
    snapshot() {
      const now = ctx.now()
      const robot = (fighter: Fighter) => ({
        blocking: fighter.blocking,
        attack: fighter.attack?.kind ?? null,
        // Not yet winding up (its guard is still dropping) shows as just starting.
        attackMs: fighter.attack ? Math.max(0, Math.round(now - fighter.attack.startedAt)) : 0,
        stunMs: Math.max(0, Math.round(fighter.stunnedUntil - now)),
        hits: fighter.hits,
        blocks: fighter.blocks,
      })
      return {
        elapsedMs: Math.max(0, Math.round(now)),
        matches: matches.map((match) => ({
          slot: match.slot,
          robots: [robot(match.robots[0]), robot(match.robots[1])] as [ReturnType<typeof robot>, ReturnType<typeof robot>],
          overtime: match.overtime,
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
