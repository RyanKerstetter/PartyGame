import type {
  MessageType,
  MinigameInfo,
  PayloadIn,
  Protocol,
  RunPlayer,
  SnapshotIn,
  Standing,
  ToServer,
} from '../../../packages/shared/src/index.js'

// The server's half of a minigame: it is made fresh for each play (a run), with a context to talk to the players
// through, and the run calls it as things happen. It decides who won, and says so with `ctx.finish`.

export type MinigameServerContext<P extends Protocol> = {
  readonly runId: number
  // Everyone the minigame started with.
  readonly players: readonly RunPlayer[]
  // Those of them still playing: a player who leaves the lobby or loses their connection is out.
  activePlayerIds(): string[]
  // Milliseconds since the minigame started.
  now(): number
  // A message to one player, or to everyone still playing, sent the way the protocol says it goes.
  send<K extends MessageType<P['toClient']>>(playerId: string, type: K, data: PayloadIn<P['toClient'], K>): void
  broadcast<K extends MessageType<P['toClient']>>(type: K, data: PayloadIn<P['toClient'], K>): void
  // Calls `callback` in `ms`, unless the minigame is over by then. Returns how to call it off.
  after(ms: number, callback: () => void): () => void
  // The minigame is over: these are the places. Anything after this is ignored.
  finish(standings: Standing[]): void
  random(): number
}

export type MinigameServer<P extends Protocol> = {
  // Everyone has loaded it: go.
  start(): void
  // A message from a player, already checked against its schema.
  message?(playerId: string, message: ToServer<P>): void
  // Called `info.tickHz` times a second, with how long it has been since the last.
  tick?(dtMs: number): void
  // The state to send everyone, for a protocol with snapshots, as often as it says (just after a tick, if it ticks).
  snapshot?(): SnapshotIn<P>
  playerLeft?(playerId: string): void
}

export type ServerMinigame<P extends Protocol> = {
  readonly info: MinigameInfo<P>
  create(ctx: MinigameServerContext<P>): MinigameServer<P>
}

// Minigames of every protocol in one list: what each one's messages are is checked where it is defined (see
// `defineServerMinigame`), and the run that plays it only passes along what the protocol's schemas have checked.
export type AnyServerMinigame = ServerMinigame<any>

export function defineServerMinigame<P extends Protocol>(
  info: MinigameInfo<P>,
  create: (ctx: MinigameServerContext<P>) => MinigameServer<P>,
): AnyServerMinigame {
  return { info, create }
}
