import assert from 'node:assert/strict'
import test from 'node:test'
import coinRushServer from '../apps/server/src/minigames/coin-rush.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  COIN_RUSH_ACCEL,
  COIN_RUSH_BOUNCE,
  COIN_RUSH_COIN_RADIUS,
  COIN_RUSH_COUNTDOWN_MS,
  COIN_RUSH_DURATION_MS,
  COIN_RUSH_FRICTION,
  COIN_RUSH_HEIGHT,
  COIN_RUSH_MAX_SPEED,
  COIN_RUSH_PLAYER_RADIUS,
  COIN_RUSH_TOP_SPEED,
  COIN_RUSH_WALL_BOUNCE,
  COIN_RUSH_WIDTH,
  collide,
  rankCoins,
  startPositions,
  stepPlayer,
  touchesCoin,
  type Body,
} from '../packages/shared/src/minigames/coin-rush.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers, streamInput } from './fixtures.ts'

const near = (actual: number, expected: number, within = 1e-6): void => assert.ok(Math.abs(actual - expected) <= within, `${actual} is not ${expected}`)
const body = (x: number, y: number, vx = 0, vy = 0): Body => ({ x, y, vx, vy })
const speedOf = (each: Body): number => Math.hypot(each.vx, each.vy)

// ---------------------------------------------------------------------------- the ice

test('a player on ice speeds up slowly, and tops out at ACCEL / FRICTION', () => {
  assert.equal(COIN_RUSH_TOP_SPEED, COIN_RUSH_ACCEL / COIN_RUSH_FRICTION)
  const right = { x: 1, y: 0 }
  let player = body(100, 240)
  // A tenth of a second in, they have hardly got going: slower than the push would make them (no ice).
  player = stepPlayer(player, right, 100)
  assert.ok(player.vx > 0 && player.vx < COIN_RUSH_ACCEL * 0.1 + 1e-9, `${player.vx}`)
  // A second in, well short of the top; much later, at it.
  player = stepPlayer(player, right, 900)
  assert.ok(player.vx < COIN_RUSH_TOP_SPEED * 0.65, `${player.vx}`)
  player = stepPlayer(body(100, 240), right, 20_000)
  assert.ok(Math.abs(player.vx - COIN_RUSH_TOP_SPEED) < 1e-6 || player.x >= COIN_RUSH_WIDTH - COIN_RUSH_PLAYER_RADIUS)
  // Pushing two ways at once is no faster than pushing one.
  const diagonal = stepPlayer(body(300, 200), { x: 1, y: 1 }, 30_000)
  assert.ok(speedOf(diagonal) <= COIN_RUSH_TOP_SPEED + 1e-6)
})

test('a step is the same however it is cut up, so the page and the server agree on where a player is', () => {
  const start = body(200, 150, 90, -40)
  const push = { x: 0.6, y: -0.8 }
  const whole = stepPlayer(start, push, 400)
  let pieces = start
  for (let step = 0; step < 8; step += 1) pieces = stepPlayer(pieces, push, 50)
  near(pieces.x, whole.x, 1e-9)
  near(pieces.y, whole.y, 1e-9)
  near(pieces.vx, whole.vx, 1e-9)
  near(pieces.vy, whole.vy, 1e-9)
})

test('on letting go a player slides on, slowing a little at a time, and pushing back stops them sooner', () => {
  const going = body(100, 240, 300, 0)
  const coasting = stepPlayer(going, { x: 0, y: 0 }, 1_000)
  near(coasting.vx, 300 * Math.exp(-COIN_RUSH_FRICTION), 1e-9)
  near(coasting.x, 100 + (300 * (1 - Math.exp(-COIN_RUSH_FRICTION))) / COIN_RUSH_FRICTION, 1e-9)
  assert.ok(coasting.vx > 100 && coasting.x - going.x > 150, 'a second after letting go they have hardly slowed or stopped')
  const braking = stepPlayer(going, { x: -1, y: 0 }, 1_000)
  assert.ok(braking.vx < coasting.vx, 'pushing the other way slows them faster')
  // Turning is slow too: still going right some way into a push to the left.
  assert.ok(stepPlayer(going, { x: -1, y: 0 }, 300).vx > 0)
})

