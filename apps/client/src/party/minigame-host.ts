import { getColor, type RunInfo, type RunPlayer } from '../../../../packages/shared/src/index.ts'
import { loadClientMinigame } from '../minigames/index.ts'
import type { AnyClientMinigame, MinigameClient, MinigameClientContext } from '../minigames/minigame-client.ts'
import { element } from '../ui/dom.ts'
import type { PartyConnection } from './connection.ts'

// One minigame on the page, from when it loads until the party moves on: it loads the minigame's code, mounts it on
// the stage, checks every message from the server against the minigame's protocol before handing it over, and sends
// the minigame's own messages the way its protocol says. A minigame that throws is reported in the console and the
// party carries on.

export type HostOptions = {
  stage: HTMLElement
  run: RunInfo
  me: RunPlayer
  connection: PartyConnection
}

export class MinigameHost {
  readonly runId: number
  private readonly root: HTMLElement
  private minigame: AnyClientMinigame | undefined
  private client: MinigameClient<any> | undefined
  private destroyed = false
  private startWanted = false
  private started = false
  private finishWanted = false
  private finishedCalled = false

  constructor(private readonly options: HostOptions) {
    this.runId = options.run.runId
    this.root = element('div', 'mg-root')
    options.stage.append(this.root)
  }

  // Loads and mounts the minigame. True once it is ready to play; false if the party moved on while it loaded.
  async mount(): Promise<boolean> {
    const minigame = await loadClientMinigame(this.options.run.minigameId)
    if (this.destroyed) return false
    this.minigame = minigame
    const client = await minigame.mount(this.context(minigame))
    if (this.destroyed) {
      this.guard(() => client.destroy())
      return false
    }
    this.client = client
    this.catchUp()
    return true
  }

  message(type: string, data: unknown): void {
    const { client, minigame } = this
    if (!client?.message || !minigame) return
    const { toClient } = minigame.info.protocol
    if (!Object.hasOwn(toClient, type)) {
      console.warn(`${minigame.info.name}: the server sent a message "${type}" that is not in its protocol.`)
      return
    }
    const parsed = toClient[type].schema.safeParse(data)
    if (!parsed.success) {
      console.warn(`${minigame.info.name}: the server sent a "${type}" this page cannot read.`, parsed.error)
      return
    }
    this.guard(() => client.message?.({ type, data: parsed.data }))
  }

  snapshot(serverTime: number, data: unknown): void {
    const { client, minigame } = this
    const spec = minigame?.info.protocol.snapshot
    if (!client?.snapshot || !spec) return
    const parsed = spec.schema.safeParse(data)
    if (!parsed.success) {
      console.warn(`${minigame.info.name}: the server sent a snapshot this page cannot read.`, parsed.error)
      return
    }
    this.guard(() => client.snapshot?.(parsed.data, serverTime))
  }

  // The minigame is on. Called again (as states arrive) it does nothing more.
  start(): void {
    this.startWanted = true
    this.catchUp()
  }

  finished(): void {
    this.finishWanted = true
    this.catchUp()
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    const client = this.client
    this.client = undefined
    if (client) this.guard(() => client.destroy())
    this.root.remove()
  }

  private catchUp(): void {
    const client = this.client
    if (!client) return
    if (this.startWanted && !this.started) {
      this.started = true
      this.guard(() => client.start?.())
    }
    if (this.finishWanted && !this.finishedCalled) {
      this.finishedCalled = true
      this.guard(() => client.finished?.())
    }
  }

  private context(minigame: AnyClientMinigame): MinigameClientContext<any> {
    const { run, me, connection } = this.options
    const playerOf = (playerId: string): RunPlayer | undefined => run.players.find((player) => player.id === playerId)
    return {
      root: this.root,
      runId: run.runId,
      me,
      players: run.players,
      send: (type: string, data: unknown) => {
        if (this.destroyed) return
        const { toServer } = minigame.info.protocol
        if (!Object.hasOwn(toServer, type)) throw new Error(`${minigame.info.name} has no message "${type}" to send.`)
        const parsed = toServer[type].schema.safeParse(data)
        if (!parsed.success) {
          console.error(`${minigame.info.name}: a "${type}" the server would not read was not sent.`, parsed.error)
          return
        }
        connection.link.send(run.runId, type, data, toServer[type].delivery)
      },
      serverNow: () => connection.clock.serverNow(),
      rttMs: () => connection.clock.rttMs,
      colorOf: (playerId) => getColor(playerOf(playerId)?.color ?? 0).hex,
      nameOf: (playerId) => playerOf(playerId)?.name ?? 'Someone',
    }
  }

  private guard(run: () => void): void {
    try {
      run()
    } catch (error) {
      console.error(`${this.minigame?.info.name ?? 'The minigame'} failed:`, error)
    }
  }
}
