import assert from 'node:assert/strict'
import test from 'node:test'
import tanksServer from '../apps/server/src/minigames/tanks.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  rankTanks,
  SHELL_RADIUS,
  SHELL_SPEED,
  stepShell,
  stepTank,
  TANK_COUNTDOWN_MS,
  TANK_HEIGHT,
  TANK_HP,
  TANK_RADIUS,
  TANK_RELOAD_MS,
  TANK_SPEED,
  TANK_TURN_RATE,
  TANK_WALLS,
  TANK_WIDTH,
  tankSpawns,
} from '../packages/shared/src/minigames/tanks.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

const insideWall = (x: number, y: number, radius: number): boolean => TANK_WALLS.some((wall) =>
  x > wall.left - radius && x < wall.right + radius && y > wall.top - radius && y < wall.bottom + radius)

test('everyone starts round the edge, well clear of the walls and each other, facing the middle', () => {
  for (let count = 2; count <= 8; count += 1) {
    const spawns = tankSpawns(count)
    for (const spawn of spawns) {
      assert.ok(!insideWall(spawn.x, spawn.y, TANK_RADIUS + 15), `${count}: ${JSON.stringify(spawn)} is near a wall`)
      assert.ok(spawn.x >= TANK_RADIUS + 15 && spawn.x <= TANK_WIDTH - TANK_RADIUS - 15, `${count}: off the edge`)
      assert.ok(spawn.y >= TANK_RADIUS + 15 && spawn.y <= TANK_HEIGHT - TANK_RADIUS - 15, `${count}: off the edge`)
      for (const other of spawns) {
        if (other !== spawn) assert.ok(Math.hypot(other.x - spawn.x, other.y - spawn.y) > TANK_RADIUS * 6)
      }
      const toMiddle = Math.atan2(TANK_HEIGHT / 2 - spawn.y, TANK_WIDTH / 2 - spawn.x)
      assert.ok(Math.abs(Math.atan2(Math.sin(toMiddle - spawn.angle), Math.cos(toMiddle - spawn.angle))) < 1e-9)
    }
  }
  const [left, right] = tankSpawns(2)
  assert.deepEqual([left.x + right.x, left.y + right.y], [TANK_WIDTH, TANK_HEIGHT], 'two start opposite each other')
})

test('a tank turns on the spot, drives the way it faces, and stops at walls', () => {
  const turned = stepTank({ x: 300, y: 300, angle: 0 }, { turn: 1, drive: 0 }, 500)
  assert.deepEqual([turned.x, turned.y], [300, 300])
  assert.ok(Math.abs(turned.angle - TANK_TURN_RATE / 2) < 1e-9)
  const driven = stepTank({ x: 300, y: 220, angle: 0 }, { turn: 0, drive: 1 }, 400)
  assert.ok(Math.abs(driven.x - (300 + TANK_SPEED * 0.4)) < 1e-9 && driven.y === 220)
  // Driving into the middle block for a long time: it ends up against it, not in it.
  const blocked = stepTank({ x: 380, y: 320, angle: 0 }, { turn: 0, drive: 1 }, 5_000)
  assert.ok(Math.abs(blocked.x - (430 - TANK_RADIUS)) < 1e-6, `stopped at ${blocked.x}`)
  const edge = stepTank({ x: 60, y: 600, angle: Math.PI / 2 }, { turn: 0, drive: 1 }, 5_000)
  assert.ok(Math.abs(edge.y - (TANK_HEIGHT - TANK_RADIUS)) < 1e-6)
})

test('a shell flies straight and bounces off a wall, counting it', () => {
  const flying = stepShell({ x: 300, y: 200, vx: SHELL_SPEED, vy: 0, bounces: 0 }, 100)
  assert.ok(Math.abs(flying.x - (300 + SHELL_SPEED / 10)) < 1e-6 && flying.bounces === 0)
  // At the middle block's left side (x 430) it comes back.
  const back = stepShell({ x: 400, y: 320, vx: SHELL_SPEED, vy: 0, bounces: 0 }, 200)
  assert.equal(back.bounces, 1)
  assert.ok(back.vx < 0 && back.x < 430 - SHELL_RADIUS)
})

