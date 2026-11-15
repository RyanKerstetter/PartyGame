import assert from 'node:assert/strict'
import test from 'node:test'
import crossfireServer from '../apps/server/src/minigames/crossfire.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  arenaRadius,
  beamEnd,
  beamTouches,
  beamWidth,
  clampSpot,
  CROSSFIRE_AIM_MS,
  CROSSFIRE_BEAM_BASE,
  CROSSFIRE_BEAM_MAX,
  CROSSFIRE_CENTER,
  CROSSFIRE_FIRE_MS,
  CROSSFIRE_INTRO_MS,
  CROSSFIRE_MAX_TURNS,
  CROSSFIRE_MIN_RADIUS,
  CROSSFIRE_MOVE_MS,
  CROSSFIRE_PAUSE_MS,
  CROSSFIRE_PLAYER_RADIUS,
  CROSSFIRE_RADIUS,
  CROSSFIRE_MIN_REACH,
  CROSSFIRE_REACH,
  CROSSFIRE_REACH_SHRINK,
  CROSSFIRE_REVEAL_MS,
  CROSSFIRE_SHRINK,
  CROSSFIRE_SLACK_MS,
  crossfireReach,
  crossfireStarts,
  distanceToBeam,
  keepInside,
  rankCrossfire,
  runTurn,
  standRadius,
  type Point,
  type TurnPlayer,
} from '../packages/shared/src/minigames/crossfire.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

const STAND = CROSSFIRE_RADIUS - CROSSFIRE_PLAYER_RADIUS
const middleDistance = (point: Point): number => Math.hypot(point.x - CROSSFIRE_CENTER, point.y - CROSSFIRE_CENTER)

test('the first turn a player can stand anywhere on the arena, and after that only so far from where they are', () => {
  assert.equal(crossfireReach(1), null)
  assert.equal(crossfireReach(2), CROSSFIRE_REACH)
  // The first turn: anywhere on it is as asked, and past the edge is brought back to where a disc just fits.
  assert.deepEqual(clampSpot(null, { x: 120, y: 500 }, null), { x: 120, y: 500 })
  const edge = clampSpot(null, { x: 5_000, y: CROSSFIRE_CENTER }, null)
  assert.ok(Math.abs(middleDistance(edge) - STAND) < 1e-9 && edge.y === CROSSFIRE_CENTER)
  // Later: as asked if near enough...
  const here = { x: 300, y: 300 }
  assert.deepEqual(clampSpot(here, { x: 350, y: 300 }, CROSSFIRE_REACH), { x: 350, y: 300 })
  assert.deepEqual(clampSpot(here, here, CROSSFIRE_REACH), here)
  // ...and if not, as far as it goes along the way to it.
  const far = clampSpot(here, { x: 300 + 900, y: 300 }, CROSSFIRE_REACH)
  assert.ok(Math.abs(far.x - (300 + CROSSFIRE_REACH)) < 1e-9 && far.y === 300, `${far.x}, ${far.y}`)
  const diagonal = clampSpot(here, { x: 300 - 400, y: 300 - 300 }, CROSSFIRE_REACH)
  assert.ok(Math.abs(Math.hypot(diagonal.x - here.x, diagonal.y - here.y) - CROSSFIRE_REACH) < 1e-9)
  assert.ok(diagonal.x < here.x && diagonal.y < here.y + 1e-9, 'and the way they asked')
})

test('how far a player can move gets less every turn, to a limit', () => {
  assert.equal(crossfireReach(2), CROSSFIRE_REACH)
  assert.equal(crossfireReach(3), CROSSFIRE_REACH - CROSSFIRE_REACH_SHRINK)
  for (let turn = 3; turn <= CROSSFIRE_MAX_TURNS; turn += 1) assert.ok(crossfireReach(turn)! <= crossfireReach(turn - 1)!, `turn ${turn}`)
  assert.ok(crossfireReach(8)! < crossfireReach(3)!, 'it keeps getting less')
  assert.equal(crossfireReach(1_000), CROSSFIRE_MIN_REACH)
  assert.equal(crossfireReach(CROSSFIRE_MAX_TURNS), CROSSFIRE_MIN_REACH, 'by the last turn it is as little as it gets')
  // It is still a real move: more than a player's own width.
  assert.ok(CROSSFIRE_MIN_REACH > CROSSFIRE_PLAYER_RADIUS * 2)
  // And a later turn holds a player to it.
  const late = runTurn(12, [player('a', { x: 300, y: 350 }, { x: 900, y: 350, angle: UP })])
  assert.ok(Math.abs(late[0].at.x - (300 + crossfireReach(12)!)) < 1e-9)
})

