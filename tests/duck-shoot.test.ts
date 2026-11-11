import assert from 'node:assert/strict'
import test from 'node:test'
import duckShootServer from '../apps/server/src/minigames/duck-shoot.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  DUCK_COUNTDOWN_MS,
  DUCK_DURATION_MS,
  DUCK_MAX_REWIND_MS,
  DUCK_RADIUS,
  DUCK_REEDS,
  DUCK_SHOT_COOLDOWN_MS,
  DUCK_WIDTH,
  duckAt,
  duckCount,
  duckHit,
  makeDucks,
} from '../packages/shared/src/minigames/duck-shoot.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

test('more players, more ducks; the same seed, the same ducks; and every duck flies up in time to be shot', () => {
  assert.ok(duckCount(8) > duckCount(2) && duckCount(2) > duckCount(1))
  assert.deepEqual(makeDucks(77, 4), makeDucks(77, 4))
  const ducks = makeDucks(77, 4)
  assert.equal(ducks.length, duckCount(4))
  for (const [index, duck] of ducks.entries()) {
    assert.ok(duck.spawnAt > DUCK_COUNTDOWN_MS && duck.spawnAt < DUCK_COUNTDOWN_MS + DUCK_DURATION_MS - 3_000)
    if (index > 0) assert.ok(duck.spawnAt >= ducks[index - 1].spawnAt, 'in the order they fly up')
  }
})

test('a duck flies up from the reeds, stays in the sky while it flies about, then flies off and is gone', () => {
  for (const duck of makeDucks(3, 8)) {
    assert.equal(duckAt(duck, duck.spawnAt - 1), undefined)
    for (let at = duck.spawnAt; at <= duck.spawnAt + duck.flyMs; at += 50) {
      const place = duckAt(duck, at)!
      assert.ok(place.x >= 0 && place.x <= DUCK_WIDTH && place.y <= DUCK_REEDS + 25 && !place.flyingOff)
    }
    assert.equal(duckAt(duck, duck.spawnAt + duck.flyMs + 5_000), undefined)
  }
})

test('a shot hits the nearest duck in reach that has not been hit', () => {
  const ducks = makeDucks(11, 1)
  const duck = ducks[0]
  const at = duck.spawnAt + 1_000
  const place = duckAt(duck, at)!
  assert.equal(duckHit(ducks, new Set(), place.x + DUCK_RADIUS * 0.9, place.y, at), duck)
  assert.equal(duckHit(ducks, new Set(), place.x + DUCK_RADIUS * 1.1, place.y, at), undefined, 'just outside: a miss')
  assert.equal(duckHit(ducks, new Set([duck.id]), place.x, place.y, at), undefined, 'one already hit')
})

function play(playerIds: string[]) {
  const timers = new FakeTimers()
  const snapshots: any[] = []
  const shots: any[] = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: duckShootServer,
    players: playerIds.map((id, color) => ({ id, name: id, color })),
    transport: { send: (playerId, _runId, type, data) => {
      if (type === 'shot' && playerId === playerIds[0]) shots.push(data)
    }, snapshot: (playerId, _runId, _time, data) => {
      if (playerId === playerIds[0]) snapshots.push(data)
    } },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
  })
  for (const id of playerIds) run.markReady(id)
  run.start()
  timers.advance(60)
  return { run, timers, finished, snapshots, shots, ducks: makeDucks(snapshots[0].seed, playerIds.length) }
}

test('the first shot to reach a duck gets it, looking where it was when the shot was fired', () => {
  const { run, timers, finished, snapshots, ducks } = play(['ann', 'bob'])
  const duck = ducks[0]
  timers.advance(duck.spawnAt + 1_000 - timers.now())
  const firedAt = Math.round(timers.now()) - 150
  const then = duckAt(duck, firedAt)!
  // Ann's shot took 150 ms to arrive: it is judged where the duck was then.
  run.receive('ann', 'shoot', { x: then.x, y: then.y, at: firedAt })
  run.receive('bob', 'shoot', { x: then.x, y: then.y, at: firedAt })
  timers.advance(60)
  assert.deepEqual(snapshots.at(-1).hits.map(([id, by]: [number, string]) => [id, by]), [[duck.id, 'ann']])
  timers.advance(DUCK_COUNTDOWN_MS + DUCK_DURATION_MS)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.detail]), [['ann', '1 duck'], ['bob', '0 ducks']])
})

test('a shot is looked at no further back than the server looks, and shots come no faster than the gun allows', () => {
  const { run, timers, snapshots, ducks, shots } = play(['ann'])
  const duck = ducks[0]
  timers.advance(duck.spawnAt + 1_500 - timers.now())
  const longAgo = Math.round(timers.now()) - DUCK_MAX_REWIND_MS - 400
  const there = duckAt(duck, longAgo)!
  run.receive('ann', 'shoot', { x: there.x, y: there.y, at: longAgo })
  timers.advance(60)
  assert.equal(shots.length, 1)
  assert.equal(snapshots.at(-1).hits.length, 0, 'the duck had moved on by the furthest back the server looks')
  // Taken as fired DUCK_MAX_REWIND_MS before it arrived: the gun is ready again that long after that.
  timers.advance(DUCK_SHOT_COOLDOWN_MS - DUCK_MAX_REWIND_MS)
  const now = Math.round(timers.now())
  const here = duckAt(duck, now)!
  run.receive('ann', 'shoot', { x: here.x, y: here.y, at: now })
  timers.advance(60)
  assert.equal(shots.length, 2)
  assert.equal(snapshots.at(-1).hits.length, 1)
  run.receive('ann', 'shoot', { x: 10, y: 10, at: Math.round(timers.now()) })
  assert.equal(shots.length, 2, `too soon after the last shot (${DUCK_SHOT_COOLDOWN_MS} ms)`)
})
