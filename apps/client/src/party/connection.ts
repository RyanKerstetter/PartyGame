import geckos from '@geckos.io/client'
import {
  EVENTS,
  lagConfigFromQuery,
  MinigameLink,
  PING_INTERVAL_MS,
  PongSchema,
  SessionStateSchema,
  withLag,
  type LagConfig,
  type SessionState,
} from '../../../../packages/shared/src/index.ts'
import { ClockSync } from '../clock.ts'

// The page's game connection for a party: opened when the party starts and closed when it goes back to the lobby, so
// one connection carries every minigame played in between. It says who the page is, hears where the party is, keeps
// an estimate of the server's clock, and carries the minigames' messages (see MinigameLink).

export type PartyConnectionOptions = {
  lobbyCode: string
  sessionId: string
  onState: (state: SessionState) => void
  onMessage: (runId: number, type: string, data: unknown) => void
  onSnapshot: (runId: number, serverTime: number, data: unknown) => void
  // How the connection is going, for the party's status line. An empty text means all is well.
  onStatus: (text: string, isError?: boolean) => void
}

export type PartyConnection = {
  readonly link: MinigameLink
  readonly clock: ClockSync
  ready(runId: number): void
  close(): void
}

export function connectToParty(options: PartyConnectionOptions): PartyConnection {
  // Open the page with ?lag=100&jitter=20&loss=0.05 to try a minigame over a poor connection, or change window.lag
  // in the console while it runs.
  const { channel, config } = withLag(
    // The dev and preview servers forward Geckos signaling (/.wrtc) from the page's own port.
    geckos({
      url: `${window.location.protocol}//${window.location.hostname}`,
      port: Number(window.location.port) || (window.location.protocol === 'https:' ? 443 : 80),
    }),
    lagConfigFromQuery(window.location.search),
  )
  ;(window as unknown as { lag: LagConfig }).lag = config

  const clock = new ClockSync()
  const link = new MinigameLink(channel, { message: options.onMessage, snapshot: options.onSnapshot })
  let joined = false
  let closed = false
  let lastVersion = -1

  const ping = (): void => {
    if (joined && !closed) channel.emit(EVENTS.ping, { clientTime: performance.now() })
  }

  options.onStatus('Connecting to the game server…')
  channel.onConnect((error) => {
    if (closed) return
    if (error) {
      options.onStatus(`Could not connect to the game server: ${error.message}`, true)
      return
    }
    channel.emit(EVENTS.join, { lobbyCode: options.lobbyCode, sessionId: options.sessionId }, { reliable: true })
  })

  channel.on(EVENTS.joined, () => {
    if (joined || closed) return
    joined = true
    options.onStatus('')
    ping()
  })

  channel.on(EVENTS.error, (data) => {
    const text = typeof data === 'object' && data !== null && 'message' in data && typeof data.message === 'string'
      ? data.message
      : 'The game server turned this page away.'
    options.onStatus(text, true)
  })

  channel.on(EVENTS.state, (data) => {
    if (closed) return
    const parsed = SessionStateSchema.safeParse(data)
    if (!parsed.success) {
      console.warn('The server sent a party state this page cannot read.', parsed.error)
      return
    }
    // An older state that arrived after a newer one says nothing new.
    if (parsed.data.version <= lastVersion) return
    lastVersion = parsed.data.version
    options.onState(parsed.data)
  })

  channel.on(EVENTS.pong, (data) => {
    const parsed = PongSchema.safeParse(data)
    if (parsed.success) clock.addSample(parsed.data.clientTime, parsed.data.serverTime, performance.now())
  })

  channel.onDisconnect(() => {
    if (!closed) options.onStatus('Lost the connection to the game server. Leave and rejoin the lobby to play again.', true)
  })

  const pingTimer = window.setInterval(ping, PING_INTERVAL_MS)

  return {
    link,
    clock,
    ready(runId) {
      if (!closed) channel.emit(EVENTS.ready, { runId }, { reliable: true })
    },
    close() {
      if (closed) return
      closed = true
      window.clearInterval(pingTimer)
      link.close()
      channel.close()
    },
  }
}
