import {
  StandingsSchema,
  type Delivery,
  type RunPlayer,
  type RunResults,
  type Standing,
} from '../../../packages/shared/src/index.js'
import type { AnyServerMinigame, MinigameServer, MinigameServerContext } from './minigame.js'

// One play of a minigame: it loads on every player's page, starts when they all have, and runs until the minigame
// says who won. It owns every timer the minigame sets, so none outlives it, and it checks every message a player sends
// against the minigame's protocol before the minigame sees it.

export type Timers = {
  now(): number
  after(ms: number, callback: () => void): () => void
  every(ms: number, callback: () => void): () => void
}

export const systemTimers: Timers = {
  now: () => performance.now(),
  after(ms, callback) {
    const timer = setTimeout(callback, ms)
    return () => clearTimeout(timer)
  },
  // Each call is due a whole interval after the last was due, not after it ran, so a timer that fires late (Windows'
  // fire about every 15.6 ms) still runs as often as asked on average. One that has fallen far behind starts afresh
  // rather than catching up in a burst.
  every(ms, callback) {
    let stopped = false
    let due = performance.now() + ms
    let timer = setTimeout(function step() {
      callback()
      if (stopped) return
      const now = performance.now()
      due = due + ms < now - ms ? now + ms : due + ms
      timer = setTimeout(step, Math.max(0, due - now))
    }, ms)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  },
}

// How a run reaches its players (the session sends it down their connections).
export type RunTransport = {
  send(playerId: string, runId: number, type: string, data: unknown, how: Delivery): void
  snapshot(playerId: string, runId: number, serverTime: number, data: unknown): void
}

// Loading until everyone is ready, then playing until the minigame finishes; or stopped, if it was called off first.
export type RunStatus = 'loading' | 'playing' | 'finished' | 'stopped'

export type RunOptions = {
  runId: number
  minigame: AnyServerMinigame
  players: readonly RunPlayer[]
  transport: RunTransport
  onFinish: (results: RunResults) => void
  // The minigame threw: the run has stopped.
  onError: (error: unknown) => void
  timers?: Timers
  random?: () => number
}

export class MinigameRun {
  status: RunStatus = 'loading'
  results: RunResults | undefined
  readonly runId: number
  readonly minigame: AnyServerMinigame
  readonly players: readonly RunPlayer[]
  private readonly ready = new Set<string>()
  private readonly active: Set<string>
  private readonly cancels = new Set<() => void>()
  private readonly timers: Timers
  private game: MinigameServer<any> | undefined
  private startedAt = 0
  // When the minigame's state was last brought up to date: its last tick, or the start before the first.
  private stateTime = 0
  private ticking = false

  constructor(private readonly options: RunOptions) {
    this.runId = options.runId
    this.minigame = options.minigame
    this.players = options.players
    this.active = new Set(options.players.map((player) => player.id))
    this.timers = options.timers ?? systemTimers
  }

  get name(): string {
    return this.minigame.info.name
  }

  // Who is still in it.
  get activeIds(): string[] {
    return [...this.active]
  }

  get readyIds(): string[] {
    return [...this.ready].filter((id) => this.active.has(id))
  }

  allReady(): boolean {
    return this.active.size > 0 && [...this.active].every((id) => this.ready.has(id))
  }

  // A player's page has loaded the minigame. False for anyone not in it, or once it is past loading.
  markReady(playerId: string): boolean {
    if (this.status !== 'loading' || !this.active.has(playerId)) return false
    this.ready.add(playerId)
    return true
  }

  // Everyone who has not loaded it sits it out. Returns who that was.
  dropUnready(): RunPlayer[] {
    const dropped = this.players.filter((player) => this.active.has(player.id) && !this.ready.has(player.id))
    for (const player of dropped) this.active.delete(player.id)
    return dropped
  }

  start(): void {
    if (this.status !== 'loading') return
    this.status = 'playing'
    this.startedAt = this.timers.now()
    this.stateTime = this.startedAt
    const context = this.context()
    this.guard(() => {
      this.game = this.minigame.create(context)
      this.game.start()
    })
    const game = this.game
    if (this.status !== 'playing' || !game) return

    const { tickHz, protocol } = this.minigame.info
    const snapshotMs = protocol.snapshot && game.snapshot ? 1000 / protocol.snapshot.hz : 0
    if (tickHz > 0 && game.tick) {
      // A ticking minigame's snapshots are taken just after a tick, when one is due, and carry that tick's time: the
      // state in a snapshot is then the state at its time, which is what lets a page move smoothly between two. (A
      // snapshot on a timer of its own would hold the last tick's state under a later time, and movement drawn from
      // it would speed up and slow down.)
      const tickMs = 1000 / tickHz
      let snapshotDue = this.startedAt + snapshotMs
      this.ticking = true
      this.track(this.timers.every(tickMs, () => {
        const now = this.timers.now()
        const dtMs = now - this.stateTime
        this.stateTime = now
        this.guard(() => game.tick?.(dtMs))
        if (snapshotMs === 0 || now < snapshotDue - tickMs / 2) return
        // Due a whole interval after the last was due, unless it has fallen a long way behind.
        snapshotDue = snapshotDue + snapshotMs < now ? now + snapshotMs : snapshotDue + snapshotMs
        this.sendSnapshot()
      }))
    } else if (snapshotMs > 0) {
      this.track(this.timers.every(snapshotMs, () => this.sendSnapshot()))
    }
  }