test('a player cannot cross the whole arena in a turn, nor leave it, nor stand on a spot that is not a number', () => {
  const left = { x: CROSSFIRE_CENTER - STAND, y: CROSSFIRE_CENTER }
  const across = clampSpot(left, { x: CROSSFIRE_CENTER + STAND, y: CROSSFIRE_CENTER }, CROSSFIRE_REACH)
  assert.ok(across.x - left.x <= CROSSFIRE_REACH + 1e-9)
  // Next to the edge, asking for a spot past it: it stops at the edge, not past it.
  const outwards = clampSpot(left, { x: left.x - 100, y: left.y }, CROSSFIRE_REACH)
  assert.ok(middleDistance(outwards) <= STAND + 1e-9)
  assert.deepEqual(outwards, left)
  // Everywhere it can end is on the arena and in reach, whatever is asked.
  for (let angle = 0; angle < Math.PI * 2; angle += 0.37) {
    for (const length of [10, 100, 400, 3_000]) {
      const spot = clampSpot(left, { x: left.x + Math.cos(angle) * length, y: left.y + Math.sin(angle) * length }, CROSSFIRE_REACH)
      assert.ok(middleDistance(spot) <= STAND + 1e-9)
      assert.ok(Math.hypot(spot.x - left.x, spot.y - left.y) <= CROSSFIRE_REACH + 1e-9)
    }
  }
  const nowhere = clampSpot(null, { x: Number.NaN, y: Number.POSITIVE_INFINITY }, null)
  assert.ok(Number.isFinite(nowhere.x) && Number.isFinite(nowhere.y))
})

test('the arena closes in every turn, to a limit, and a player off it is moved in to the nearest spot on it', () => {
  assert.equal(arenaRadius(1), CROSSFIRE_RADIUS)
  assert.equal(arenaRadius(2), CROSSFIRE_RADIUS - CROSSFIRE_SHRINK)
  for (let turn = 2; turn <= CROSSFIRE_MAX_TURNS; turn += 1) assert.ok(arenaRadius(turn) <= arenaRadius(turn - 1), `turn ${turn}`)
  assert.ok(arenaRadius(5) < arenaRadius(2), 'it keeps closing in')
  assert.equal(arenaRadius(1_000), CROSSFIRE_MIN_RADIUS)
  assert.equal(arenaRadius(CROSSFIRE_MAX_TURNS), CROSSFIRE_MIN_RADIUS, 'by the last turn it is as small as it gets')
  // Even the smallest has room for two to stand apart.
  assert.ok(standRadius(CROSSFIRE_MIN_RADIUS) > CROSSFIRE_PLAYER_RADIUS * 2)
  // A spot on the arena is kept; one past its edge goes in along the way to the middle.
  assert.deepEqual(keepInside({ x: 400, y: 380 }, 150), { x: 400, y: 380 })
  const moved = keepInside({ x: CROSSFIRE_CENTER + 300, y: CROSSFIRE_CENTER }, 150)
  assert.ok(Math.abs(moved.x - (CROSSFIRE_CENTER + standRadius(150))) < 1e-9 && moved.y === CROSSFIRE_CENTER)
  // A player standing past the closed-in edge asking to stay where they are ends on it, and no further than the reach.
  const spot = clampSpot({ x: CROSSFIRE_CENTER + 300, y: CROSSFIRE_CENTER }, { x: CROSSFIRE_CENTER + 300, y: CROSSFIRE_CENTER }, CROSSFIRE_REACH, 150)
  assert.ok(middleDistance(spot) <= standRadius(150) + 1e-9)
  for (const radius of [CROSSFIRE_MIN_RADIUS, 200, 300]) {
    for (let angle = 0; angle < Math.PI * 2; angle += 0.4) {
      const edge = { x: CROSSFIRE_CENTER + Math.cos(angle) * standRadius(CROSSFIRE_RADIUS), y: CROSSFIRE_CENTER + Math.sin(angle) * standRadius(CROSSFIRE_RADIUS) }
      const ended = clampSpot(edge, { x: edge.x + 200, y: edge.y - 90 }, CROSSFIRE_REACH, radius)
      assert.ok(middleDistance(ended) <= standRadius(radius) + 1e-9, `radius ${radius}, angle ${angle}`)
    }
  }
  // A beam ends at the edge of the arena as it is.
  for (const radius of [CROSSFIRE_MIN_RADIUS, 200]) {
    for (let angle = 0; angle < Math.PI * 2; angle += 0.7) assert.ok(Math.abs(middleDistance(beamEnd({ x: CROSSFIRE_CENTER + 20, y: CROSSFIRE_CENTER - 10 }, angle, radius)) - radius) < 1e-6)
  }
})

