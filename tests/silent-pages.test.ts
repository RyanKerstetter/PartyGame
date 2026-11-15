import assert from 'node:assert/strict'
import test from 'node:test'
import chaosCircuitServer from '../apps/server/src/minigames/chaos-circuit.ts'
import coinRushServer from '../apps/server/src/minigames/coin-rush.ts'
import crumbleServer from '../apps/server/src/minigames/crumble.ts'
import robotRumbleServer from '../apps/server/src/minigames/robot-rumble.ts'
import tanksServer from '../apps/server/src/minigames/tanks.ts'
import { INPUT_STALE_MS, InputWatch } from '../apps/server/src/input-watch.ts'
import { MinigameRun, type RunOptions } from '../apps/server/src/minigame-run.ts'
import { CIRCUIT_COUNTDOWN_MS } from '../packages/shared/src/minigames/chaos-circuit.ts'
import { COIN_RUSH_COUNTDOWN_MS } from '../packages/shared/src/minigames/coin-rush.ts'
import { CRUMBLE_COUNTDOWN_MS, CRUMBLE_SPEED } from '../packages/shared/src/minigames/crumble.ts'
import { ATTACKS, ROBOT_BLOCKED_STUN_MS, RUMBLE_BRACKET_MS, RUMBLE_COUNTDOWN_MS } from '../packages/shared/src/minigames/robot-rumble.ts'
import { TANK_COUNTDOWN_MS } from '../packages/shared/src/minigames/tanks.ts'
import { FakeTimers, streamInput } from './fixtures.ts'

// A page that is running streams its player's input every frame. One that has gone to the background draws no frames, so
// it sends nothing, and cannot say that the keys it last had down are up. The server does not wait to be told: a page
// it has not heard from for INPUT_STALE_MS is not pushing, driving, turning or blocking. (Dodge Run does not work like
// this: see its own tests.)

const ANN = { id: 'ann', name: 'Ann', color: 0 }
const BOB = { id: 'bob', name: 'Bob', color: 1 }

function start(minigame: RunOptions['minigame'], players = [ANN], onSnapshot: (data: any) => void = () => {}) {
  const timers = new FakeTimers()
  const brackets: any[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame,
    players,
    transport: {
      send: (playerId, _runId, type, data) => {
        if (type === 'bracket' && playerId === players[0].id) brackets.push(data)
      },
      snapshot: (playerId, _runId, _time, data) => {
        if (playerId === players[0].id) onSnapshot(data)
      },
    },
    onFinish: () => {},
    onError: (error) => { throw error },
    timers,
    random: () => 0.5,
  })
  for (const player of players) run.markReady(player.id)
  run.start()
  const stream = (id: string) => streamInput(timers, (data) => run.receive(id, 'input', data))
  return { run, timers, brackets, stream }
}

test('a player is stale after INPUT_STALE_MS without a word, and fresh again as soon as they send', () => {
  const watch = new InputWatch()
  assert.equal(watch.stale('ann', 0), true, 'never heard from: nothing to hold')
  watch.hear('ann', 1_000)
  assert.equal(watch.stale('ann', 1_000), false)
  assert.equal(watch.stale('ann', 1_000 + INPUT_STALE_MS), false, 'not yet')
  assert.equal(watch.stale('ann', 1_000 + INPUT_STALE_MS + 1), true)
  assert.equal(watch.stale('bob', 1_100), true, 'each player is their own')
  watch.hear('ann', 5_000)
  assert.equal(watch.stale('ann', 5_100), false)
})

test('Coin Rush: a page that goes quiet stops pushing, and its skater only slides', () => {
  let latest: any
  const { timers, stream } = start(coinRushServer, [ANN], (data) => { latest = data })
  const ann = stream('ann')
  ann.set({ seq: 1, x: 1, y: 0 })
  timers.advance(COIN_RUSH_COUNTDOWN_MS + 400)
  assert.ok(latest.players[0].vx > 60, 'pushing right')
  // While the page is still sending, the push goes on and the speed keeps growing.
  timers.advance(200)
  const pushing = latest.players[0].vx
  timers.advance(200)
  assert.ok(latest.players[0].vx > pushing)
  // The tab goes to the background: the same keys are "down" as far as the server was told, but it is not told any more.
  ann.stop()
  timers.advance(INPUT_STALE_MS + 100)
  const quiet = latest.players[0].vx
  timers.advance(300)
  assert.ok(latest.players[0].vx < quiet, `still speeding up with nobody there: ${quiet} then ${latest.players[0].vx}`)
  // The page comes back: the keys count again.
  ann.set({ seq: 1, x: 1, y: 0 })
  const back = latest.players[0].vx
  timers.advance(100)
  assert.ok(latest.players[0].vx > back)
})

