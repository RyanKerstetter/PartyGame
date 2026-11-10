import {
  EVENTS,
  LOAD_TIMEOUT_MS,
  playerCountProblem,
  type MinigameLink,
  type PublicSession,
  type RunPlayer,
  type RunResults,
  type SessionPhase,
  type SessionState,
} from '../../../packages/shared/src/index.js'
import type { LogFields, Logger } from './log.js'
import type { AnyServerMinigame } from './minigame.js'
import { MinigameRun, systemTimers, type RunTransport, type Timers } from './minigame-run.js'

// A lobby's party, from when the leader starts it until they take everyone back to the lobby: the leader picks a
// minigame, everyone loads and plays it, the results are shown, and the leader picks again (or the same one again).
// It keeps every player's game connection, and tells each of them where the party is whenever that changes.
//
//   idle ──start──▶ picking ──pick──▶ loading ──everyone ready──▶ playing ──finish──▶ results
//                      ▲                 │                          │                   │
//                      └─────────────────┴──────── stop ────────────┴───────────────────┤
//                                                                                       └──pick──▶ loading
// `end` goes back to idle from anywhere.

export type SessionConnection = {
  readonly playerId: string
  emit(event: string, data: unknown, options?: { reliable?: boolean }): void
  readonly link: MinigameLink
}

export type SessionOptions = {
  lobbyCode: string
  minigames: ReadonlyMap<string, AnyServerMinigame>
  log: Logger
  timers?: Timers
  loadTimeoutMs?: number
  random?: () => number
}

export class PartySession {
  phase: SessionPhase = 'idle'
  // The minigame loading, playing, or whose results are up.
  run: MinigameRun | undefined
  lastResults: RunResults | undefined
  private notice: string | undefined
  private version = 0
  private nextRunId = 1
  private cancelLoadTimer: (() => void) | undefined
  private readonly connections = new Map<string, SessionConnection>()
  private readonly timers: Timers

  constructor(private readonly options: SessionOptions) {
    this.timers = options.timers ?? systemTimers
  }

  get connectedIds(): string[] {
    return [...this.connections.keys()]
  }

  // The leader starts the party: everyone goes to the minigame picker.
  start(): boolean {
    if (this.phase !== 'idle') return false
    this.setPhase('picking')
    return true
  }

  // The leader picks a minigame for these players, from the picker or the results of the last one. Why not, if not.
  pick(minigameId: string, players: RunPlayer[]): string | undefined {
    if (this.phase !== 'picking' && this.phase !== 'results') return 'A minigame is already on.'
    const minigame = this.options.minigames.get(minigameId)
    if (!minigame) return 'There is no such minigame.'
    const problem = playerCountProblem(minigame.info, players.length)
    if (problem) return problem

    this.stopRun()
    const run: MinigameRun = new MinigameRun({
      runId: this.nextRunId++,
      minigame,
      players,
      transport: this.transport,
      onFinish: (results) => this.finished(run, results),
      onError: (error) => this.crashed(run, error),
      timers: this.timers,
      random: this.options.random,
    })
    this.run = run
    this.cancelLoadTimer = this.timers.after(this.options.loadTimeoutMs ?? LOAD_TIMEOUT_MS, () => this.loadTimedOut(run))
    this.log('minigame picked', { minigame: minigame.info.id, run: run.runId, players: players.length })
    this.setPhase('loading')
    return undefined
  }

  // The leader calls off the minigame that is on (or leaves its results) for the picker.
  backToPicking(): boolean {
    if (this.phase === 'idle' || this.phase === 'picking') return false
    if (this.phase === 'loading' || this.phase === 'playing') this.log('minigame stopped', { minigame: this.run?.minigame.info.id })
    this.stopRun()
    this.setPhase('picking')
    return true
  }

  // Everyone goes back to the lobby.
  end(): boolean {
    if (this.phase === 'idle') return false
    this.stopRun()
    this.setPhase('idle')
    return true
  }

  // A player's page has loaded the minigame of this run.
  ready(playerId: string, runId: number): void {
    const run = this.run
    if (this.phase !== 'loading' || !run || run.runId !== runId || !run.markReady(playerId)) return
    if (run.allReady()) this.begin(run)
    else this.changed()
  }

  // A minigame message from a player, for the run it names (one for a run that is over is dropped).
  receive(playerId: string, runId: number, type: string, data: unknown): void {
    if (this.run?.runId === runId) this.run.receive(playerId, type, data)
  }

  // A player's game connection, which replaces any they had. They are told where the party is at once.
  connect(connection: SessionConnection): void {
    const previous = this.connections.get(connection.playerId)
    if (previous && previous !== connection) previous.link.close()
    this.connections.set(connection.playerId, connection)
    connection.emit(EVENTS.state, this.state(), { reliable: true })
  }