test('a player never leaves the arena, and bounces off its walls, though a slow one just stops', () => {
  const corner = stepPlayer(body(30, 30), { x: -1, y: -1 }, 10_000)
  assert.deepEqual([corner.x, corner.y], [COIN_RUSH_PLAYER_RADIUS, COIN_RUSH_PLAYER_RADIUS])
  const far = stepPlayer(body(30, 30), { x: 1, y: 1 }, 60_000)
  assert.ok(far.x <= COIN_RUSH_WIDTH - COIN_RUSH_PLAYER_RADIUS && far.y <= COIN_RUSH_HEIGHT - COIN_RUSH_PLAYER_RADIUS)
  // Hitting the left wall at 300 a second: sent back at a bit over half of it.
  const hard = stepPlayer(body(COIN_RUSH_PLAYER_RADIUS + 5, 240, -300, 0), { x: 0, y: 0 }, 100)
  assert.equal(hard.x, COIN_RUSH_PLAYER_RADIUS)
  assert.ok(hard.vx > 0 && hard.vx < 300 * COIN_RUSH_WALL_BOUNCE + 1e-9, `${hard.vx}`)
  assert.equal(hard.y, 240, 'along the wall they are not slowed by it')
  // Hitting the bottom wall.
  const bottom = stepPlayer(body(400, COIN_RUSH_HEIGHT - COIN_RUSH_PLAYER_RADIUS - 2, 0, 400), { x: 0, y: 0 }, 100)
  assert.equal(bottom.y, COIN_RUSH_HEIGHT - COIN_RUSH_PLAYER_RADIUS)
  assert.ok(bottom.vy < 0)
  // A slow one against a wall does not shiver on it.
  assert.equal(stepPlayer(body(COIN_RUSH_PLAYER_RADIUS, 240, -10, 0), { x: 0, y: 0 }, 50).vx, 0)
})

// ---------------------------------------------------------------------------- bumping

test('players that run into each other bounce: the speed along the line between them is swapped, less a little', () => {
  // Head on at the same speed: each goes back the way they came at 0.9 of it.
  const [left, right] = collide(body(100, 100, 200, 0), body(130, 100, -200, 0))
  near(left.vx, -200 * COIN_RUSH_BOUNCE, 1e-9)
  near(right.vx, 200 * COIN_RUSH_BOUNCE, 1e-9)
  near(right.x - left.x, COIN_RUSH_PLAYER_RADIUS * 2, 1e-9)
  assert.equal(left.y, 100)
  // One into a still one: the still one takes nearly all of it, as with billiard balls.
  const [mover, still] = collide(body(100, 100, 300, 0), body(130, 100))
  near(still.vx, (300 * (1 + COIN_RUSH_BOUNCE)) / 2, 1e-9)
  near(mover.vx, (300 * (1 - COIN_RUSH_BOUNCE)) / 2, 1e-9)
  assert.ok(still.vx > 250 && Math.abs(mover.vx) < 30)
  // What one gains the other loses (they weigh the same), however they hit.
  for (const [a, b] of [
    [body(100, 100, 120, 80), body(120, 118, -60, -140)],
    [body(300, 300, -150, 20), body(310, 290, 40, 220)],
    [body(500, 200, 0, 0), body(515, 215, -90, -90)],
  ] as const) {
    const [first, second] = collide(a, b)
    near(first.vx + second.vx, a.vx + b.vx, 1e-9)
    near(first.vy + second.vy, a.vy + b.vy, 1e-9)
    assert.ok(Math.hypot(second.x - first.x, second.y - first.y) >= COIN_RUSH_PLAYER_RADIUS * 2 - 1e-9, 'and they are no longer overlapping')
  }
})

test('a glancing knock changes only the speed along the line between them', () => {
  // The second is straight above the first, so the line is up and down: going sideways is not touched.
  const [first, second] = collide(body(200, 100, 300, 100), body(200, 130, 0, 0))
  assert.equal(first.vx, 300)
  assert.equal(second.vx, 0)
  near(second.vy, (100 * (1 + COIN_RUSH_BOUNCE)) / 2, 1e-9)
  near(first.vy, (100 * (1 - COIN_RUSH_BOUNCE)) / 2, 1e-9)
})