test('the beams are wider each turn, to a limit', () => {
  assert.equal(beamWidth(1), CROSSFIRE_BEAM_BASE)
  assert.ok(beamWidth(2) > beamWidth(1) && beamWidth(5) > beamWidth(2))
  assert.equal(beamWidth(1_000), CROSSFIRE_BEAM_MAX)
  assert.ok(beamWidth(CROSSFIRE_MAX_TURNS) <= CROSSFIRE_BEAM_MAX)
})

test('a beam goes on for ever the way it points, and touches anyone any of whose disc is in it', () => {
  const from = { x: 100, y: 300 }
  // Pointing right (the canvas has y going down, so an angle of 90° is down).
  assert.equal(distanceToBeam(from, 0, { x: 400, y: 300 }), 0)
  assert.ok(Math.abs(distanceToBeam(from, 0, { x: 400, y: 340 }) - 40) < 1e-9)
  assert.ok(Math.abs(distanceToBeam(from, Math.PI / 2, { x: 140, y: 500 }) - 40) < 1e-9)
  // Behind where it starts, it is the distance to its start.
  assert.ok(Math.abs(distanceToBeam(from, 0, { x: 60, y: 330 }) - 50) < 1e-9)
  // A disc is touched by a beam of half width 3 when its middle is within 3 + the disc's radius.
  const reach = 3 + CROSSFIRE_PLAYER_RADIUS
  assert.ok(beamTouches(from, 0, { x: 500, y: 300 + reach - 0.1 }, 3))
  assert.ok(!beamTouches(from, 0, { x: 500, y: 300 + reach + 0.1 }, 3))
  assert.ok(beamTouches(from, 0, { x: 500, y: 300 + reach + 0.1 }, 6), 'a wider beam reaches further')
  assert.ok(!beamTouches(from, 0, { x: 40, y: 300 }, 3), 'nothing behind it')
})

test('a beam ends where it leaves the arena', () => {
  for (const from of [{ x: CROSSFIRE_CENTER, y: CROSSFIRE_CENTER }, { x: 200, y: 450 }, { x: CROSSFIRE_CENTER + STAND, y: CROSSFIRE_CENTER }]) {
    for (let angle = 0; angle < Math.PI * 2; angle += 0.5) {
      const end = beamEnd(from, angle)
      assert.ok(Math.abs(middleDistance(end) - CROSSFIRE_RADIUS) < 1e-6, `from ${from.x},${from.y} at ${angle}: ${middleDistance(end)}`)
      // And it is the way the beam points, not the way back.
      assert.ok((end.x - from.x) * Math.cos(angle) + (end.y - from.y) * Math.sin(angle) > 0)
    }
  }
})

const player = (id: string, at: Point | null, plan: TurnPlayer['plan']): TurnPlayer => ({ id, at, plan })
const UP = -Math.PI / 2
const DOWN = Math.PI / 2

test('everyone moves first and then everyone fires, from where they now are, at where the others now are', () => {
  // Ann and Bob each fire along the row they stand on, and then move: Ann out of it, Bob in to it.
  const results = runTurn(2, [
    player('ann', { x: 100, y: 350 }, { x: 100, y: 450, angle: 0 }),
    player('bob', { x: 500, y: 450 }, { x: 500, y: 450, angle: Math.PI }),
    player('cat', { x: 300, y: 100 }, { x: 300, y: 100, angle: UP }),
  ])
  const [ann, bob, cat] = results
  // Ann moved down to y = 450 (inside her reach), so her beam now runs along Bob's row, and his along hers.
  assert.deepEqual(ann.at, { x: 100, y: 450 })
  assert.deepEqual(ann.hit, ['bob'])
  assert.deepEqual(bob.hit, ['ann'])
  assert.ok(ann.out && bob.out, 'both are hit, though each fired')
  assert.equal(cat.out, false)
  assert.deepEqual(cat.hit, [])
  assert.equal(cat.angle, UP, 'everyone fires, Cat too (out of everyone\'s way)')
  // Where they started is kept for the page to show them moving.
  assert.deepEqual(ann.from, { x: 100, y: 350 })
})

