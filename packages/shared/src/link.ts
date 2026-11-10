import type { Delivery } from './minigame.js'
import {
  ACKED_TIMEOUT_MS,
  AckedEnvelopeSchema,
  EVENTS,
  MessageEnvelopeSchema,
  SnapshotEnvelopeSchema,
  type AckedEnvelope,
} from './protocol.js'
import { parseIdentifiedMessage, ReliableMessenger } from './reliable-messages.js'

// One end of a game connection, as minigames use it: messages go out by the delivery each one asks for, and come in
// once each, whichever way they were sent. The server has one for each player's connection, and the page one for its
// own. Nothing here knows what a minigame is: it carries a run id, a type and data, and the caller checks them.

export type LinkChannel = {
  emit(event: string, data: unknown, options?: { reliable?: boolean }): void
  on(event: string, callback: (data: unknown) => void): void
}

export type LinkHandlers = {
  message(runId: number, type: string, data: unknown): void
  snapshot?(runId: number, serverTime: number, data: unknown): void
}

export type LinkOptions = {
  ackTimeoutMs?: number
  // Called once for an acknowledged message that has gone unacknowledged for `ackTimeoutMs`. It is still sent again.
  onAckTimeout?: (runId: number, type: string) => void
  now?: () => number
  // How a stream's next send is put off. Returns how to call it off.
  schedule?: (callback: () => void, delayMs: number) => () => void
}

type Stream = {
  runId: number
  data: unknown
  lastSentAt: number
  cancel?: () => void
}

// How many acknowledged messages a link remembers having handled, to drop the copies of each. Far more than can be in
// flight at once.
const HANDLED_MEMORY = 512

const defaultSchedule = (callback: () => void, delayMs: number): (() => void) => {
  const timer = setTimeout(callback, delayMs)
  return () => clearTimeout(timer)
}

export class MinigameLink {
  private readonly messenger: ReliableMessenger<AckedEnvelope>
  private readonly streams = new Map<string, Stream>()
  private readonly handled = new Set<number>()
  private readonly now: () => number
  private readonly schedule: NonNullable<LinkOptions['schedule']>
  private nextSeq = 1
  private closed = false

  constructor(
    private readonly channel: LinkChannel,
    handlers: LinkHandlers,
    options: LinkOptions = {},
  ) {
    this.now = options.now ?? (() => performance.now())
    this.schedule = options.schedule ?? defaultSchedule
    this.messenger = new ReliableMessenger<AckedEnvelope>({
      channel,
      messageEvent: EVENTS.acked,
      acknowledgementEvent: EVENTS.ack,
      timeoutMs: options.ackTimeoutMs ?? ACKED_TIMEOUT_MS,
      parseAcknowledgement: parseIdentifiedMessage,
      onTimeout: (envelope) => options.onAckTimeout?.(envelope.runId, envelope.type),
    })

    channel.on(EVENTS.message, (raw) => {
      if (this.closed) return
      const parsed = MessageEnvelopeSchema.safeParse(raw)
      if (parsed.success) handlers.message(parsed.data.runId, parsed.data.type, parsed.data.data)
    })

    channel.on(EVENTS.acked, (raw) => {
      if (this.closed) return
      const parsed = AckedEnvelopeSchema.safeParse(raw)
      if (!parsed.success) return
      const { id, seq, runId, type, data } = parsed.data
      // Every copy is acknowledged, since the acknowledgement of the first can be lost too; only the first is handled.
      channel.emit(EVENTS.ack, { id, seq })
      if (this.handled.has(seq)) return
      this.remember(seq)
      handlers.message(runId, type, data)
    })

    channel.on(EVENTS.snapshot, (raw) => {
      if (this.closed || !handlers.snapshot) return
      const parsed = SnapshotEnvelopeSchema.safeParse(raw)
      if (parsed.success) handlers.snapshot(parsed.data.runId, parsed.data.serverTime, parsed.data.data)
    })
  }

  // How many acknowledged messages are still waiting for their acknowledgement.
  get unacknowledged(): number {
    return this.messenger.size
  }

  send(runId: number, type: string, data: unknown, how: Delivery): void {
    if (this.closed) return
    switch (how.mode) {
      case 'unreliable':
        this.channel.emit(EVENTS.message, { runId, type, data })
        return
      case 'reliable':
        this.channel.emit(EVENTS.message, { runId, type, data }, { reliable: true })
        return
      case 'acked': {
        const seq = this.nextSeq++
        this.messenger.send({ id: String(seq), seq, runId, type, data })
        return
      }
      case 'latest':
        this.stream(runId, type, data, how.hz)
        return
    }
  }

  sendSnapshot(runId: number, serverTime: number, data: unknown): void {
    if (!this.closed) this.channel.emit(EVENTS.snapshot, { runId, serverTime, data })
  }

  // Drops whatever streams are waiting to be sent (a minigame that ended has nothing more to say).
  cancelStreams(): void {
    for (const stream of this.streams.values()) stream.cancel?.()
    this.streams.clear()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.cancelStreams()
    this.messenger.close()
  }

  // The newest value goes now if the last one went long enough ago, and otherwise when it is time; anything set in
  // between replaces it.
  private stream(runId: number, type: string, data: unknown, hz: number): void {
    const intervalMs = 1000 / hz
    let stream = this.streams.get(type)
    if (!stream) {
      stream = { runId, data, lastSentAt: Number.NEGATIVE_INFINITY }
      this.streams.set(type, stream)
    }
    stream.runId = runId
    stream.data = data
    if (stream.cancel) return
    const waitMs = stream.lastSentAt + intervalMs - this.now()
    const flush = (): void => {
      const current = this.streams.get(type)
      if (!current || this.closed) return
      current.cancel = undefined
      current.lastSentAt = this.now()
      this.channel.emit(EVENTS.message, { runId: current.runId, type, data: current.data })
    }
    if (waitMs <= 0) flush()
    else stream.cancel = this.schedule(flush, waitMs)
  }

  private remember(seq: number): void {
    this.handled.add(seq)
    if (this.handled.size <= HANDLED_MEMORY) return
    const oldest = this.handled.values().next()
    if (!oldest.done) this.handled.delete(oldest.value)
  }
}
