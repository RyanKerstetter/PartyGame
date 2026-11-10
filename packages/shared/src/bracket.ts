import { z } from 'zod'
import { rankStandings, type Standing } from './minigame.js'

// A knockout tournament, for any minigame played one against one. Everyone is paired up at random for the first
// round; each match's winner goes through to the next, where they are paired in order (the winners of the first two
// matches play each other, and so on). With an odd number left, one player sits the round out with a bye and goes
// through too: someone who has not had a bye yet, if anyone has not. The last one left is the champion.
//
// It is plain data, so the server keeps it and sends it to the pages as it is, and both read it with these functions.

// A pairing in a round: two players, or one with a bye (who has won it already).
export const BracketSlotSchema = z.object({
  players: z.union([z.tuple([z.string()]), z.tuple([z.string(), z.string()])]),
  winner: z.string().nullable(),
})
export type BracketSlot = z.infer<typeof BracketSlotSchema>

export const BracketSchema = z.object({
  rounds: z.array(z.object({ slots: z.array(BracketSlotSchema) })),
})
export type Bracket = z.infer<typeof BracketSchema>

export function isBye(slot: BracketSlot): boolean {
  return slot.players.length === 1
}

// The first round, from everyone who plays, in a random order.
export function startBracket(playerIds: readonly string[], random: () => number): Bracket {
  const order = [...playerIds]
  for (let index = order.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1))
    ;[order[index], order[other]] = [order[other], order[index]]
  }
  return { rounds: order.length > 1 ? [pairUp(order, [], random)] : [] }
}

export function currentRound(bracket: Bracket): Bracket['rounds'][number] | undefined {
  return bracket.rounds.at(-1)
}

// A copy with `winner` as the winner of a slot in the latest round. They must be one of its players.
export function withWinner(bracket: Bracket, slot: number, winner: string): Bracket {
  const rounds = bracket.rounds.map((round) => ({ slots: round.slots.map((each) => ({ ...each })) }))
  const target = rounds.at(-1)?.slots[slot]
  if (!target || !(target.players as readonly string[]).includes(winner)) throw new Error(`${winner} is not in slot ${slot}.`)
  target.winner = winner
  return { rounds }
}

export function roundIsOver(bracket: Bracket): boolean {
  return currentRound(bracket)?.slots.every((slot) => slot.winner !== null || isBye(slot)) ?? true
}

// A copy with the next round added, from the winners of the last who are still `present`. Nothing is added when only
// one (or nobody) is left: that one is the champion.
export function withNextRound(bracket: Bracket, present: ReadonlySet<string>, random: () => number): Bracket {
  const through = (currentRound(bracket)?.slots ?? [])
    .map((slot) => slot.winner)
    .filter((id): id is string => id !== null && present.has(id))
  if (through.length < 2) return bracket
  const hadBye = bracket.rounds.flatMap((round) => round.slots.filter(isBye).map((slot) => slot.players[0]))
  return { rounds: [...bracket.rounds, pairUp(through, hadBye, random)] }
}

// Who won it: the winner of the last round, once it has only them left.
export function champion(bracket: Bracket, present: ReadonlySet<string>): string | undefined {
  if (!roundIsOver(bracket)) return undefined
  const through = (currentRound(bracket)?.slots ?? []).map((slot) => slot.winner).filter((id) => id !== null && present.has(id))
  return through.length === 1 ? through[0]! : undefined
}

// The final is a round with just two players left in it.
export function isFinal(round: Bracket['rounds'][number]): boolean {
  return round.slots.length === 1 && !isBye(round.slots[0])
}

// The champion first, then whoever lost in a later round ahead of whoever lost earlier. Those knocked out in the same
// round share a place. Only `playerIds` are ranked (those who left are not).
export function bracketStandings(bracket: Bracket, playerIds: readonly string[]): Standing[] {
  const rounds = bracket.rounds.length
  return rankStandings(playerIds.map((playerId) => {
    const lostIn = bracket.rounds.findIndex((round) => round.slots.some((slot) =>
      slot.winner !== null && slot.winner !== playerId && (slot.players as readonly string[]).includes(playerId)))
    if (lostIn === -1) {
      const won = currentRound(bracket)?.slots.some((slot) => slot.winner === playerId) ?? false
      return { playerId, score: won ? rounds + 1 : rounds, detail: won ? 'Champion' : 'Still in' }
    }
    const detail = lostIn === rounds - 1 && isFinal(bracket.rounds[lostIn]) ? 'Runner-up' : `Out in round ${lostIn + 1}`
    return { playerId, score: lostIn + 1, detail }
  }), 'higher')
}

// One round from players in order: each with the next, except one who has a bye if there is an odd number (someone
// not in `hadBye`, chosen at random), who keeps their place in the order.
function pairUp(players: readonly string[], hadBye: readonly string[], random: () => number): Bracket['rounds'][number] {
  let bye: string | undefined
  if (players.length % 2 === 1) {
    const fresh = players.filter((id) => !hadBye.includes(id))
    const choices = fresh.length > 0 ? fresh : players
    bye = choices[Math.floor(random() * choices.length)]
  }
  const slots: BracketSlot[] = []
  let waiting: string | undefined
  for (const id of players) {
    if (id === bye) slots.push({ players: [id], winner: id })
    else if (waiting === undefined) waiting = id
    else {
      slots.push({ players: [waiting, id], winner: null })
      waiting = undefined
    }
  }
  return { slots }
}
