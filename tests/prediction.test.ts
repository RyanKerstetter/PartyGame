import assert from 'node:assert/strict'
import test from 'node:test'
import { InputTimeline } from '../apps/client/src/minigames/prediction.ts'

// One dimension is enough to see it: the input is a speed (units a ms), and the state a position.
const move = (position: number, speed: number, ms: number): number => position + speed * ms
const timeline = (): InputTimeline<number> => new InputTimeline<number>(0, (a, b) => a === b)

test('only a change of input starts a new one, numbered on from 1', () => {
  const inputs = timeline()
  assert.equal(inputs.set(0, 10), 0, 'standing still is input 0 already')
  assert.equal(inputs.set(1, 20), 1)
  assert.equal(inputs.set(1, 30), 1, 'set every frame, it is still the same input')
  assert.equal(inputs.set(-1, 40), 2)
  assert.equal(inputs.input, -1)
})

test('with nothing applied yet, every input is replayed for as long as it was held', () => {
  const inputs = timeline()
  inputs.set(1, 0)
  inputs.set(-1, 100)
  assert.equal(inputs.predict(0, { seq: 0, ms: 500 }, 150, move), 100 - 50)
})

test('an input the server is part way through is replayed only for the rest of the time it was held', () => {
  const inputs = timeline()
  inputs.set(1, 0)
  inputs.set(-1, 100)
  // The server has applied input 1 for 60 ms, so it has the player at 60 and has 40 ms of it, and input 2, to go.
  assert.equal(inputs.predict(60, { seq: 1, ms: 60 }, 150, move), 60 + 40 - 50)
  // One it applied for longer than it was held is not taken back: the server's word stands.
  assert.equal(inputs.predict(130, { seq: 1, ms: 130 }, 150, move), 130 - 50)
})

test('only play time is replayed: none before the start, none after the end', () => {
  const inputs = timeline()
  inputs.set(1, 0)
  assert.equal(inputs.predict(0, { seq: 0, ms: 0 }, 500, move, 100, 300), 200)
  assert.equal(inputs.predict(0, { seq: 0, ms: 0 }, 50, move, 100, 300), 0, 'still before the start')
})

test('inputs before the one the server has got to are forgotten, and that one is kept', () => {
  const inputs = timeline()
  inputs.set(1, 0)
  inputs.set(2, 100)
  inputs.set(3, 200)
  inputs.forget(2)
  // Inputs 0 and 1 are gone, so a server still on input 1 is predicted from input 2 on.
  assert.equal(inputs.predict(0, { seq: 1, ms: 0 }, 300, move), 2 * 100 + 3 * 100)
  assert.equal(inputs.predict(0, { seq: 2, ms: 50 }, 300, move), 2 * 50 + 3 * 100)
})

// A server like Coin Rush's: an input reaches it `latencyMs` after the page sets it, and each tick applies the newest
// it has for the whole tick. Every tick, the page predicts from the server's state, and that is compared with where
// the page alone put the player (each input for as long as it was held).
function simulate(tickMs: number, latencyMs: number, held: ReadonlyArray<readonly [number, number]>, endMs: number) {
  const inputs = timeline()
  const sent: Array<{ seq: number; speed: number; at: number }> = []
  const server = { position: 0, speed: 0, seq: 0, ms: 0 }
  const intended = (now: number): number => held.reduce((position, [at, speed], index) => {
    const end = Math.min(now, held[index + 1]?.[0] ?? now)
    return end > at ? move(position, speed, end - at) : position
  }, 0)
  let worst = 0
  let next = 0
  for (let tick = 1; tick * tickMs <= endMs; tick += 1) {
    const now = tick * tickMs
    for (; next < held.length && held[next][0] <= now; next += 1) {
      const [at, speed] = held[next]
      sent.push({ seq: inputs.set(speed, at), speed, at })
    }
    for (const input of sent) {
      if (input.at + latencyMs <= now && input.seq > server.seq) Object.assign(server, { seq: input.seq, speed: input.speed, ms: 0 })
    }
    server.position = move(server.position, server.speed, tickMs)
    server.ms += tickMs
    worst = Math.max(worst, Math.abs(inputs.predict(server.position, server, now, move) - intended(now)))
  }
  return { worst, server, inputs }
}

const turns = [[0, 1], [140, -1], [260, 0.5], [400, 0]] as const

test('when every input takes as long to be applied, the prediction from each snapshot is where the page put the player', () => {
  const { worst } = simulate(20, 40, turns, 700)
  assert.ok(worst < 1e-9, `worst ${worst}`)
})

test('when they do not, each turn is out by at most a tick, and once the server catches up they agree', () => {
  const tickMs = 1000 / 60
  const { worst, server, inputs } = simulate(tickMs, 37, [[0, 1], [130, -1], [262, 0.5], [409, 0]], 700)
  // The speed changes by 1, 2, 1.5 and 0.5 at the four turns.
  assert.ok(worst <= tickMs * 5, `worst ${worst}`)
  assert.equal(inputs.predict(server.position, server, 700, move), server.position, 'standing still, nothing is left to replay')
})