test('Crumble: a page that goes quiet stops walking, and falls with the tile it is on', () => {
  let latest: any
  const { timers, stream } = start(crumbleServer, [ANN], (data) => { latest = data })
  const ann = stream('ann')
  ann.set({ seq: 1, x: 1, y: 0 })
  timers.advance(CRUMBLE_COUNTDOWN_MS + 300)
  const walking = latest.players[0].x
  timers.advance(100)
  assert.ok(latest.players[0].x > walking + 10, 'walking while the page sends')
  ann.stop()
  // Walks on for what it takes to be found quiet, and then no further.
  timers.advance(INPUT_STALE_MS + 100)
  const stopped = latest.players[0].x
  assert.ok(stopped < walking + (CRUMBLE_SPEED * (INPUT_STALE_MS + 400)) / 1000, 'not still walking')
  timers.advance(200)
  assert.equal(latest.players[0].x, stopped)
  timers.advance(1_500)
  assert.notEqual(latest.players[0].fellAt, null, 'it stood still, so its tile went from under it')
})

test('Chaos Circuit: a page that goes quiet lets go of the throttle, and its car slows', () => {
  let latest: any
  const { timers, stream } = start(chaosCircuitServer, [ANN], (data) => { latest = data })
  const speed = (): number => Math.hypot(latest.cars[0].vx, latest.cars[0].vy)
  const ann = stream('ann')
  // The page sends right up to GO, with the throttle down, and then goes quiet. (All of this is in the first second of
  // the race, before the straight runs out: nothing is hit, so a car that slows has had the throttle let go of.)
  ann.set({ seq: 1, throttle: 1, steer: 0 })
  timers.advance(CIRCUIT_COUNTDOWN_MS)
  ann.stop()
  timers.advance(INPUT_STALE_MS + 100)
  const quiet = speed()
  assert.ok(quiet > 50, 'the throttle was on while the page sent')
  timers.advance(200)
  assert.ok(speed() < quiet, `still on the throttle with nobody there: ${quiet} then ${speed()}`)
})

test('Tank Battle: a page that goes quiet stops turning', () => {
  let latest: any
  const { timers, stream } = start(tanksServer, [ANN, BOB], (data) => { latest = data })
  const ann = stream('ann')
  ann.set({ seq: 1, turn: 1, drive: 0, shots: 0 })
  timers.advance(TANK_COUNTDOWN_MS + 300)
  const before = latest.tanks[0].angle
  timers.advance(300)
  assert.notEqual(latest.tanks[0].angle, before, 'turning while the page sends')
  ann.stop()
  timers.advance(INPUT_STALE_MS + 100)
  const quiet = latest.tanks[0].angle
  timers.advance(500)
  assert.equal(latest.tanks[0].angle, quiet, 'turning with nobody there')
})

test('Robot Rumble: a page that goes quiet is not blocking, so a punch lands on it', () => {
  let latest: any
  const { run, timers, brackets, stream } = start(robotRumbleServer, [ANN, BOB], (data) => { latest = data })
  timers.advance(RUMBLE_BRACKET_MS + 20)
  const annSide = brackets.at(-1).bracket.rounds[0].slots[0].players.indexOf('ann')
  timers.advance(RUMBLE_COUNTDOWN_MS)
  const bob = stream('bob')
  bob.set({ seq: 1, block: true })
  timers.advance(20)
  run.receive('ann', 'attack', { n: 1, kind: 'jab' })
  timers.advance(ATTACKS.jab.total)
  assert.equal(latest.matches[0].robots[1 - annSide].blocks, 1, 'the jab was blocked while Bob was there')
  // Bob's tab goes to the background with block held. The next jab is not blocked.
  bob.stop()
  timers.advance(INPUT_STALE_MS + 100 + ROBOT_BLOCKED_STUN_MS)
  run.receive('ann', 'attack', { n: 2, kind: 'jab' })
  timers.advance(ATTACKS.jab.total + 50)
  assert.equal(latest.matches[0].robots[annSide].hits, 1, 'it landed')
  assert.equal(latest.matches[0].robots[1 - annSide].blocks, 1, 'and was not blocked')
})
