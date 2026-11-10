import assert from 'node:assert/strict'
import test from 'node:test'
import { clientMinigameIds } from '../apps/client/src/minigames/index.ts'
import { serverMinigames } from '../apps/server/src/minigames/index.ts'
import {
  defineMinigame,
  getMinigame,
  MINIGAMES,
  playerCountProblem,
  rankStandings,
} from '../packages/shared/src/index.ts'

test('every minigame in the catalog has a server half and a page half, and nothing else does', () => {
  const ids = MINIGAMES.map((minigame) => minigame.id)
  assert.equal(new Set(ids).size, ids.length, 'no id is used twice')
  assert.deepEqual([...serverMinigames.keys()].sort(), [...ids].sort())
  assert.deepEqual([...clientMinigameIds].sort(), [...ids].sort())
  for (const [id, minigame] of serverMinigames) assert.equal(minigame.info, getMinigame(id), `${id} is served from its own definition`)
})

test('a minigame says how every message it sends travels', () => {
  for (const minigame of MINIGAMES) {
    const specs = [...Object.entries(minigame.protocol.toServer), ...Object.entries(minigame.protocol.toClient)]
    for (const [type, spec] of specs) {
      assert.ok(['unreliable', 'latest', 'reliable', 'acked'].includes(spec.delivery.mode), `${minigame.id}: ${type}`)
    }
  }
})

test('a minigame definition that cannot work is refused', () => {
  const base = { name: 'X', summary: '', controls: '', minPlayers: 1, maxPlayers: 2, tickHz: 0, protocol: { toServer: {}, toClient: {} } }
  assert.throws(() => defineMinigame({ ...base, id: 'Not An Id' }))
  assert.throws(() => defineMinigame({ ...base, id: 'x', minPlayers: 3 }))
  assert.throws(() => defineMinigame({ ...base, id: 'x', tickHz: 1000 }))
  assert.doesNotThrow(() => defineMinigame({ ...base, id: 'fine-one' }))
})

test('too few or too many players for a minigame is said so', () => {
  const minigame = { ...MINIGAMES[0], minPlayers: 2, maxPlayers: 4 }
  assert.match(playerCountProblem(minigame, 1) ?? '', /at least 2 players/)
  assert.match(playerCountProblem(minigame, 5) ?? '', /at most 4/)
  assert.equal(playerCountProblem(minigame, 3), undefined)
})

test('places: equal scores share one and the next is skipped, and those with no score come last together', () => {
  const standings = rankStandings([
    { playerId: 'a', score: 5, detail: '' },
    { playerId: 'b', score: null, detail: '' },
    { playerId: 'c', score: 9, detail: '' },
    { playerId: 'd', score: 5, detail: '' },
    { playerId: 'e', score: null, detail: '' },
  ], 'higher')
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place]), [['c', 1], ['a', 2], ['d', 2], ['b', 4], ['e', 4]])
})
