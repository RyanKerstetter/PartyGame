import assert from 'node:assert/strict'
import test from 'node:test'
import robotRumbleServer from '../apps/server/src/minigames/robot-rumble.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  applyBlock,
  ATTACKS,
  GUARD_DROP_MS,
  newRobot,
  resolveAttacks,
  ROBOT_BLOCKED_STUN_MS,
  ROBOT_JAB_STUN_MS,
  ROBOT_UPPERCUT_STUN_MS,
  RUMBLE_BRACKET_MS,
  RUMBLE_COUNTDOWN_MS,
  RUMBLE_HITS_TO_WIN,
  startAttack,
  type Robot,
} from '../packages/shared/src/minigames/robot-rumble.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

const robot = (extra: Partial<Robot> = {}): Robot => ({ ...newRobot(), ...extra })

test('a robot guards as its player holds, but not while it is stunned or attacking', () => {
  const free = robot()
  applyBlock(free, true, 0)
  assert.equal(free.blocking, true)
  const stunned = robot({ stunnedUntil: 500 })
  applyBlock(stunned, true, 100)
  assert.equal(stunned.blocking, false)
  const attacking = robot()
  startAttack(attacking, 'jab', 0)
  applyBlock(attacking, true, 50)
  assert.equal(attacking.blocking, false)
})

test('a jab hits a robot that is not blocking, and stops what it was doing', () => {
  const robots: [Robot, Robot] = [robot(), robot()]
  startAttack(robots[1], 'jab', 0)
  startAttack(robots[0], 'jab', 50)
  resolveAttacks(robots, ATTACKS.jab.windUp)
  assert.equal(robots[1].hits, 1, 'the first jab lands')
  assert.equal(robots[0].attack, null, 'and stops the other')
  assert.equal(robots[0].stunnedUntil, ATTACKS.jab.windUp + ROBOT_JAB_STUN_MS)
  resolveAttacks(robots, ATTACKS.jab.total)
  assert.equal(robots[1].attack, null, 'the jab is over once it has taken its time')
})

test('a jab into a block stuns the jabber for a second, long enough for the blocker to jab back', () => {
  const robots: [Robot, Robot] = [robot(), robot({ blocking: true })]
  startAttack(robots[0], 'jab', 0)
  assert.equal(resolveAttacks(robots, ATTACKS.jab.windUp)[0].result, 'blocked')
  assert.deepEqual([robots[0].hits, robots[1].blocks], [0, 1])
  assert.equal(robots[0].stunnedUntil, ATTACKS.jab.windUp + ROBOT_BLOCKED_STUN_MS)
  // The blocker lets go and jabs back: once its guard has dropped, the jab winds up and lands while the jabber is
  // still stunned.
  applyBlock(robots[1], false, ATTACKS.jab.windUp)
  const back = ATTACKS.jab.windUp + 50
  assert.ok(startAttack(robots[1], 'jab', back))
  assert.equal(startAttack(robots[0], 'jab', back), false, 'the stunned jabber cannot attack')
  const lands = robots[1].attack!.startedAt + ATTACKS.jab.windUp
  assert.ok(lands < robots[0].stunnedUntil)
  applyBlock(robots[0], true, lands)
  assert.equal(resolveAttacks(robots, lands)[0].result, 'hit', 'nor block')
})

test('an uppercut goes through a block', () => {
  const robots: [Robot, Robot] = [robot(), robot({ blocking: true })]
  startAttack(robots[0], 'uppercut', 0)
  assert.deepEqual(resolveAttacks(robots, ATTACKS.uppercut.windUp).map((exchange) => exchange.result), ['hit'])
  assert.deepEqual([robots[0].hits, robots[1].blocking], [1, false])
  assert.equal(robots[1].stunnedUntil, ATTACKS.uppercut.windUp + ROBOT_UPPERCUT_STUN_MS)
})

test('a jab that lands while an uppercut winds up stops it, however late it was thrown', () => {
  const robots: [Robot, Robot] = [robot(), robot()]
  startAttack(robots[0], 'uppercut', 0)
  startAttack(robots[1], 'jab', 50)
  assert.deepEqual(resolveAttacks(robots, 50 + ATTACKS.jab.windUp).map((exchange) => exchange.result), ['hit'])
  assert.equal(robots[0].attack, null, 'the uppercut is stopped')
  assert.deepEqual(resolveAttacks(robots, ATTACKS.uppercut.windUp), [])
  assert.ok(ATTACKS.uppercut.windUp - ATTACKS.jab.windUp < 100, 'but the jab has to be thrown within a moment of it')
})