  // A player's game connection closed. They are out of the minigame that is on, and in the next one once their page
  // has connected again.
  disconnect(connection: SessionConnection): void {
    if (this.connections.get(connection.playerId) !== connection) return
    this.connections.delete(connection.playerId)
    connection.link.close()
    this.leaveRun(connection.playerId)
  }

  // A player left the lobby.
  removePlayer(playerId: string): void {
    const connection = this.connections.get(playerId)
    if (connection) {
      this.connections.delete(playerId)
      connection.link.close()
    }
    this.leaveRun(playerId)
  }

  // Where the party is, for the lobby's polling.
  publicSession(): PublicSession {
    const run = this.runShown()
    return {
      phase: this.phase,
      ...(run ? { minigameId: run.minigame.info.id } : {}),
      participantIds: run?.activeIds ?? [],
    }
  }

  // Where the party is, as every game connection is told it.
  state(): SessionState {
    const run = this.runShown()
    return {
      version: this.version,
      phase: this.phase,
      ...(run ? { run: { runId: run.runId, minigameId: run.minigame.info.id, players: [...run.players], activeIds: run.activeIds } } : {}),
      readyIds: this.phase === 'loading' && run ? run.readyIds : [],
      ...(this.phase === 'results' && this.lastResults ? { results: this.lastResults } : {}),
      ...(this.notice ? { notice: this.notice } : {}),
    }
  }

  private runShown(): MinigameRun | undefined {
    return this.phase === 'loading' || this.phase === 'playing' || this.phase === 'results' ? this.run : undefined
  }

  private readonly transport: RunTransport = {
    send: (playerId, runId, type, data, how) => this.connections.get(playerId)?.link.send(runId, type, data, how),
    snapshot: (playerId, runId, serverTime, data) => this.connections.get(playerId)?.link.sendSnapshot(runId, serverTime, data),
  }

  private begin(run: MinigameRun): void {
    this.cancelLoadTimer?.()
    this.cancelLoadTimer = undefined
    run.start()
    if (run.status !== 'playing') return
    this.log('minigame started', { minigame: run.minigame.info.id, run: run.runId, players: run.activeIds.length })
    this.setPhase('playing', this.notice)
  }

  // Whoever has not loaded the minigame by now sits it out, and it starts for the rest.
  private loadTimedOut(run: MinigameRun): void {
    if (this.run !== run || this.phase !== 'loading') return
    const dropped = run.dropUnready()
    if (run.activeIds.length === 0) {
      this.stopRun()
      this.setPhase('picking', 'Nobody loaded the minigame in time.')
      return
    }
    const names = dropped.map((player) => player.name)
    this.notice = names.length > 0
      ? `${names.join(', ')} did not load in time and ${names.length === 1 ? 'sits' : 'sit'} this one out.`
      : undefined
    this.begin(run)
  }

  private leaveRun(playerId: string): void {
    const run = this.run
    if (!run || !run.removePlayer(playerId)) return
    if (this.phase === 'loading') {
      if (run.activeIds.length === 0) {
        this.stopRun()
        this.setPhase('picking', 'Everyone left the minigame.')
      } else if (run.allReady()) this.begin(run)
      else this.changed()
    } else if (this.phase === 'playing') {
      if (run.activeIds.length === 0) {
        this.stopRun()
        this.setPhase('picking', 'Everyone left the minigame.')
      } else this.changed()
    }
  }

  private finished(run: MinigameRun, results: RunResults): void {
    if (this.run !== run) return
    this.lastResults = results
    const winners = results.standings.filter((standing) => standing.place === 1).map((standing) => this.nameIn(run, standing.playerId))
    this.log('minigame finished', { minigame: run.minigame.info.id, run: run.runId, winner: winners.join(', ') || 'none' })
    this.setPhase('results')
  }

  private crashed(run: MinigameRun, error: unknown): void {
    this.options.log.error('minigame crashed', { lobby: this.options.lobbyCode, minigame: run.minigame.info.id, run: run.runId }, error)
    if (this.run !== run) return
    this.stopRun()
    this.setPhase('picking', `${run.name} stopped because of an error on the server (see its log).`)
  }

  private stopRun(): void {
    this.cancelLoadTimer?.()
    this.cancelLoadTimer = undefined
    this.run?.stop()
    this.run = undefined
  }

  private setPhase(phase: SessionPhase, notice?: string): void {
    this.phase = phase
    this.notice = notice
    this.changed()
  }

  private changed(): void {
    this.version += 1
    const state = this.state()
    for (const connection of this.connections.values()) connection.emit(EVENTS.state, state, { reliable: true })
  }

  private nameIn(run: MinigameRun, playerId: string): string {
    return run.players.find((player) => player.id === playerId)?.name ?? playerId
  }

  private log(message: string, fields: LogFields): void {
    this.options.log.info(message, { lobby: this.options.lobbyCode, ...fields })
  }
}
