import assert from 'node:assert/strict'
import test from 'node:test'

// There is no Web Audio here, and no ears, so this stands in for a browser that is strict about what it is asked:
// a fake AudioContext that throws where a real one throws (an exponential ramp to 0, a source started twice or
// stopped before it starts) and keeps what was made, to check every sound that starts also stops.

class FakeParam {
  value = 0
  setValueAtTime(value: number, time: number): void {
    assert.ok(Number.isFinite(value) && time >= 0, `setValueAtTime(${value}, ${time})`)
  }
  exponentialRampToValueAtTime(value: number, time: number): void {
    // A real one throws a RangeError for this.
    assert.ok(value > 0 && Number.isFinite(value), `an exponential ramp to ${value}`)
    assert.ok(time >= 0)
  }
  setTargetAtTime(value: number, time: number, constant: number): void {
    assert.ok(Number.isFinite(value) && time >= 0 && constant > 0)
  }
}

class FakeNode {
  readonly gain = new FakeParam()
  readonly frequency = new FakeParam()
  readonly Q = new FakeParam()
  type = ''
  connect<T>(destination: T): T {
    return destination
  }
}

class FakeSource extends FakeNode {
  started = false
  stopped = false
  loop = false
  buffer: unknown
  constructor(readonly kind: string) {
    super()
    sources.push(this)
  }
  start(): void {
    assert.equal(this.started, false, `${this.kind} started twice`)
    this.started = true
  }
  stop(time?: number): void {
    assert.ok(this.started, `${this.kind} stopped before it started`)
    assert.ok(time === undefined || time >= 0)
    this.stopped = true
  }
}

const sources: FakeSource[] = []

class FakeAudioContext {
  currentTime = 0
  sampleRate = 8000
  state = 'running'
  destination = new FakeNode()
  createOscillator = () => new FakeSource('oscillator')
  createBufferSource = () => new FakeSource('buffer source')
  createGain = () => new FakeNode()
  createBiquadFilter = () => new FakeNode()
  createDynamicsCompressor = () => new FakeNode()
  createBuffer = (_channels: number, length: number) => ({ getChannelData: () => new Float32Array(length) })
  resume = () => Promise.resolve()
}

const listeners: Array<() => void> = []
Object.assign(globalThis, {
  window: { AudioContext: FakeAudioContext, addEventListener: (_type: string, listener: () => void) => listeners.push(listener) },
})
const { sfx, sound } = await import('../apps/client/src/sound.ts')

test('every sound effect is one a browser would play, and every sound in it stops', () => {
  for (const [name, play] of Object.entries(sfx)) {
    // Those that go on until they are stopped are tried on their own, below.
    if (name === 'pen' || name === 'engine') continue
    const before = sources.length
    assert.doesNotThrow(() => play(), name)
    assert.ok(sources.length > before, `${name} makes a sound`)
  }
  assert.deepEqual(sources.filter((source) => !source.started || !source.stopped).map((source) => source.kind), [])
})

test('the pen scratches until it is lifted', () => {
  const pen = sfx.pen()
  const scratch = sources.at(-1)!
  pen.set(0.5)
  pen.set(7)
  assert.equal(scratch.stopped, false)
  pen.stop()
  pen.stop()
  pen.set(1)
  assert.equal(scratch.stopped, true)
})

test('the engine hums until the race is over', () => {
  const engine = sfx.engine()
  const hum = sources.at(-1)!
  assert.equal(hum.kind, 'oscillator')
  engine.set(0)
  engine.set(1)
  engine.set(-3)
  assert.equal(hum.stopped, false)
  engine.stop()
  engine.stop()
  assert.equal(hum.stopped, true)
})

test('muted, nothing is played, and the page says so', () => {
  const heard: boolean[] = []
  const stop = sound.onMutedChange((muted) => heard.push(muted))
  sound.setMuted(true)
  const before = sources.length
  sfx.win()
  sfx.pen().set(1)
  assert.equal(sources.length, before)
  sound.setMuted(false)
  stop()
  assert.deepEqual(heard, [true, false])
})