test('a player who moves out of the line is not hit by the beam that was aimed at where they were', () => {
  const results = runTurn(2, [
    player('shooter', { x: 100, y: 350 }, { x: 100, y: 350, angle: 0 }),
    player('target', { x: 400, y: 350 }, { x: 400, y: 350 + CROSSFIRE_REACH, angle: DOWN }),
  ])
  assert.deepEqual(results[0].hit, [])
  assert.equal(results[1].out, false)
  // The same, if they stay put.
  const stayed = runTurn(2, [
    player('shooter', { x: 100, y: 350 }, { x: 100, y: 350, angle: 0 }),
    player('target', { x: 400, y: 350 }, { x: 400, y: 350, angle: DOWN }),
  ])
  assert.deepEqual(stayed[0].hit, ['target'])
  assert.equal(stayed[1].out, true)
})

test('one beam goes through everyone in its line, and a player is never hit by their own', () => {
  const results = runTurn(2, [
    player('a', { x: 100, y: 350 }, { x: 100, y: 350, angle: 0 }),
    player('b', { x: 250, y: 350 }, { x: 250, y: 350, angle: UP }),
    player('c', { x: 450, y: 352 }, { x: 450, y: 352, angle: DOWN }),
    player('d', { x: 450, y: 100 }, { x: 450, y: 100, angle: UP }),
  ])
  assert.deepEqual(results[0].hit, ['b', 'c'])
  assert.equal(results[0].out, false)
  assert.deepEqual(results.map((result) => result.out), [false, true, true, false])
})

test('everyone fires, in the way they aimed, and on the first turn they start nowhere and end where they planned', () => {
  const first = runTurn(1, [player('a', null, { x: 111, y: 222, angle: 0.5 }), player('b', null, { x: 400, y: 400, angle: -2 })])
  assert.equal(first[0].from, null)
  assert.deepEqual(first[0].at, { x: 111, y: 222 })
  assert.deepEqual(first.map((result) => result.angle), [0.5, -2])
  // A beam from a player is never missing, even when nobody is in it.
  const alone = runTurn(2, [player('a', { x: 200, y: 200 }, { x: 200, y: 200, angle: 1 })])
  assert.equal(alone[0].angle, 1)
  assert.deepEqual(alone[0].hit, [])
})

test('a turn moves in anyone the arena has closed in on, before they move', () => {
  const turn = 10
  const radius = arenaRadius(turn)
  const edge = { x: CROSSFIRE_CENTER + 250, y: CROSSFIRE_CENTER }
  const results = runTurn(turn, [
    player('edge', edge, { x: edge.x, y: edge.y, angle: UP }),
    player('middle', { x: CROSSFIRE_CENTER - 60, y: CROSSFIRE_CENTER }, { x: CROSSFIRE_CENTER - 60, y: CROSSFIRE_CENTER, angle: UP }),
  ])
  assert.ok(Math.abs(middleDistance(results[0].from!) - standRadius(radius)) < 1e-9, 'it started the turn on the edge as it now is')
  assert.ok(middleDistance(results[0].at) <= standRadius(radius) + 1e-9)
  assert.deepEqual(results[1].from, { x: CROSSFIRE_CENTER - 60, y: CROSSFIRE_CENTER }, 'and the one inside is where they were')
})

test('a plan is held to what the player is allowed: in reach, on the arena, an aim that is a number', () => {
  const results = runTurn(3, [
    player('a', { x: 100, y: 350 }, { x: 5_000, y: 350, angle: Number.NaN }),
    player('b', { x: 500, y: 350 }, { x: 500, y: 350, angle: 1 }),
  ])
  assert.ok(Math.abs(results[0].at.x - (100 + crossfireReach(3)!)) < 1e-9, 'as far as the turn lets them: less than in the second')
  assert.equal(results[0].angle, 0, 'an aim that is not a number is not a way to hold fire: it is fired to the right')
})

