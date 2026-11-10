import assert from 'node:assert/strict'
import test from 'node:test'
import {
  bracketStandings,
  champion,
  currentRound,
  isBye,
  isFinal,
  roundIsOver,
  startBracket,
  withNextRound,
  withWinner,
  type Bracket,
} from '../packages/shared/src/bracket.ts'

function seeded(seed: number): () => number {
  return () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
}

const ids = (count: number): string[] => Array.from({ length: count }, (_, index) => `p${index + 1}`)

// Plays a round out: the first player of each match wins it.
function playRound(bracket: Bracket): Bracket {
  let played = bracket
  currentRound(bracket)!.slots.forEach((slot, index) => {
    if (!isBye(slot)) played = withWinner(played, index, slot.players[0])
  })
  return played
}

test('everyone is in the first round once, paired up, with a bye only when there is an odd number', () => {
  for (const count of [2, 3, 5, 8]) {
    const round = currentRound(startBracket(ids(count), seeded(count)))!
    const players = round.slots.flatMap((slot) => slot.players)
    assert.deepEqual([...players].sort(), ids(count).sort(), `${count} players`)
    assert.equal(round.slots.filter(isBye).length, count % 2, `${count} players`)
  }
  assert.deepEqual(startBracket(['alone'], seeded(1)).rounds, [], 'nobody to play')
})

test('winners go through in order, and a bye goes to someone who has not had one', () => {
  for (let seed = 1; seed <= 20; seed += 1) {
    const random = seeded(seed)
    const present = new Set(ids(5))
    let bracket = startBracket(ids(5), random)
    const firstBye = currentRound(bracket)!.slots.find(isBye)!.players[0]
    bracket = playRound(bracket)
    const through = currentRound(bracket)!.slots.map((slot) => slot.winner)
    bracket = withNextRound(bracket, present, random)
    const second = currentRound(bracket)!
    const bye = second.slots.find(isBye)!.players[0]
    assert.ok(through.includes(bye))
    assert.notEqual(bye, firstBye, `seed ${seed}: not ${firstBye} again`)
    const paired = second.slots.filter((slot) => !isBye(slot)).flatMap((slot) => slot.players)
    assert.deepEqual(paired, through.filter((id) => id !== bye), 'the rest paired in the order they came through')
  }
})

test('a tournament runs to one champion, and the rest are placed by how far they got', () => {
  const present = new Set(ids(5))
  const random = seeded(3)
  let bracket = startBracket(ids(5), random)
  while (!champion(bracket, present)) {
    assert.equal(roundIsOver(bracket), false)
    bracket = playRound(bracket)
    assert.equal(roundIsOver(bracket), true)
    bracket = withNextRound(bracket, present, random)
  }
  assert.equal(bracket.rounds.length, 3, '5 → 3 → 2 → 1')
  assert.equal(isFinal(currentRound(bracket)!), true)
  const standings = bracketStandings(bracket, ids(5))
  assert.equal(standings[0].playerId, champion(bracket, present))
  assert.deepEqual(standings.map((standing) => [standing.place, standing.detail]), [
    [1, 'Champion'],
    [2, 'Runner-up'],
    [3, 'Out in round 2'],
    [4, 'Out in round 1'],
    [4, 'Out in round 1'],
  ])
})

test('someone who has gone is not put in the next round, and a winner must be in the match', () => {
  let bracket = startBracket(ids(4), seeded(9))
  assert.throws(() => withWinner(bracket, 0, 'stranger'))
  bracket = playRound(bracket)
  const [first, second] = currentRound(bracket)!.slots.map((slot) => slot.winner!)
  const without = withNextRound(bracket, new Set(ids(4).filter((id) => id !== second)), seeded(9))
  assert.equal(without, bracket, 'one left: no more rounds')
  assert.equal(champion(bracket, new Set([first])), first)
})