test('dropping a guard takes a moment, so nobody blocking can see an uppercut coming and jab out of it', () => {
  const robots: [Robot, Robot] = [robot(), robot()]
  applyBlock(robots[1], true, 0)
  startAttack(robots[0], 'uppercut', 100)
  // The blocker jabs at the very same moment, without letting go first: it waits for the guard to drop.
  assert.ok(startAttack(robots[1], 'jab', 100))
  assert.equal(robots[1].attack?.startedAt, 100 + GUARD_DROP_MS)
  assert.ok(100 + GUARD_DROP_MS + ATTACKS.jab.windUp > 100 + ATTACKS.uppercut.windUp)
  assert.deepEqual(resolveAttacks(robots, 100 + ATTACKS.uppercut.windUp).map((exchange) => exchange.result), ['hit'])
  assert.equal(robots[0].hits, 1)
  assert.equal(robots[1].attack, null, 'and the jab never comes')
  // Letting go of block first is no quicker.
  const again: [Robot, Robot] = [robot(), robot()]
  applyBlock(again[1], true, 0)
  applyBlock(again[1], false, 100)
  startAttack(again[1], 'jab', 100)
  assert.equal(again[1].attack?.startedAt, 100 + GUARD_DROP_MS)
  // Not blocking at all, a jab winds up at once.
  const open = robot()
  startAttack(open, 'jab', 100)
  assert.equal(open.attack?.startedAt, 100)
})

test('two attacks that land at once both hit', () => {
  const robots: [Robot, Robot] = [robot(), robot()]
  startAttack(robots[0], 'jab', 0)
  startAttack(robots[1], 'jab', 0)
  assert.deepEqual(resolveAttacks(robots, ATTACKS.jab.windUp).map((exchange) => exchange.result), ['hit', 'hit'])
  assert.deepEqual([robots[0].hits, robots[1].hits], [1, 1])
})

test('a tournament of two: jab five times and win it', () => {
  const timers = new FakeTimers()
  const brackets: any[] = []
  const snapshots: any[] = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: robotRumbleServer,
    players: [{ id: 'ann', name: 'Ann', color: 0 }, { id: 'bob', name: 'Bob', color: 1 }],
    transport: {
      send: (playerId, _runId, type, data) => {
        if (type === 'bracket' && playerId === 'ann') brackets.push(data)
      },
      snapshot: (playerId, _runId, _time, data) => {
        if (playerId === 'ann') snapshots.push(data)
      },
    },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
  })
  run.markReady('ann')
  run.markReady('bob')
  run.start()
  timers.advance(RUMBLE_BRACKET_MS + 20)
  const annSide = brackets.at(-1).bracket.rounds[0].slots[0].players.indexOf('ann')
  timers.advance(RUMBLE_COUNTDOWN_MS)
  // Bob blocks once: Ann's first jab is blocked, and she is stunned.
  run.receive('bob', 'input', { seq: 1, block: true })
  timers.advance(20)
  run.receive('ann', 'attack', { n: 1, kind: 'jab' })
  timers.advance(ATTACKS.jab.total)
  assert.equal(snapshots.at(-1).matches[0].robots[1 - annSide].blocks, 1)
  run.receive('bob', 'input', { seq: 2, block: false })
  timers.advance(ROBOT_BLOCKED_STUN_MS)
  for (let jab = 2; jab <= RUMBLE_HITS_TO_WIN + 1; jab += 1) {
    run.receive('ann', 'attack', { n: jab, kind: 'jab' })
    timers.advance(ATTACKS.jab.total + 50)
  }
  const match = snapshots.at(-1).matches[0]
  assert.equal(match.robots[annSide].hits, RUMBLE_HITS_TO_WIN)
  assert.equal(match.winner, 'ann')
  timers.advance(5_000)
  assert.equal(brackets.at(-1).phase, 'done')
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.detail]), [['ann', 'Champion'], ['bob', 'Runner-up']])
})
