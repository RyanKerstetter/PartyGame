import { z } from 'zod'

// What a minigame is, as both sides know it: its name and how many can play, and its protocol, which is every message
// it sends each way, what is in each (a zod schema, checked where it arrives) and how each one travels (its delivery).
// The server and the page each add their own half (apps/server/src/minigames, apps/client/src/minigames).

// ---------------------------------------------------------------------------- how a message travels

// Picked per message, by what losing or delaying that message would cost.
export type Delivery =
  // Sent once. It can be lost, or overtaken by a later one. For things sent often where a lost one is soon replaced.
  | { readonly mode: 'unreliable' }
  // A stream: only the newest value is kept, and it is sent unreliably at most `hz` times a second, however often it
  // is set. For a cursor, an input direction, anything the sender can set every frame.
  | { readonly mode: 'latest'; readonly hz: number }
  // Geckos' reliable option: the message is sent several times over about a second and a half, and the copies are
  // dropped where it arrives. Nearly always arrives, and soon. For events.
  | { readonly mode: 'reliable' }
  // Sent once, then again (further apart each time) until the other side says it has it, and handled only once
  // there. For what must arrive and is worth waiting for: a press, a drawing, a large reveal.
  | { readonly mode: 'acked' }

export const delivery = {
  unreliable: { mode: 'unreliable' } as Delivery,
  reliable: { mode: 'reliable' } as Delivery,
  acked: { mode: 'acked' } as Delivery,
  latest(hz: number): Delivery {
    if (!Number.isFinite(hz) || hz <= 0) throw new RangeError('A stream is sent a positive number of times a second.')
    return { mode: 'latest', hz }
  },
}

// ---------------------------------------------------------------------------- a minigame's protocol

export type MessageSpec<S extends z.ZodType = z.ZodType> = {
  readonly schema: S
  readonly delivery: Delivery
}

export function message<S extends z.ZodType>(schema: S, how: Delivery): MessageSpec<S> {
  return { schema, delivery: how }
}

export type MessageSpecs = Readonly<Record<string, MessageSpec>>

// The state a real-time game's server sends every player `hz` times a second, unreliably, newest wins. The page is
// handed each one with the server's time of the state in it, to draw between them. A minigame that ticks has its
// snapshots taken just after a tick (so `hz` can be at most its `tickHz`), with that tick's time.
export type SnapshotSpec<S extends z.ZodType = z.ZodType> = {
  readonly schema: S
  readonly hz: number
}

export type Protocol = {
  readonly toServer: MessageSpecs
  readonly toClient: MessageSpecs
  // Left out by a game that only sends events.
  readonly snapshot?: SnapshotSpec
}

export type MessageType<M extends MessageSpecs> = keyof M & string
// What a sender hands over, and what the receiver gets once the schema has read it (with its defaults filled in).
export type PayloadIn<M extends MessageSpecs, K extends MessageType<M>> = z.input<M[K]['schema']>
export type PayloadOut<M extends MessageSpecs, K extends MessageType<M>> = z.output<M[K]['schema']>
// One message of a set, as the receiver is handed it: `switch (message.type)` narrows `data`.
export type MessageOf<M extends MessageSpecs> = {
  [K in MessageType<M>]: { type: K; data: PayloadOut<M, K> }
}[MessageType<M>]
export type ToServer<P extends Protocol> = MessageOf<P['toServer']>
export type ToClient<P extends Protocol> = MessageOf<P['toClient']>
export type SnapshotIn<P extends Protocol> = P extends { snapshot: SnapshotSpec<infer S> } ? z.input<S> : never
export type SnapshotOut<P extends Protocol> = P extends { snapshot: SnapshotSpec<infer S> } ? z.output<S> : never

// ---------------------------------------------------------------------------- a minigame

export type MinigameInfo<P extends Protocol = Protocol> = {
  // How the code, the lobby and the address refer to it: lower case and dashes.
  readonly id: string
  readonly name: string
  // One line for the picker: what you do and how you win.
  readonly summary: string
  // How to play it, shown while it loads.
  readonly controls: string
  readonly minPlayers: number
  readonly maxPlayers: number
  // How many times a second the server's `tick` runs, for a game that moves on its own (0 for one that only moves on
  // messages and timers).
  readonly tickHz: number
  readonly protocol: P
}

const MINIGAME_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function defineMinigame<P extends Protocol>(info: MinigameInfo<P>): MinigameInfo<P> {
  if (!MINIGAME_ID.test(info.id)) throw new Error(`Minigame id "${info.id}" must be lower case words joined by dashes.`)
  if (!Number.isInteger(info.minPlayers) || info.minPlayers < 1 || info.maxPlayers < info.minPlayers) {
    throw new Error(`${info.id}: the player counts must be whole numbers with at least one player.`)
  }
  if (!Number.isFinite(info.tickHz) || info.tickHz < 0 || info.tickHz > 120) {
    throw new Error(`${info.id}: tickHz must be from 0 to 120.`)
  }
  const snapshotHz = info.protocol.snapshot?.hz
  if (snapshotHz !== undefined && (!Number.isFinite(snapshotHz) || snapshotHz <= 0 || snapshotHz > 60)) {
    throw new Error(`${info.id}: snapshots are sent from more than 0 to 60 times a second.`)
  }
  // A ticking minigame's snapshots are taken after its ticks, so there cannot be more of them.
  if (snapshotHz !== undefined && info.tickHz > 0 && snapshotHz > info.tickHz) {
    throw new Error(`${info.id}: snapshots cannot be sent more often than it ticks.`)
  }
  return info
}

// ---------------------------------------------------------------------------- who plays, and how they did

export const RunPlayerSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(24),
  // Their colour in the lobby (see PLAYER_COLORS), which every minigame draws them in.
  color: z.number().int().nonnegative(),
})
export type RunPlayer = z.infer<typeof RunPlayerSchema>

export const StandingSchema = z.object({
  playerId: z.string(),
  // 1 is first. Players who did equally well share a place.
  place: z.number().int().positive(),
  // What the place was decided by, if anything (a player who did not play has none).
  score: z.number().finite().nullable(),
  // How they did, in words: "4.412 s (+0.042)", "87.5 points".
  detail: z.string().max(200),
})
export type Standing = z.infer<typeof StandingSchema>
export const StandingsSchema = z.array(StandingSchema)

export const RunResultsSchema = z.object({
  runId: z.number().int().positive(),
  minigameId: z.string(),
  standings: StandingsSchema,
})
export type RunResults = z.infer<typeof RunResultsSchema>

export type Entry = { playerId: string; score: number | null; detail: string }

// Places from scores, best first. Equal scores share a place and the next place is skipped (1, 2, 2, 4), and players
// with no score come last, all on the place after the scored ones.
export function rankStandings(entries: readonly Entry[], better: 'higher' | 'lower'): Standing[] {
  const scored = entries.filter((entry): entry is Entry & { score: number } => entry.score !== null)
  const unscored = entries.filter((entry) => entry.score === null)
  scored.sort((a, b) => (better === 'higher' ? b.score - a.score : a.score - b.score))
  const standings: Standing[] = []
  scored.forEach((entry, index) => {
    const previous = standings[index - 1]
    const place = previous && previous.score === entry.score ? previous.place : index + 1
    standings.push({ ...entry, place })
  })
  for (const entry of unscored) standings.push({ ...entry, place: scored.length + 1 })
  return standings
}