test('players moving apart, or not touching, are left alone, and overlapping ones are pushed apart whatever their speed', () => {
  const far = [body(100, 100, 50, 0), body(300, 100, -50, 0)] as const
  const same = collide(far[0], far[1])
  assert.equal(same[0], far[0])
  assert.equal(same[1], far[1])
  // Overlapping but already moving apart: no bounce, but not left overlapping.
  const [a, b] = collide(body(100, 100, -80, 0), body(120, 100, 80, 0))
  assert.equal(a.vx, -80)
  assert.equal(b.vx, 80)
  near(b.x - a.x, COIN_RUSH_PLAYER_RADIUS * 2, 1e-9)
  // Exactly on top of each other, there is a way to be apart, and no NaN.
  const [on, top] = collide(body(300, 300, 10, 0), body(300, 300, -10, 0))
  assert.ok(Number.isFinite(on.x) && Number.isFinite(top.x) && Number.isFinite(on.vx) && Number.isFinite(top.vx))
  assert.ok(Math.hypot(top.x - on.x, top.y - on.y) >= COIN_RUSH_PLAYER_RADIUS * 2 - 1e-9)
  // Pushed apart against a wall, neither is pushed out of the arena.
  const [wall, next] = collide(body(COIN_RUSH_PLAYER_RADIUS, 100, -50, 0), body(COIN_RUSH_PLAYER_RADIUS + 20, 100, -200, 0))
  assert.ok(wall.x >= COIN_RUSH_PLAYER_RADIUS && next.x >= COIN_RUSH_PLAYER_RADIUS)
})

test('nobody is knocked faster than the most there is', () => {
  const [a, b] = collide(body(100, 100, 600, 0), body(130, 100, -600, 0))
  assert.ok(speedOf(a) <= COIN_RUSH_MAX_SPEED + 1e-9 && speedOf(b) <= COIN_RUSH_MAX_SPEED + 1e-9)
})

// ---------------------------------------------------------------------------- the rest

test('everyone starts inside the arena, apart', () => {
  const starts = startPositions(8)
  for (const start of starts) assert.ok(start.x > 0 && start.x < COIN_RUSH_WIDTH && start.y > 0 && start.y < COIN_RUSH_HEIGHT)
  for (let a = 0; a < starts.length; a += 1) {
    for (let b = a + 1; b < starts.length; b += 1) {
      assert.ok(Math.hypot(starts[a].x - starts[b].x, starts[a].y - starts[b].y) > COIN_RUSH_PLAYER_RADIUS * 2)
    }
  }
})

test('a coin is picked up when the player touches it, and most coins wins', () => {
  const reach = COIN_RUSH_PLAYER_RADIUS + COIN_RUSH_COIN_RADIUS
  assert.equal(touchesCoin({ x: 0, y: 0 }, { x: reach - 1, y: 0 }), true)
  assert.equal(touchesCoin({ x: 0, y: 0 }, { x: reach + 1, y: 0 }), false)
  assert.deepEqual(rankCoins([{ playerId: 'a', score: 2 }, { playerId: 'b', score: 5 }]).map((standing) => standing.playerId), ['b', 'a'])
})

// ---------------------------------------------------------------------------- the server half

function play(playerIds = ['ann']) {
  const timers = new FakeTimers()
  const snapshots: Array<{ serverTime: number; data: any }> = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: coinRushServer,
    players: playerIds.map((id, color) => ({ id, name: id, color })),
    transport: { send: () => {}, snapshot: (playerId, _runId, serverTime, data) => {
      if (playerId === playerIds[0]) snapshots.push({ serverTime, data })
    } },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
    // Every coin in the middle, out of the way of a player who is alone.
    random: () => 0.5,
  })
  for (const id of playerIds) run.markReady(id)
  run.start()
  const player = (id = playerIds[0]) => snapshots.at(-1)!.data.players.find((each: { id: string }) => each.id === id)
  // A page streams its player's input every frame, as the real ones do.
  const stream = (id: string) => streamInput(timers, (data) => run.receive(id, 'input', data))
  return { run, timers, snapshots, finished, player, stream }
}

