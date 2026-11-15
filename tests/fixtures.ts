import type { Timers } from '../apps/server/src/minigame-run.ts'
import { Logger } from '../apps/server/src/log.ts'

type Task = { at: number; every?: number; run: () => void }

// Timers that only move when told to, so a test can say exactly what happens when.
export class FakeTimers implements Timers {
  time = 0
  private readonly tasks = new Set<Task>()

  now(): number {
    return this.time
  }

  after(ms: number, run: () => void): () => void {
    const task: Task = { at: this.time + ms, run }
    this.tasks.add(task)
    return () => this.tasks.delete(task)
  }

  every(ms: number, run: () => void): () => void {
    const task: Task = { at: this.time + ms, every: ms, run }
    this.tasks.add(task)
    return () => this.tasks.delete(task)
  }

  get pending(): number {
    return this.tasks.size
  }

  // Moves the clock on by `ms`, running everything that falls due on the way, in order.
  advance(ms: number): void {
    const end = this.time + ms
    for (;;) {
      let next: Task | undefined
      for (const task of this.tasks) if (task.at <= end && (!next || task.at < next.at)) next = task
      if (!next) break
      this.time = next.at
      if (next.every) next.at += next.every
      else this.tasks.delete(next)
      next.run()
    }
    this.time = end
  }
}

// A page that is running sends its player's input every frame, which is what keeps the server from deciding the page has
// gone quiet (see apps/server/src/input-watch.ts). This does the same on the fake clock: `set` an input and it is sent
// at once and again every 50 ms, until another is set or the stream is stopped. (A test that wants a page to go quiet
// stops the stream.)
export function streamInput(timers: FakeTimers, send: (data: any) => void, everyMs = 50): { set(data: unknown): void; stop(): void } {
  let current: unknown
  const cancel = timers.every(everyMs, () => {
    if (current !== undefined) send(current)
  })
  return {
    set(data) {
      current = data
      send(data)
    },
    stop: cancel,
  }
}

// A channel whose two ends are joined: what one emits, the other hears (at once, or when `deliver` is called).
export class LoopbackChannel {
  readonly sent: Array<{ event: string; data: unknown; reliable: boolean }> = []
  peer: LoopbackChannel | undefined
  held = false
  private readonly handlers = new Map<string, Array<(data: unknown) => void>>()
  private readonly queue: Array<{ event: string; data: unknown }> = []

  static pair(): [LoopbackChannel, LoopbackChannel] {
    const a = new LoopbackChannel()
    const b = new LoopbackChannel()
    a.peer = b
    b.peer = a
    return [a, b]
  }

  emit(event: string, data: unknown, options?: { reliable?: boolean }): void {
    this.sent.push({ event, data, reliable: Boolean(options?.reliable) })
    const copy = structuredClone(data)
    if (this.held) this.queue.push({ event, data: copy })
    else this.peer?.receive(event, copy)
  }

  on(event: string, callback: (data: unknown) => void): void {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), callback])
  }

  // Delivers what was held back, or drops it.
  deliver(): void {
    for (const { event, data } of this.queue.splice(0)) this.peer?.receive(event, data)
  }

  drop(): void {
    this.queue.length = 0
  }

  receive(event: string, data: unknown): void {
    for (const handler of this.handlers.get(event) ?? []) handler(data)
  }

  sentOf(event: string): unknown[] {
    return this.sent.filter((entry) => entry.event === event).map((entry) => entry.data)
  }
}

export function silentLogger(): { log: Logger; lines: string[] } {
  const lines: string[] = []
  return { log: new Logger((_level, line) => lines.push(line)), lines }
}
