import assert from 'node:assert/strict'
import test from 'node:test'
import slingshotServer from '../apps/server/src/minigames/slingshot.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  advancePuck,
  bandY,
  clampToSide,
  launchVelocity,
  shotStray,
  sideOf,
  SLING_BRACKET_MS,
  SLING_COUNTDOWN_MS,
  SLING_HEIGHT,
  SLING_MAX_SPEED,
  SLING_MIDDLE,
  SLING_MIN_SPEED,
  SLING_POWER,
  SLING_PUCK_RADIUS,
  SLING_PUCKS_PER_SIDE,
  SLING_STRAY_DEGREES,
  SLING_STRAY_SPEED,
  SLING_WALL,
  SLING_WIDTH,
  stepPucks,
  type Puck,
} from '../packages/shared/src/minigames/slingshot.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

const CENTRE = SLING_WIDTH / 2
// The table runs up the screen: side 0 at the bottom shoots up (towards smaller y), side 1 at the top shoots down.

// ---------------------------------------------------------------------------- the table

test('a puck slows down and stops, and stays on the table', () => {
  const stopped = advancePuck({ x: 100, y: 700, vx: 500, vy: 0 }, 10_000)
  assert.deepEqual([stopped.vx, stopped.vy], [0, 0])
  assert.ok(stopped.x <= SLING_WIDTH - SLING_PUCK_RADIUS && stopped.x >= SLING_PUCK_RADIUS)
  const slow = advancePuck({ x: 100, y: 700, vx: 300, vy: 0 }, 10_000)
  assert.ok(slow.x > 300 && slow.x < 100 + 300 / 1.1, `stopped at ${slow.x}`)
})

test('the middle wall stops a puck, except through the gap, which a puck only just fits', () => {
  const blocked = advancePuck({ x: 100, y: 700, vx: 0, vy: -900 }, 3_000)
  assert.ok(blocked.y > SLING_MIDDLE, `bounced back to ${blocked.y}`)
  const through = advancePuck({ x: CENTRE, y: 700, vx: 0, vy: -900 }, 3_000)
  assert.ok(through.y < SLING_MIDDLE, `went through to ${through.y}`)
  const offCentre = advancePuck({ x: CENTRE + 20, y: 700, vx: 0, vy: -900 }, 3_000)
  assert.ok(offCentre.y > SLING_MIDDLE, 'a little off centre, it hits the side of the gap')
  // However fast it goes, and however far ahead it is worked out, it does not pass through the wall.
  for (const ms of [50, 1_500]) {
    const fast = advancePuck({ x: 60, y: 480, vx: 0, vy: -SLING_MAX_SPEED }, ms)
    assert.ok(fast.y > SLING_MIDDLE, `${ms} ms on`)
  }
})

test('a puck coming at a band from in front bounces off it', () => {
  const back = advancePuck({ x: 100, y: 600, vx: 0, vy: 900 }, 300)
  assert.ok(back.vy < 0 && back.y < bandY(0), 'the bottom band')
  const top = advancePuck({ x: 100, y: 300, vx: 0, vy: -900 }, 300)
  assert.ok(top.vy > 0 && top.y > bandY(1), 'the top band')
  const shot = advancePuck({ x: 100, y: bandY(0) + 30, vx: 0, vy: -600 }, 100)
  assert.ok(shot.vy < 0 && shot.y < bandY(0), 'but one shot from behind it goes out through it')
})

test('pucks bounce off each other, but go through a held one', () => {
  const pucks: Puck[] = [
    { x: 200, y: 700, vx: 0, vy: -400 },
    { x: 200, y: 640, vx: 0, vy: 0 },
  ]
  stepPucks(pucks, new Set(), 200)
  assert.ok(pucks[1].vy < 0 && pucks[0].vy > pucks[1].vy, 'the moving one passed its speed on')
  assert.ok(pucks[0].y - pucks[1].y >= SLING_PUCK_RADIUS * 2 - 1e-9)

  const held: Puck[] = [
    { x: 200, y: 700, vx: 0, vy: -400 },
    { x: 200, y: 640, vx: 0, vy: 0 },
  ]
  stepPucks(held, new Set([1]), 400)
  assert.deepEqual(held[1], { x: 200, y: 640, vx: 0, vy: 0 }, 'held still')
  assert.ok(held[0].y < 600, 'and passed through')
})

