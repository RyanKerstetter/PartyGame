import { z } from 'zod'
import { LOBBY_CODE_LENGTH } from './lobby.js'
import { RunPlayerSchema, RunResultsSchema } from './minigame.js'

// What goes over the game connection (Geckos) once a lobby's party has started: the party's own messages, and the
// envelopes every minigame's messages travel in. The lobby itself (players, chat, the leader's choices) is the HTTP API.

export const EVENTS = {
  // Page → server: who this connection is. Server → page: that it worked, or why not.
  join: 'session:join',
  joined: 'session:joined',
  error: 'session:error',
  // Server → page: where the party is, whenever that changes.
  state: 'session:state',
  // Page → server: the minigame that is loading is ready to play on this page.
  ready: 'session:ready',
  // For the page's estimate of the server's clock.
  ping: 'session:ping',
  pong: 'session:pong',
  // A minigame message, sent unreliably or with Geckos' reliable option.
  message: 'mg',
  // A minigame message that is sent until the other side acknowledges it, and the acknowledgement.
  acked: 'mg:acked',
  ack: 'mg:ack',
  // A real-time minigame's state, from the server.
  snapshot: 'mg:snap',
} as const

// How long an acknowledged message waits for its acknowledgement before it is reported (it is sent again before then,
// a quarter of the way, and goes on being sent further apart).
export const ACKED_TIMEOUT_MS = 2_000
export const PING_INTERVAL_MS = 1_000
// How long the players of a minigame have to load it. Whoever has not by then sits it out.
export const LOAD_TIMEOUT_MS = 15_000

export const SessionPhaseSchema = z.enum(['idle', 'picking', 'loading', 'playing', 'results'])
export type SessionPhase = z.infer<typeof SessionPhaseSchema>

const RunIdSchema = z.number().int().positive()

export const SessionJoinSchema = z.object({
  lobbyCode: z.string().length(LOBBY_CODE_LENGTH),
  sessionId: z.string().min(1).max(100),
})

export const SessionJoinedSchema = z.object({
  playerId: z.string(),
})

export const RunInfoSchema = z.object({
  runId: RunIdSchema,
  minigameId: z.string(),
  // Who it started with, in the order they were in the lobby.
  players: z.array(RunPlayerSchema),
  // Those of them still in it: not someone who did not load it in time, left, or lost their connection.
  activeIds: z.array(z.string()),
})
export type RunInfo = z.infer<typeof RunInfoSchema>

export const SessionStateSchema = z.object({
  // Counts up with every change, so a state that arrives after a newer one is known to be old.
  version: z.number().int().nonnegative(),
  phase: SessionPhaseSchema,
  // The minigame that is loading, playing, or whose results are up.
  run: RunInfoSchema.optional(),
  // Who has loaded the minigame, while it loads.
  readyIds: z.array(z.string()),
  results: RunResultsSchema.optional(),
  // Something worth saying about the last change: who sat a minigame out, or why one stopped.
  notice: z.string().max(300).optional(),
})
export type SessionState = z.infer<typeof SessionStateSchema>

export const SessionReadySchema = z.object({ runId: RunIdSchema })

export const PingSchema = z.object({ clientTime: z.number().finite() })
export const PongSchema = z.object({ clientTime: z.number().finite(), serverTime: z.number().finite() })

// Every minigame message names the run it belongs to, so one that arrives after its minigame is over is dropped
// instead of being read by the next.
export const MessageEnvelopeSchema = z.object({
  runId: RunIdSchema,
  type: z.string().min(1).max(64),
  data: z.unknown(),
})
export type MessageEnvelope = z.infer<typeof MessageEnvelopeSchema>

export const AckedEnvelopeSchema = MessageEnvelopeSchema.extend({
  id: z.string(),
  seq: z.number().int().positive(),
})
export type AckedEnvelope = z.infer<typeof AckedEnvelopeSchema>

export const SnapshotEnvelopeSchema = z.object({
  runId: RunIdSchema,
  // The server's clock when the state was taken (see `ClockSync` on the page).
  serverTime: z.number().finite(),
  data: z.unknown(),
})
export type SnapshotEnvelope = z.infer<typeof SnapshotEnvelopeSchema>