test('the starts a player is put at when they do not plan the first turn are on the arena and apart', () => {
  const starts = crossfireStarts(8)
  for (const start of starts) assert.ok(middleDistance(start) <= STAND)
  for (let a = 0; a < starts.length; a += 1) {
    for (let b = a + 1; b < starts.length; b += 1) assert.ok(Math.hypot(starts[a].x - starts[b].x, starts[a].y - starts[b].y) > CROSSFIRE_PLAYER_RADIUS * 2)
  }
})

test('the last one standing wins, those out in the same turn share a place, and the later out is ahead', () => {
  const standings = rankCrossfire([
    { playerId: 'early', outTurn: 1 },
    { playerId: 'last', outTurn: null },
    { playerId: 'late', outTurn: 5 },
    { playerId: 'same-as-late', outTurn: 5 },
    { playerId: 'middle', outTurn: 3 },
  ])
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.place]), [
    ['last', 1], ['late', 2], ['same-as-late', 2], ['middle', 4], ['early', 5],
  ])
  assert.equal(standings[0].detail, 'Last one standing')
  assert.equal(standings[1].detail, 'Out in turn 5')
  // If it goes the distance, those left share the win.
  const shared = rankCrossfire([{ playerId: 'a', outTurn: null }, { playerId: 'b', outTurn: null }, { playerId: 'c', outTurn: 4 }])
  assert.deepEqual(shared.map((standing) => [standing.playerId, standing.place, standing.detail]), [
    ['a', 1, 'Still standing'], ['b', 1, 'Still standing'], ['c', 3, 'Out in turn 4'],
  ])
})

// ---------------------------------------------------------------------------- the server

const TURN_TIME = CROSSFIRE_REVEAL_MS + CROSSFIRE_MOVE_MS + CROSSFIRE_FIRE_MS + CROSSFIRE_PAUSE_MS

function play(ids: string[], random?: () => number) {
  const timers = new FakeTimers()
  const sent: Array<{ playerId: string; type: string; data: any }> = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: crossfireServer,
    players: ids.map((id, color) => ({ id, name: id, color })),
    transport: { send: (playerId, _runId, type, data) => sent.push({ playerId, type, data }), snapshot: () => {} },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
    random,
  })
  for (const id of ids) run.markReady(id)
  run.start()
  // What the first of the players was sent.
  const heard = (type: string): any[] => sent.filter((message) => message.type === type && message.playerId === ids[0]).map((message) => message.data)
  return { run, timers, sent, finished, heard }
}

test('the server runs a turn once everyone has planned, and ends it when one is left', () => {
  const { run, timers, finished, heard } = play(['ann', 'bob'])
  timers.advance(CROSSFIRE_INTRO_MS)
  const turn = heard('turn')[0]
  assert.equal(turn.turn, 1)
  assert.equal(turn.reach, null, 'the first turn they can go anywhere')
  assert.deepEqual(turn.players, [{ id: 'ann', x: null, y: null }, { id: 'bob', x: null, y: null }], 'and are not on the arena yet')
  assert.equal(turn.radius, CROSSFIRE_RADIUS)
  // Ann stands on the left and fires right along the middle; Bob stands there on the right and fires up, away from her.
  run.receive('ann', 'plan', { turn: 1, n: 1, x: 100, y: 350, angle: 0 })
  assert.equal(heard('fire').length, 0, 'Bob has not planned')
  assert.deepEqual(heard('planned'), [{ turn: 1, playerId: 'ann' }], 'but everyone is told she has')
  run.receive('bob', 'plan', { turn: 1, n: 1, x: 500, y: 350, angle: UP })
  const fire = heard('fire')[0]
  assert.deepEqual(fire.players.map((each: { id: string; out: boolean; hit: string[] }) => [each.id, each.out, each.hit]), [['ann', false, ['bob']], ['bob', true, []]])
  assert.deepEqual([fire.players[0].fromX, fire.players[0].x, fire.players[0].angle], [null, 100, 0])
  timers.advance(TURN_TIME)
  assert.equal(finished.length, 1)
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.place]), [['ann', 1], ['bob', 2]])
})

