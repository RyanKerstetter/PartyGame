import type {
  MessageType,
  MinigameInfo,
  PayloadIn,
  Protocol,
  RunPlayer,
  SnapshotOut,
  ToClient,
} from '../../../../packages/shared/src/index.ts'

// The page's half of a minigame: it is mounted into the stage when the minigame loads, draws it and takes the
// player's input, and is destroyed when the party moves on. It only ever talks to its own server half, through `ctx`.

export type MinigameClientContext<P extends Protocol> = {
  // Where the minigame draws: an empty box filling the screen under the party's bar. It is the minigame's alone.
  readonly root: HTMLElement
  readonly runId: number
  // The player on this page, and everyone in the minigame (with them).
  readonly me: RunPlayer
  readonly players: readonly RunPlayer[]
  // A message to the server, sent the way the protocol says it goes. Nothing is sent once the minigame is over.
  send<K extends MessageType<P['toServer']>>(type: K, data: PayloadIn<P['toServer'], K>): void
  // The page's estimate of the server's clock (`performance.now()` there), for snapshots' times.
  serverNow(): number
  // The last round trip to the server, in milliseconds.
  rttMs(): number
  colorOf(playerId: string): string
  nameOf(playerId: string): string
}

export type MinigameClient<P extends Protocol> = {
  // A message from the server, already checked against its schema. The first can come before `start`.
  message?(message: ToClient<P>): void
  // A real-time minigame's state, checked against its schema, with the server's time it was taken at.
  snapshot?(state: SnapshotOut<P>, serverTime: number): void
  // Everyone has loaded it and it is on.
  start?(): void
  // It is over, and the results are being shown beside it.
  finished?(): void
  // Take everything down: listeners, timers, animation frames. The stage is emptied after this.
  destroy(): void
}

export type ClientMinigame<P extends Protocol> = {
  readonly info: MinigameInfo<P>
  // Ready once it resolves: anything it needs to load (images, sounds) is loaded before the server is told it is ready.
  mount(ctx: MinigameClientContext<P>): MinigameClient<P> | Promise<MinigameClient<P>>
}

// Minigames of every protocol in one list (see `AnyServerMinigame` on the server).
export type AnyClientMinigame = ClientMinigame<any>

export function defineClientMinigame<P extends Protocol>(
  info: MinigameInfo<P>,
  mount: (ctx: MinigameClientContext<P>) => MinigameClient<P> | Promise<MinigameClient<P>>,
): AnyClientMinigame {
  return { info, mount }
}
