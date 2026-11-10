// Client-side prediction, for a real-time minigame whose own player should move the moment a key is pressed, not
// when a snapshot says so: that is a round trip, a tick, and the page's interpolation delay later.
//
// The page keeps the inputs it has set. Each lasts until the next, and each has a number (`seq`) that goes to the
// server with it. The server applies the newest input it has on each tick, and its snapshots say how far it has got:
// which input, and for how long it has applied it (an InputProgress). From the server's state, the page replays the
// rest: the remainder of that input, then every input since, each for as long as the page held it. The result is
// where the server will have the player once it has caught up with the page.
//
// The server applies an input on the first tick after it arrives, for that tick's whole time, and so for a little
// more or less time than the page held it; the next snapshot corrects that. A Correction eases it in rather than
// jumping to it.

// How far the server has got through the page's inputs.
export type InputProgress = {
  // The newest input the server has applied (0 before any).
  seq: number
  // For how many ms of play it has applied it.
  ms: number
}

type Entry<Input> = { seq: number; input: Input; at: number }

// More inputs than a server that is keeping up would ever leave unapplied.
const MAX_ENTRIES = 1_000

export class InputTimeline<Input> {
  private readonly entries: Entry<Input>[]

  // `idle` is the input before any is set (standing still), which the server starts with too, as input 0.
  constructor(idle: Input, private readonly same: (a: Input, b: Input) => boolean) {
    this.entries = [{ seq: 0, input: idle, at: Number.NEGATIVE_INFINITY }]
  }

  // The input set last, and its number.
  get input(): Input {
    return this.newest.input
  }

  get seq(): number {
    return this.newest.seq
  }

  // The input from `now` on. Only a change starts a new one: set it every frame. Returns its number, to send with it.
  set(input: Input, now: number): number {
    const newest = this.newest
    if (this.same(newest.input, input)) return newest.seq
    this.entries.push({ seq: newest.seq + 1, input, at: now })
    if (this.entries.length > MAX_ENTRIES) this.entries.shift()
    return newest.seq + 1
  }

  // Where `state` (the server's, which had got as far as `progress`) will be at `now` once every input set here has
  // been applied. `step` moves a state by an input for some ms. Only time in [from, until] is play: none before the
  // game starts or after it ends is replayed.
  predict<State>(
    state: State,
    progress: InputProgress,
    now: number,
    step: (state: State, input: Input, ms: number) => State,
    from = Number.NEGATIVE_INFINITY,
    until = Number.POSITIVE_INFINITY,
  ): State {
    let predicted = state
    for (let index = 0; index < this.entries.length; index += 1) {
      const entry = this.entries[index]
      if (entry.seq < progress.seq) continue
      const end = Math.min(this.entries[index + 1]?.at ?? now, now, until)
      let ms = Math.max(0, end - Math.max(entry.at, from))
      if (entry.seq === progress.seq) ms -= progress.ms
      // The idle input has no start to measure from (without `from`), and standing still needs no replaying.
      if (ms > 0 && Number.isFinite(ms)) predicted = step(predicted, entry.input, ms)
    }
    return predicted
  }

  // The server has got to input `seq`: those before it are not needed again.
  forget(seq: number): void {
    while (this.entries.length > 1 && this.entries[1].seq <= seq) this.entries.shift()
  }

  private get newest(): Entry<Input> {
    return this.entries[this.entries.length - 1]
  }
}

export type Point2 = { x: number; y: number }

// What is left of the corrections to where the page's own player is drawn. Each frame, predict from the newest
// snapshot; when that is a different snapshot from last frame's, `add` the prediction from the old one and from the
// new one (for the same moment): the player is drawn where it was and eases across, most of the way in `easeMs`.
// Anything else that moves the prediction other than the player's own input (the game ending) is added the same way.
export class Correction {
  x = 0
  y = 0

  // A correction further than `snapDistance` is jumped to instead.
  constructor(private readonly easeMs = 80, private readonly snapDistance = 120) {}

  add(before: Point2 | undefined, after: Point2 | undefined): void {
    if (!before || !after) return
    this.x += before.x - after.x
    this.y += before.y - after.y
    if (Math.hypot(this.x, this.y) > this.snapDistance) this.reset()
  }

  // Called once a frame, with how long the frame was.
  fade(frameMs: number): void {
    const keep = Math.exp(-frameMs / this.easeMs)
    this.x *= keep
    this.y *= keep
  }

  // Where to draw a player predicted to be at `position`.
  apply(position: Point2): Point2 {
    return { x: position.x + this.x, y: position.y + this.y }
  }

  reset(): void {
    this.x = 0
    this.y = 0
  }
}