test('a puck pulled straight back shoots straight, harder the further it is pulled; one in front is put down', () => {
  const shallow = launchVelocity(0, CENTRE, bandY(0) + 20)
  const deep = launchVelocity(0, CENTRE, bandY(0) + 40)
  assert.ok(Math.abs(shallow.vx) < 1e-9 && shallow.vy < 0)
  assert.ok(Math.abs(shallow.vy + 20 * SLING_POWER) < 1e-9)
  assert.ok(Math.abs(deep.vy - 2 * shallow.vy) < 1e-9)
  assert.ok(Math.abs(launchVelocity(0, CENTRE, bandY(0) + 1).vy + SLING_MIN_SPEED) < 1e-9, 'barely pulled: slowly, but out past the band')
  assert.deepEqual(launchVelocity(0, CENTRE, bandY(0) - 50), { vx: 0, vy: 0 }, 'in front of the band: put down')
  const top = launchVelocity(1, CENTRE, bandY(1) - 20)
  assert.ok(Math.abs(top.vy + shallow.vy) < 1e-9, 'the top band shoots down')
  const angled = launchVelocity(0, 40, bandY(0) + 60)
  assert.ok(angled.vy < 0 && angled.vx > 0, 'pulled back near the left cushion, it goes up and right')
})

test('a shot strays a little: the same way for the same match, player and grab, and mostly by little', () => {
  assert.deepEqual(shotStray(1234, 0, 5), shotStray(1234, 0, 5))
  assert.notDeepEqual(shotStray(1234, 0, 5), shotStray(1234, 0, 6))
  assert.notDeepEqual(shotStray(1234, 0, 5), shotStray(1234, 1, 5))
  assert.notDeepEqual(shotStray(1234, 0, 5), shotStray(4321, 0, 5))
  const most = (SLING_STRAY_DEGREES * Math.PI) / 180
  let small = 0
  for (let grab = 1; grab <= 2_000; grab += 1) {
    const { angle, speed } = shotStray(99, 0, grab)
    assert.ok(Math.abs(angle) <= most && Math.abs(speed - 1) <= SLING_STRAY_SPEED)
    if (Math.abs(angle) < most / 2) small += 1
  }
  assert.ok(small > 1_400, `${small} of 2000 within half the most`)

  const straight = launchVelocity(0, CENTRE, bandY(0) + 30)
  const strayed = launchVelocity(0, CENTRE, bandY(0) + 30, { angle: 0.1, speed: 1.05 })
  assert.ok(Math.abs(Math.hypot(strayed.vx, strayed.vy) - 1.05 * Math.hypot(straight.vx, straight.vy)) < 1e-9)
  assert.ok(Math.abs(Math.atan2(strayed.vy, strayed.vx) - Math.atan2(straight.vy, straight.vx) - 0.1) < 1e-9)
  assert.deepEqual(launchVelocity(0, CENTRE, bandY(0) - 50, { angle: 0.1, speed: 1.05 }), { vx: 0, vy: 0 }, 'put down, not shot')
})