  // A message from a player. It reaches the minigame only if it is playing, the player is in it, and the message is
  // one of the minigame's and reads as its schema says. Returns whether it did.
  receive(playerId: string, type: string, data: unknown): boolean {
    const game = this.game
    if (this.status !== 'playing' || !this.active.has(playerId) || !game?.message) return false
    const { toServer } = this.minigame.info.protocol
    if (!Object.hasOwn(toServer, type)) return false
    const parsed = toServer[type].schema.safeParse(data)
    if (!parsed.success) return false
    this.guard(() => game.message?.(playerId, { type, data: parsed.data }))
    return true
  }

  // A player is out (they left the lobby, or lost their connection). Returns whether they were in it.
  removePlayer(playerId: string): boolean {
    if (!this.active.delete(playerId)) return false
    this.ready.delete(playerId)
    const game = this.game
    if (this.status === 'playing' && game) this.guard(() => game.playerLeft?.(playerId))
    return true
  }

  // Called off: nothing more is sent, and no timer of its fires again.
  stop(): void {
    if (this.status === 'loading' || this.status === 'playing') this.status = 'stopped'
    this.clearTimers()
  }

  private finish(standings: Standing[]): void {
    if (this.status !== 'playing') return
    const checked = StandingsSchema.safeParse(standings)
    if (!checked.success) {
      this.fail(new Error(`${this.name} finished with standings that do not read: ${checked.error.message}`))
      return
    }
    // The last state, so every page ends on what decided it.
    this.sendSnapshot()
    this.status = 'finished'
    this.clearTimers()
    this.results = { runId: this.runId, minigameId: this.minigame.info.id, standings: checked.data }
    this.options.onFinish(this.results)
  }

  private context(): MinigameServerContext<any> {
    const { toClient } = this.minigame.info.protocol
    const deliveryOf = (type: string): Delivery => {
      if (!Object.hasOwn(toClient, type)) throw new Error(`${this.name} has no message "${type}" to send.`)
      return toClient[type].delivery
    }
    const sendTo = (playerId: string, type: string, data: unknown): void => {
      if (this.status !== 'playing' || !this.active.has(playerId)) return
      this.options.transport.send(playerId, this.runId, type, data, deliveryOf(type))
    }
    return {
      runId: this.runId,
      players: this.players,
      activePlayerIds: () => [...this.active],
      now: () => this.timers.now() - this.startedAt,
      send: sendTo,
      broadcast: (type, data) => {
        for (const playerId of this.active) sendTo(playerId, type, data)
      },
      after: (ms, callback) => {
        if (this.status !== 'playing') return () => {}
        const cancel = this.timers.after(ms, () => {
          this.cancels.delete(cancel)
          this.guard(callback)
        })
        this.cancels.add(cancel)
        return () => {
          cancel()
          this.cancels.delete(cancel)
        }
      },
      finish: (standings) => this.finish(standings),
      random: this.options.random ?? Math.random,
    }
  }

  private sendSnapshot(): void {
    const game = this.game
    if (this.status !== 'playing' || !game?.snapshot || !this.minigame.info.protocol.snapshot) return
    let data: unknown
    this.guard(() => {
      data = game.snapshot?.()
    })
    if (this.status !== 'playing') return
    // The time of the state it shows: the last tick's, for a minigame that ticks.
    const serverTime = this.ticking ? this.stateTime : this.timers.now()
    for (const playerId of this.active) this.options.transport.snapshot(playerId, this.runId, serverTime, data)
  }

  private track(cancel: () => void): void {
    this.cancels.add(cancel)
  }

  private clearTimers(): void {
    for (const cancel of this.cancels) cancel()
    this.cancels.clear()
  }

  // Runs the minigame's own code. If it throws, the run stops and says so, rather than taking the server down.
  private guard(run: () => void): void {
    try {
      run()
    } catch (error) {
      this.fail(error)
    }
  }

  private fail(error: unknown): void {
    if (this.status !== 'loading' && this.status !== 'playing') return
    this.status = 'stopped'
    this.clearTimers()
    this.options.onError(error)
  }
}