test('the server slides a player on the ice by their newest input, only once the countdown is over, and says how fast they go', () => {
  const { run, stream, timers, snapshots, player } = play()
  const start = startPositions(1)[0]
  const ann = stream('ann')
  ann.set({ seq: 1, x: 1, y: 0 })
  timers.advance(COIN_RUSH_COUNTDOWN_MS - 100)
  assert.equal(player().x, start.x, 'not during the countdown')
  timers.advance(600)
  const played = (snapshots.at(-1)!.serverTime - COIN_RUSH_COUNTDOWN_MS) / 1000
  // From rest with the push on: the speed the ice allows, and how far it took.
  const left = Math.exp(-COIN_RUSH_FRICTION * played)
  assert.ok(Math.abs(player().vx - COIN_RUSH_TOP_SPEED * (1 - left)) < 0.05, `vx ${player().vx} after ${played} s`)
  assert.ok(Math.abs(player().x - (start.x + COIN_RUSH_TOP_SPEED * (played - (1 - left) / COIN_RUSH_FRICTION))) < 0.05, `x ${player().x} after ${played} s`)
  assert.equal(player().vy, 0)
  assert.equal(player().seq, 1)
  assert.ok(Math.abs(player().ms - played * 1000) <= 0.5)

  // A stream sends the same input over and over, and an old one can arrive late: neither changes anything.
  run.receive('ann', 'input', { seq: 1, x: -1, y: 0 })
  run.receive('ann', 'input', { seq: 0, x: 0, y: 1 })
  const x = player().x
  timers.advance(100)
  assert.ok(player().x > x && player().y === start.y, 'still going right')

  // Letting go does not stop them: they slide on, slowing.
  ann.set({ seq: 2, x: 0, y: 0 })
  timers.advance(100)
  assert.equal(player().seq, 2)
  const slowing = player().vx
  const sliding = player().x
  assert.ok(slowing > 20)
  timers.advance(300)
  assert.ok(player().x > sliding + 20, 'still gliding')
  assert.ok(player().vx < slowing && player().vx > slowing * 0.6, `${player().vx} is a little slower than ${slowing}`)
})

test('it ends on the first tick at the end, with exactly the play time played', () => {
  const { stream, timers, finished, player } = play()
  stream('ann').set({ seq: 1, x: 0, y: 1 })
  const endsAt = COIN_RUSH_COUNTDOWN_MS + COIN_RUSH_DURATION_MS
  timers.advance(endsAt - 10)
  assert.equal(finished.length, 0)
  timers.advance(20)
  assert.equal(finished.length, 1)
  assert.equal(player().ms, COIN_RUSH_DURATION_MS, 'the last snapshot has all of it')
})

test('two players who slide into each other bounce off, and are never left overlapping', () => {
  const { stream, timers, snapshots, player } = play(['ann', 'bob'])
  // Ann starts at the top of the arena and Bob at the bottom, in line: they push at each other.
  stream('ann').set({ seq: 1, x: 0, y: 1 })
  stream('bob').set({ seq: 1, x: 0, y: -1 })
  timers.advance(COIN_RUSH_COUNTDOWN_MS)
  let closest = Infinity
  let bounced = false
  let goingDown = false
  for (let step = 0; step < 150; step += 1) {
    timers.advance(20)
    const ann = player('ann')
    const bob = player('bob')
    closest = Math.min(closest, Math.hypot(ann.x - bob.x, ann.y - bob.y))
    if (ann.vy > 40) goingDown = true
    if (goingDown && ann.vy < -40) bounced = true
  }
  assert.ok(bounced, 'Ann, pushing down at Bob, was thrown back')
  assert.ok(closest >= COIN_RUSH_PLAYER_RADIUS * 2 - 0.05, `they came within ${closest}`)
  assert.ok(snapshots.length > 0)
})