test('a held puck can be anywhere on its side, clear of the middle wall', () => {
  assert.deepEqual(clampToSide(0, 250, 100), { x: 250, y: SLING_MIDDLE + SLING_WALL / 2 + SLING_PUCK_RADIUS })
  assert.deepEqual(clampToSide(1, -40, 440), { x: SLING_PUCK_RADIUS, y: SLING_MIDDLE - SLING_WALL / 2 - SLING_PUCK_RADIUS })
  assert.deepEqual(clampToSide(1, 100, 400), { x: 100, y: 400 })
  assert.deepEqual(clampToSide(0, 250, 2_000), { x: 250, y: SLING_HEIGHT - SLING_PUCK_RADIUS })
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
  // Shoots a player's pucks up the middle at the gap, one at a time from the band, waiting for each to settle, until
  // their side is empty and they have won (a shot can stray off the edge of the gap and come back).
  const clearSide = (playerId: string, side: 0 | 1, slot = 0): void => {
    for (let attempt = 0; attempt < 30 && !match(slot).winner; attempt += 1) {
      const puck = match(slot).pucks.findIndex(([, y]: number[]) => sideOf(y) === side)
      if (puck !== -1) {
        grab += 1
        const y = side === 0 ? bandY(0) + 40 : bandY(1) - 40
        run.receive(playerId, 'shoot', { grab, puck, x: CENTRE, y, at: Math.round(timers.time) })
      }
      timers.advance(2_000)
    }
    assert.ok(match(slot).winner, `${playerId} cleared their side`)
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
  assert.ok(match(0).pucks.every(([, y]: number[]) => y < SLING_MIDDLE), "every puck on Bob's side")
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
  clearSide('ann', 0, 1)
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

test('only the player whose side a puck is on can move it, and only once play has started', () => {
  const { run, timers, match } = tournament()
  timers.advance(SLING_BRACKET_MS + 20)
  run.receive('ann', 'shoot', { grab: 1, puck: 0, x: CENTRE, y: bandY(0) + 40, at: 0 })
  timers.advance(SLING_COUNTDOWN_MS)
  assert.deepEqual(match(0).pucks[0], [SLING_WIDTH / 8, SLING_HEIGHT * 0.75, 0, 0], 'not during the countdown')
  run.receive('ann', 'shoot', { grab: 2, puck: 5, x: CENTRE, y: bandY(0) + 40, at: Math.round(timers.time) })
  timers.advance(50)
  assert.equal(match(0).ended[0], 2, 'turned down, and said so')
  assert.ok(match(0).pucks[5][1] < SLING_MIDDLE && match(0).pucks[5][3] === 0, "Bob's puck is untouched")
})

test('a held puck goes where it is dragged on its side, and is put down in front of the band without being shot', () => {
  const { run, timers, match } = tournament()
  timers.advance(TO_PLAY + 20)
  run.receive('ann', 'hold', { grab: 1, puck: 1, x: 250, y: 600 })
  timers.advance(40)
  assert.deepEqual(match(0).pucks[1], [250, 600, 0, 0])
  assert.deepEqual(match(0).held, [1, -1])
  run.receive('ann', 'hold', { grab: 1, puck: 1, x: 250, y: 100 })
  timers.advance(40)
  assert.equal(match(0).pucks[1][1], SLING_MIDDLE + SLING_WALL / 2 + SLING_PUCK_RADIUS, 'not past the middle wall')
  // Put down clear of the others, in front of the band.
  run.receive('ann', 'shoot', { grab: 1, puck: 1, x: 250, y: 560, at: Math.round(timers.time) })
  timers.advance(40)
  assert.deepEqual(match(0).pucks[1], [250, 560, 0, 0])
  assert.deepEqual(match(0).held, [-1, -1])
})

test('a shot strays as the match seed and the grab say, so the page that shot it can fly it the same way', () => {
  const { run, timers, match } = tournament()
  timers.advance(TO_PLAY + 20)
  const from = { x: CENTRE, y: bandY(0) + 30 }
  run.receive('ann', 'shoot', { grab: 7, puck: 0, ...from, at: Math.round(timers.time) })
  timers.advance(40)
  const { pucks, seed } = match(0)
  const stray = shotStray(seed, 0, 7)
  assert.ok(Math.abs(stray.angle) > 0.005, 'this one does stray')
  const expected = launchVelocity(0, from.x, from.y, stray)
  assert.ok(Math.abs(Math.atan2(pucks[0][3], pucks[0][2]) - Math.atan2(expected.vy, expected.vx)) < 0.005)
})

test('a late hold for a puck already shot changes nothing, and a shot is caught up to when it was let go', () => {
  const from = { x: CENTRE, y: bandY(0) + 30 }
  // The same shot in two matches (the same seed, so the same stray), one let go of 100 ms before it arrived.
  const [onTime, late] = [0, 100].map((before) => {
    const { run, timers, match } = tournament()
    timers.advance(TO_PLAY + 20)
    run.receive('ann', 'shoot', { grab: 1, puck: 0, ...from, at: Math.round(timers.time) - before })
    run.receive('ann', 'hold', { grab: 1, puck: 0, x: 20, y: 800 })
    timers.advance(40)
    return { puck: match(0).pucks[0], seed: match(0).seed }
  })
  assert.ok(late.puck[3] < 0, 'the late hold did not stop it')
  const shot = { ...from, ...launchVelocity(0, from.x, from.y, shotStray(late.seed, 0, 1)) }
  const [near, far] = [advancePuck(shot, 20), advancePuck(shot, 120)]
  const ahead = Math.hypot(far.x - near.x, far.y - near.y)
  const apart = Math.hypot(late.puck[0] - onTime.puck[0], late.puck[1] - onTime.puck[1])
  assert.ok(Math.abs(apart - ahead) < 3, `${apart} ahead, not ${ahead}`)
})

test('a player who leaves loses their match, and with one left it is over', () => {
  const { run, timers, finished } = tournament()
  timers.advance(TO_PLAY + 500)
  run.removePlayer('bob')
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place]), [['ann', 1]])
})