test('after the first turn the server holds a player to its reach, and a later plan replaces an earlier one', () => {
  const { run, timers, heard, finished } = play(['ann', 'bob', 'cat'])
  timers.advance(CROSSFIRE_INTRO_MS)
  const spots = { ann: { x: 100, y: 350 }, bob: { x: 500, y: 350 }, cat: { x: 350, y: 120 } }
  for (const [id, spot] of Object.entries(spots)) run.receive(id, 'plan', { turn: 1, n: 1, ...spot, angle: UP })
  assert.equal(heard('fire').length, 1)
  timers.advance(TURN_TIME)
  const turn = heard('turn')[1]
  assert.equal(turn.turn, 2)
  assert.equal(turn.reach, CROSSFIRE_REACH)
  assert.deepEqual(turn.players.map((each: { id: string; x: number; y: number }) => [each.id, each.x, each.y]), [['ann', 100, 350], ['bob', 500, 350], ['cat', 350, 120]])
  assert.ok(turn.beamWidth > CROSSFIRE_BEAM_BASE)
  assert.equal(turn.radius, arenaRadius(2), 'the arena has closed in')
  assert.ok(turn.radius < CROSSFIRE_RADIUS)
  // Ann first asks for the far side, then (a newer plan) for a step to the right, firing at where Bob is; a stale one
  // that arrives after is ignored.
  run.receive('ann', 'plan', { turn: 2, n: 1, x: 900, y: 350, angle: Math.PI / 2 })
  run.receive('ann', 'plan', { turn: 2, n: 3, x: 200, y: 350, angle: 0 })
  run.receive('ann', 'plan', { turn: 2, n: 2, x: 100, y: 100, angle: 1 })
  run.receive('bob', 'plan', { turn: 2, n: 1, x: 500, y: 350, angle: UP })
  run.receive('cat', 'plan', { turn: 2, n: 1, x: 350, y: 120, angle: UP })
  const second = heard('fire')[1]
  const ann = second.players.find((each: { id: string }) => each.id === 'ann')
  assert.deepEqual([ann.fromX, ann.fromY, ann.x, ann.y, ann.angle], [100, 350, 200, 350, 0])
  assert.deepEqual(ann.hit, ['bob'])
  timers.advance(TURN_TIME)
  // Ann and Cat are left, and the game goes on.
  assert.equal(finished.length, 0)
  assert.deepEqual(heard('turn')[2].players.map((each: { id: string }) => each.id), ['ann', 'cat'])
  assert.equal(heard('turn')[2].reach, crossfireReach(3), 'and they can move less than they could')
  assert.ok(heard('turn')[2].reach < turn.reach)
})

test('a turn goes ahead when the time to plan is up, with whoever has not planned held where they are, and firing', () => {
  // Nobody plans, and the dice say a half: that is an angle of 0, to the right.
  const { timers, heard } = play(['ann', 'bob'], () => 0.5)
  timers.advance(CROSSFIRE_INTRO_MS + CROSSFIRE_AIM_MS + CROSSFIRE_SLACK_MS)
  const fire = heard('fire')[0]
  assert.equal(fire.players.length, 2)
  const starts = crossfireStarts(2)
  fire.players.forEach((each: { x: number; y: number; angle: number; out: boolean }, index: number) => {
    assert.equal(each.angle, 0, 'they fire anyway')
    assert.deepEqual([each.x, each.y], [starts[index].x, starts[index].y], 'from where they were put')
    assert.equal(each.out, false)
  })
})

test('someone who has not planned fires in a direction picked at random, and a player who has planned does as they planned', () => {
  const angles = new Set<number>()
  for (const dice of [0, 0.25, 0.9]) {
    const { run, timers, heard } = play(['ann', 'bob'], () => dice)
    timers.advance(CROSSFIRE_INTRO_MS)
    run.receive('ann', 'plan', { turn: 1, n: 1, x: 100, y: 350, angle: 1 })
    timers.advance(CROSSFIRE_AIM_MS + CROSSFIRE_SLACK_MS)
    const [ann, bob] = heard('fire')[0].players
    assert.equal(ann.angle, 1)
    assert.ok(Math.abs(bob.angle) <= Math.PI)
    angles.add(bob.angle)
  }
  assert.equal(angles.size, 3, 'the dice choose the way')
})

