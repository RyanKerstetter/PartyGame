import assert from 'node:assert/strict'
import test from 'node:test'
import slingshotServer from '../apps/server/src/minigames/slingshot.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  advancePuck,
  clampToPull,
  launchVelocity,
  SLING_BAND,
  SLING_BRACKET_MS,
  SLING_COUNTDOWN_MS,
  SLING_HEIGHT,
  SLING_MAX_SPEED,
  SLING_MIDDLE,
  SLING_POWER,
  SLING_PUCK_RADIUS,
  SLING_PUCKS_PER_SIDE,
  SLING_WIDTH,
  stepPucks,
  type Puck,
} from '../packages/shared/src/minigames/slingshot.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

const MID_Y = SLING_HEIGHT / 2

// ---------------------------------------------------------------------------- the table

test('a puck slows down and stops, and stays on the table', () => {
  const stopped = advancePuck({ x: 100, y: MID_Y, vx: 0, vy: 500 }, 10_000)
  assert.deepEqual([stopped.vx, stopped.vy], [0, 0])
  assert.ok(stopped.y <= SLING_HEIGHT - SLING_PUCK_RADIUS && stopped.y >= SLING_PUCK_RADIUS)
  const slow = advancePuck({ x: 100, y: 100, vx: 300, vy: 0 }, 10_000)
  assert.ok(slow.x > 300 && slow.x < 100 + 300 / 1.1, `stopped at ${slow.x}`)
})

test('the middle wall stops a puck, except through the gap', () => {
  const blocked = advancePuck({ x: 300, y: 100, vx: 900, vy: 0 }, 3_000)
  assert.ok(blocked.x < SLING_MIDDLE, `bounced back to ${blocked.x}`)
  const through = advancePuck({ x: 300, y: MID_Y, vx: 900, vy: 0 }, 3_000)
  assert.ok(through.x > SLING_MIDDLE, `went through to ${through.x}`)
  // However fast it goes, and however far ahead it is worked out, it does not pass through the wall.
  for (const ms of [50, 1_500]) {
    const fast = advancePuck({ x: 420, y: 60, vx: SLING_MAX_SPEED, vy: 0 }, ms)
    assert.ok(fast.x < SLING_MIDDLE, `${ms} ms on`)
  }
})

test('pucks bounce off each other, but go through a held one', () => {
  const pucks: Puck[] = [
    { x: 200, y: MID_Y, vx: 400, vy: 0 },
    { x: 260, y: MID_Y, vx: 0, vy: 0 },
  ]
  stepPucks(pucks, new Set(), 200)
  assert.ok(pucks[1].vx > 0 && pucks[0].vx < pucks[1].vx, 'the moving one passed its speed on')
  assert.ok(pucks[1].x - pucks[0].x >= SLING_PUCK_RADIUS * 2 - 1e-9)

  const held: Puck[] = [
    { x: 200, y: MID_Y, vx: 400, vy: 0 },
    { x: 260, y: MID_Y, vx: 0, vy: 0 },
  ]
  stepPucks(held, new Set([1]), 400)
  assert.deepEqual(held[1], { x: 260, y: MID_Y, vx: 0, vy: 0 }, 'held still')
  assert.ok(held[0].x > 300, 'and passed through')
})

test('a puck pulled straight back shoots straight, harder the further it is pulled', () => {
  const shallow = launchVelocity(0, SLING_BAND - 20, MID_Y)
  const deep = launchVelocity(0, SLING_BAND - 40, MID_Y)
  assert.ok(Math.abs(shallow.vy) < 1e-9 && shallow.vx > 0)
  assert.ok(Math.abs(shallow.vx - 20 * SLING_POWER) < 1e-9)
  assert.ok(Math.abs(deep.vx - 2 * shallow.vx) < 1e-9)
  assert.deepEqual(launchVelocity(0, SLING_BAND - 1, MID_Y), { vx: 0, vy: 0 }, 'barely pulled: put down')
  const right = launchVelocity(1, SLING_WIDTH - SLING_BAND + 20, MID_Y)
  assert.ok(Math.abs(right.vx + shallow.vx) < 1e-9, 'the right band shoots left')
  const angled = launchVelocity(0, SLING_BAND - 30, 100)
  assert.ok(angled.vx > 0 && angled.vy > 0, 'pulled towards the top, it goes down the table')
  assert.deepEqual(clampToPull(0, 400, -50), { x: SLING_BAND, y: SLING_PUCK_RADIUS }, 'held only behind the band')
})

// ---------------------------------------------------------------------------- a tournament on the server

const ANN = { id: 'ann', name: 'Ann', color: 0 }
const BOB = { id: 'bob', name: 'Bob', color: 1 }
const CARL = { id: 'carl', name: 'Carl', color: 2 }

