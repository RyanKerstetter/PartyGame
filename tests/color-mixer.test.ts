import assert from 'node:assert/strict'
import test from 'node:test'
import colorMixerServer from '../apps/server/src/minigames/color-mixer.ts'
import { MinigameRun } from '../apps/server/src/minigame-run.ts'
import {
  channelOffsets,
  colorMatch,
  hslToRgb,
  MIXER_MIX_MS,
  MIXER_READY_MS,
  MIXER_REVEAL_MS,
  MIXER_ROUNDS,
  pickTarget,
  rankMixes,
} from '../packages/shared/src/minigames/color-mixer.ts'
import type { RunResults } from '../packages/shared/src/index.ts'
import { FakeTimers } from './fixtures.ts'

test('hues come out as they should', () => {
  assert.deepEqual(hslToRgb(0, 1, 0.5), [255, 0, 0])
  assert.deepEqual(hslToRgb(120, 1, 0.5), [0, 255, 0])
  assert.deepEqual(hslToRgb(240, 1, 0.5), [0, 0, 255])
  assert.deepEqual(hslToRgb(0, 0, 0.5), [128, 128, 128])
})

test('a match is 100 for the same colour, falls as they look less alike, and black against white is none', () => {
  assert.equal(colorMatch([120, 60, 200], [120, 60, 200]), 100)
  assert.equal(colorMatch([0, 0, 0], [255, 255, 255]), 0)
  const close = colorMatch([120, 60, 200], [125, 62, 195])
  const further = colorMatch([120, 60, 200], [150, 90, 170])
  assert.ok(close > 95 && further < close, `${close} then ${further}`)
  // The eye is far more sensitive to some changes than others: the same step in green moves the match more than in
  // blue.
  assert.ok(colorMatch([100, 100, 100], [100, 140, 100]) < colorMatch([100, 100, 100], [100, 100, 140]))
})

test('the reveal says how far out each channel was: above 0 for too much, below for too little', () => {
  assert.deepEqual(channelOffsets([150, 90, 190], [142, 87, 201]), [8, 3, -11])
  assert.deepEqual(channelOffsets([10, 20, 30], [10, 20, 30]), [0, 0, 0])
})

test('targets are never grey, nor near black or white', () => {
  let state = 9
  const random = () => ((state = (state * 16807) % 2147483647) / 2147483647)
  for (let index = 0; index < 200; index += 1) {
    const rgb = pickTarget(random)
    assert.ok(Math.max(...rgb) - Math.min(...rgb) > 20, `${rgb} is nearly grey`)
    assert.ok(Math.max(...rgb) > 40 && Math.min(...rgb) < 230, `${rgb}`)
  }
})

test('the best match on average wins', () => {
  const standings = rankMixes([{ playerId: 'ok', matches: [80, 80, 80] }, { playerId: 'good', matches: [99, 90, 75] }], 3)
  assert.deepEqual(standings.map((standing) => [standing.playerId, standing.detail]), [['good', '88.0% match'], ['ok', '80.0% match']])
})

test('the server scores each round as everyone locks in, and a player who does not gets nothing for it', () => {
  const timers = new FakeTimers()
  const sent: Array<{ type: string; data: any }> = []
  const finished: RunResults[] = []
  const run = new MinigameRun({
    runId: 1,
    minigame: colorMixerServer,
    players: [{ id: 'ann', name: 'Ann', color: 0 }, { id: 'bob', name: 'Bob', color: 1 }],
    transport: { send: (playerId, _runId, type, data) => {
      if (playerId === 'ann') sent.push({ type, data })
    }, snapshot: () => {} },
    onFinish: (results) => finished.push(results),
    onError: (error) => { throw error },
    timers,
  })
  run.markReady('ann')
  run.markReady('bob')
  run.start()
  for (let round = 1; round <= MIXER_ROUNDS; round += 1) {
    const { target } = sent.filter((message) => message.type === 'round').at(-1)!.data
    run.receive('ann', 'lock', { round, rgb: target })
    timers.advance(MIXER_READY_MS + MIXER_MIX_MS + 1_000)
    const reveal = sent.filter((message) => message.type === 'reveal').at(-1)!.data
    assert.deepEqual(reveal.mixes.map((mix: { match: number }) => mix.match), [100, 0])
    timers.advance(MIXER_REVEAL_MS)
  }
  assert.deepEqual(finished[0].standings.map((standing) => [standing.playerId, standing.detail]), [['ann', '100.0% match'], ['bob', '0.0% match']])
})