test('the last tank standing wins; at the end of time, more hits left ranks higher', () => {
  const standings = rankTanks([
    { playerId: 'first-out', destroyedAt: 10_000, hp: 0 },
    { playerId: 'winner', destroyedAt: null, hp: 1 },
    { playerId: 'second-out', destroyedAt: 20_000, hp: 0 },
  ])
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place]), [['winner', 1], ['second-out', 2], ['first-out', 3]])
  assert.equal(standings[0].detail, 'Last tank standing')
  const timeUp = rankTanks([{ playerId: 'a', destroyedAt: null, hp: 1 }, { playerId: 'b', destroyedAt: null, hp: 3 }])
  assert.deepEqual(timeUp.map((standing) => standing.playerId), ['b', 'a'])
})

test('a shell bounced back hits its own tank, and three hits destroy it: the other tank wins', () => {
  const timers = new FakeTimers()
  const snapshots: any[] = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: tanksServer,
    players: [{ id: 'ann', name: 'Ann', color: 0 }, { id: 'bob', name: 'Bob', color: 1 }],
    transport: { send: () => {}, snapshot: (playerId, _runId, _time, data) => {
      if (playerId === 'ann') snapshots.push(data)
    } },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
  })
  run.markReady('ann')
  run.markReady('bob')
  run.start()
  // Two players start left and right, each facing a wall a little way in front: a shot comes straight back.
  const ann = tankSpawns(2)[0]
  assert.ok(insideWall(ann.x + 100, ann.y, 0), 'there is a wall in front of Ann')
  timers.advance(TANK_COUNTDOWN_MS + 100)
  for (let shot = 1; shot <= TANK_HP; shot += 1) {
    run.receive('ann', 'input', { seq: shot, turn: 0, drive: 0, shots: shot })
    timers.advance(TANK_RELOAD_MS + 600)
    assert.equal(snapshots.at(-1).tanks[0].hp, TANK_HP - shot, `after shot ${shot}`)
  }
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place]), [['bob', 1], ['ann', 2]])
})

test('a press while the gun reloads does nothing, then or later: it is not kept until the gun is ready', () => {
  const timers = new FakeTimers()
  const snapshots: any[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: tanksServer,
    players: [{ id: 'ann', name: 'Ann', color: 0 }, { id: 'bob', name: 'Bob', color: 1 }],
    transport: { send: () => {}, snapshot: (playerId, _runId, _time, data) => {
      if (playerId === 'ann') snapshots.push(data)
    } },
    onFinish: () => {},
    onError: (error) => { throw error },
    timers,
  })
  run.markReady('ann')
  run.markReady('bob')
  run.start()
  timers.advance(TANK_COUNTDOWN_MS + 100)
  const bobHp = (): number => snapshots.at(-1).tanks[1].hp
  // Bob faces a wall, so every shell he fires comes back at him: each shot costs him a hit.
  run.receive('bob', 'input', { seq: 1, turn: 0, drive: 0, shots: 1 })
  timers.advance(50)
  assert.equal(snapshots.at(-1).shells.length, 1, 'fired at once')
  // The same input again (it is a stream): no second shot.
  run.receive('bob', 'input', { seq: 1, turn: 0, drive: 0, shots: 1 })
  // A press while the gun reloads.
  timers.advance(150)
  run.receive('bob', 'input', { seq: 1, turn: 0, drive: 0, shots: 2 })
  timers.advance(1_500)
  assert.equal(bobHp(), TANK_HP - 1, 'only the first shot was fired')
  run.receive('bob', 'input', { seq: 1, turn: 0, drive: 0, shots: 3 })
  timers.advance(50)
  assert.equal(snapshots.at(-1).shells.length, 1, 'once reloaded, a press fires')
  assert.ok(TANK_RELOAD_MS < 1_500)
})