function tournament(players = [ANN, BOB]) {
  const timers = new FakeTimers()
  const news: any[] = []
  const snapshots: any[] = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: slingshotServer,
    players,
    transport: {
      send: (playerId, _runId, type, data) => {
        if (playerId === players[0].id && type === 'bracket') news.push(data)
      },
      snapshot: (playerId, _runId, _serverTime, data) => {
        if (playerId === players[0].id) snapshots.push(data)
      },
    },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
    random: () => 0.5,
  })
  for (const player of players) run.markReady(player.id)
  run.start()
  let grab = 0
  const match = (slot: number) => snapshots.at(-1).matches.find((each: { slot: number }) => each.slot === slot)
  // Shoots every one of a player's pucks straight through the gap, waiting for each to settle.
  const clearSide = (playerId: string, side: 0 | 1): void => {
    for (let index = 0; index < SLING_PUCKS_PER_SIDE; index += 1) {
      grab += 1
      const x = side === 0 ? SLING_BAND - 30 : SLING_WIDTH - SLING_BAND + 30
      run.receive(playerId, 'shoot', { grab, puck: side * SLING_PUCKS_PER_SIDE + index, x, y: MID_Y, at: Math.round(timers.time) })
      timers.advance(2_000)
    }
  }
  return { run, timers, news, finished, match, clearSide }
}

const TO_PLAY = SLING_BRACKET_MS + SLING_COUNTDOWN_MS

test('two players: the bracket, then the match, which whoever clears their side first wins', () => {
  const { timers, news, finished, match, clearSide } = tournament()
  assert.equal(news.at(-1).phase, 'bracket')
  assert.deepEqual(news.at(-1).bracket.rounds[0].slots[0].players, ['ann', 'bob'])
  timers.advance(SLING_BRACKET_MS + 20)
  assert.equal(news.at(-1).phase, 'playing')
  assert.equal(news.at(-1).playFrom, SLING_BRACKET_MS + SLING_COUNTDOWN_MS)
  timers.advance(SLING_COUNTDOWN_MS)
  clearSide('ann', 0)
  assert.equal(match(0).winner, 'ann')
  assert.ok(match(0).pucks.every(([x]: number[]) => x > SLING_MIDDLE), 'every puck on Bob\'s side')
  timers.advance(5_000)
  assert.equal(news.at(-1).phase, 'done')
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place, standing.detail]), [
    ['ann', 1, 'Champion'],
    ['bob', 2, 'Runner-up'],
  ])
})

test('three players: one has a bye and plays the winner in the final', () => {
  const { timers, news, finished, clearSide } = tournament([ANN, BOB, CARL])
  const first = news.at(-1).bracket.rounds[0].slots
  assert.deepEqual(first.map((slot: { players: string[] }) => slot.players), [['carl'], ['ann', 'bob']], 'Carl has the bye')
  timers.advance(TO_PLAY + 20)
  clearSide('ann', 0)
  timers.advance(SLING_BRACKET_MS)
  const final = news.at(-1).bracket.rounds[1].slots
  assert.deepEqual(final.map((slot: { players: string[] }) => slot.players), [['carl', 'ann']])
  timers.advance(SLING_BRACKET_MS + SLING_COUNTDOWN_MS)
  clearSide('carl', 0)
  timers.advance(5_000)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place, standing.detail]), [
    ['carl', 1, 'Champion'],
    ['ann', 2, 'Runner-up'],
    ['bob', 3, 'Out in round 1'],
  ])
})

test('only the player whose side a puck is on can shoot it, and only once play has started', () => {
  const { run, timers, match } = tournament()
  timers.advance(SLING_BRACKET_MS + 20)
  run.receive('ann', 'shoot', { grab: 1, puck: 0, x: 20, y: MID_Y, at: 0 })
  timers.advance(SLING_COUNTDOWN_MS)
  const start = match(0).pucks[0]
  assert.equal(start[0], Math.round(SLING_MIDDLE * 0.55 * 10) / 10, 'not during the countdown')
  run.receive('ann', 'shoot', { grab: 2, puck: 5, x: 20, y: MID_Y, at: Math.round(timers.time) })
  timers.advance(50)
  assert.equal(match(0).ended[0], 2, 'turned down, and said so')
  assert.ok(match(0).pucks[5][0] > SLING_MIDDLE && match(0).pucks[5][2] === 0, 'Bob\'s puck is untouched')
})

test('a late hold for a puck already shot changes nothing, and a shot is caught up to when it was let go', () => {
  const { run, timers, match } = tournament()
  timers.advance(TO_PLAY + 20)
  const now = Math.round(timers.time)
  // Two pucks shot the same way, one let go of 100 ms before it arrived.
  run.receive('ann', 'shoot', { grab: 1, puck: 0, x: SLING_BAND - 30, y: MID_Y, at: now - 100 })
  run.receive('ann', 'shoot', { grab: 2, puck: 3, x: SLING_BAND - 30, y: MID_Y, at: now })
  run.receive('ann', 'hold', { grab: 1, puck: 0, x: 20, y: 20 })
  timers.advance(40)
  const [late, onTime] = [match(0).pucks[0], match(0).pucks[3]]
  assert.ok(late[2] > 0, 'the late hold did not stop it')
  // At 690 a second and slowing, 100 ms is 62 to 66 units, depending on how far into the flight it is measured.
  const shot = { x: SLING_BAND - 30, y: MID_Y, ...launchVelocity(0, SLING_BAND - 30, MID_Y) }
  const ahead = advancePuck(shot, 120).x - advancePuck(shot, 20).x
  assert.ok(Math.abs(late[0] - onTime[0] - ahead) < 3, `${late[0] - onTime[0]} ahead, not ${ahead}`)
})

test('a player who leaves loses their match, and with one left it is over', () => {
  const { run, timers, finished } = tournament()
  timers.advance(TO_PLAY + 500)
  run.removePlayer('bob')
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place]), [['ann', 1]])
})
