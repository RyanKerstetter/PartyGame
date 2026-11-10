import type { MinigameInfo, Protocol } from '../minigame.js'
import { circleDraw } from './circle-draw.js'
import { coinRush } from './coin-rush.js'
import { crumble } from './crumble.js'
import { slingshot } from './slingshot.js'
import { exactTime } from './exact-time.js'

// Every minigame there is, in the order the picker shows them. A new one is added here, and its server half to
// apps/server/src/minigames/index.ts and its page half to apps/client/src/minigames/index.ts (a test checks that all
// three lists agree).
export const MINIGAMES: readonly MinigameInfo<Protocol>[] = [exactTime, circleDraw, coinRush, crumble, slingshot]

const byId = new Map(MINIGAMES.map((minigame) => [minigame.id, minigame]))

export function getMinigame(id: string): MinigameInfo<Protocol> | undefined {
  return byId.get(id)
}

export function isMinigameId(value: unknown): value is string {
  return typeof value === 'string' && byId.has(value)
}

// Why a minigame cannot be played by this many players, if it cannot.
export function playerCountProblem(minigame: MinigameInfo<Protocol>, players: number): string | undefined {
  if (players < minigame.minPlayers) {
    return `${minigame.name} needs at least ${minigame.minPlayers} player${minigame.minPlayers === 1 ? '' : 's'}.`
  }
  if (players > minigame.maxPlayers) return `${minigame.name} is for at most ${minigame.maxPlayers} players.`
  return undefined
}

export function playerCountText(minigame: MinigameInfo<Protocol>): string {
  const { minPlayers: min, maxPlayers: max } = minigame
  return min === max ? `${min} player${min === 1 ? '' : 's'}` : `${min}–${max} players`
}
