// The page's estimate of the server's clock, from pings: each pong says what the server's clock read when it answered,
// and that is taken to be halfway through the round trip. The sample with the shortest round trip of the last few is
// trusted most, since a delay that held up only one direction throws it off least.

export type ClockSample = { offset: number; rtt: number }

export class ClockSync {
  private readonly samples: ClockSample[] = []

  constructor(private readonly keep = 10) {}

  get synced(): boolean {
    return this.samples.length > 0
  }

  // How far the server's clock is ahead of this page's (0 until there is a sample).
  get offset(): number {
    let best: ClockSample | undefined
    for (const sample of this.samples) if (!best || sample.rtt < best.rtt) best = sample
    return best?.offset ?? 0
  }

  // The most recent round trip, or 0 before there is one.
  get rttMs(): number {
    return this.samples.at(-1)?.rtt ?? 0
  }

  addSample(clientSentAt: number, serverTime: number, clientReceivedAt: number): void {
    const rtt = Math.max(0, clientReceivedAt - clientSentAt)
    this.samples.push({ offset: serverTime + rtt / 2 - clientReceivedAt, rtt })
    if (this.samples.length > this.keep) this.samples.shift()
  }

  serverNow(clientNow = performance.now()): number {
    return clientNow + this.offset
  }
}