test('the arena closes in as the turns go, and takes in a player standing at its edge', () => {
  const { run, timers, heard } = play(['ann', 'bob'])
  timers.advance(CROSSFIRE_INTRO_MS)
  const edge = CROSSFIRE_CENTER + standRadius(CROSSFIRE_RADIUS)
  run.receive('ann', 'plan', { turn: 1, n: 1, x: edge, y: CROSSFIRE_CENTER, angle: UP })
  run.receive('bob', 'plan', { turn: 1, n: 1, x: 100, y: CROSSFIRE_CENTER, angle: UP })
  assert.deepEqual(heard('fire')[0].players.map((each: { out: boolean }) => each.out), [false, false])
  timers.advance(TURN_TIME)
  const second = heard('turn')[1]
  assert.equal(second.radius, arenaRadius(2))
  const ann = second.players.find((each: { id: string }) => each.id === 'ann')
  assert.ok(Math.abs(ann.x - (CROSSFIRE_CENTER + standRadius(arenaRadius(2)))) < 1e-9, `Ann was moved in from the edge: ${ann.x}`)
  // She plans to stay put, and so is where she was moved to.
  run.receive('ann', 'plan', { turn: 2, n: 1, x: edge, y: CROSSFIRE_CENTER, angle: UP })
  run.receive('bob', 'plan', { turn: 2, n: 1, x: 100, y: CROSSFIRE_CENTER, angle: UP })
  const fire = heard('fire')[1].players.find((each: { id: string }) => each.id === 'ann')
  assert.ok(Math.abs(fire.fromX - ann.x) < 1e-9 && Math.abs(fire.x - ann.x) < 1e-9)
  timers.advance(TURN_TIME)
  assert.ok(heard('turn')[2].radius < second.radius)
})

test('plans for another turn, from someone who is out, or from after the time is up, are ignored', () => {
  const { run, timers, heard } = play(['ann', 'bob', 'cat'])
  timers.advance(CROSSFIRE_INTRO_MS)
  run.receive('ann', 'plan', { turn: 2, n: 1, x: 100, y: 100, angle: 0 })
  assert.equal(heard('planned').length, 0, 'not this turn')
  run.receive('ann', 'plan', { turn: 1, n: 1, x: 100, y: 350, angle: 0 })
  run.receive('bob', 'plan', { turn: 1, n: 1, x: 300, y: 350, angle: UP })
  run.receive('cat', 'plan', { turn: 1, n: 1, x: 500, y: 350, angle: UP })
  // Both Bob and Cat are in Ann's line: they are out, and she wins.
  const fire = heard('fire')[0]
  assert.deepEqual(fire.players.map((each: { out: boolean }) => each.out), [false, true, true])
  run.receive('bob', 'plan', { turn: 1, n: 2, x: 0, y: 0, angle: 0 })
  assert.equal(heard('fire').length, 1, 'a plan after the turn has gone ahead does nothing')
  timers.advance(TURN_TIME)
})

test('it ends with the last player standing when the others leave, and after the most turns with whoever is left', () => {
  const left = play(['ann', 'bob'])
  left.timers.advance(CROSSFIRE_INTRO_MS)
  left.run.removePlayer('bob')
  assert.equal(left.finished.length, 1)
  assert.deepEqual(left.finished[0].standings.map((standing) => [standing.playerId, standing.place]), [['ann', 1]])

  // Both fire straight up from either side, every turn, and never touch each other (the arena closes in on them,
  // and they go on firing along the two sides of it): the turns run out, and they share the win.
  const long = play(['ann', 'bob'])
  long.timers.advance(CROSSFIRE_INTRO_MS)
  for (let turn = 1; turn <= CROSSFIRE_MAX_TURNS; turn += 1) {
    long.run.receive('ann', 'plan', { turn, n: 1, x: 100, y: 350, angle: UP })
    long.run.receive('bob', 'plan', { turn, n: 1, x: 500, y: 350, angle: UP })
    long.timers.advance(TURN_TIME)
  }
  assert.equal(long.finished.length, 1)
  assert.deepEqual(long.finished[0].standings.map((standing) => [standing.playerId, standing.place, standing.detail]), [
    ['ann', 1, 'Still standing'], ['bob', 1, 'Still standing'],
  ])
})
