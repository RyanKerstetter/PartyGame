// The snapshots a real-time minigame's page has heard, in order of the server's time, so it can draw everyone a
// moment in the past, between the two snapshots either side of that moment (interpolation). Drawing about 100 ms
// behind `ctx.serverNow()` leaves room for one to go missing at 20 a second.

export type Timed<State> = { serverTime: number; state: State }

export type Around<State> = {
  before: Timed<State>
  after: Timed<State>
  // How far from `before` to `after` the moment is: 0 to 1.
  t: number
}

// However the clocks stand, never more than this many.
const MAX_SNAPSHOTS = 100

export class SnapshotBuffer<State> {
  private readonly snapshots: Timed<State>[] = []

  // Snapshots further than `keepMs` behind the moment drawn are dropped (two are always kept).
  constructor(private readonly keepMs = 1_000) {}

  get newest(): Timed<State> | undefined {
    return this.snapshots.at(-1)
  }

  // Unreliable, so they can come out of order: each goes in its place. `drawnAt` is the moment being drawn now, by
  // the server's clock. Returns whether this one is the newest.
  add(state: State, serverTime: number, drawnAt: number): boolean {
    let index = this.snapshots.length
    while (index > 0 && this.snapshots[index - 1].serverTime > serverTime) index -= 1
    this.snapshots.splice(index, 0, { serverTime, state })
    const oldest = drawnAt - this.keepMs
    while (this.snapshots.length > 2 && this.snapshots[0].serverTime < oldest) this.snapshots.shift()
    if (this.snapshots.length > MAX_SNAPSHOTS) this.snapshots.splice(0, this.snapshots.length - MAX_SNAPSHOTS)
    return this.snapshots.at(-1)?.state === state
  }

  // The two snapshots either side of `time`. Past the newest (or before them all, if the page's clock is not yet in
  // step with the server's) it is the newest on both sides.
  around(time: number): Around<State> | undefined {
    const newest = this.newest
    if (!newest) return undefined
    if (time >= newest.serverTime || time < this.snapshots[0].serverTime) return { before: newest, after: newest, t: 0 }
    const index = Math.max(1, this.snapshots.findIndex((snapshot) => snapshot.serverTime > time))
    const before = this.snapshots[index - 1]
    const after = this.snapshots[index]
    return { before, after, t: (time - before.serverTime) / Math.max(1, after.serverTime - before.serverTime) }
  }
}

export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t
}
