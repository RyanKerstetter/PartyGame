import type { MinigameInfo, Protocol } from '../minigame.js'
import { bumperCars } from './bumper-cars.js'
import { chaosCircuit } from './chaos-circuit.js'
import { circleDraw } from './circle-draw.js'
import { coinRecall } from './coin-recall.js'
import { coinRush } from './coin-rush.js'
import { colorClash } from './color-clash.js'
import { colorMixer } from './color-mixer.js'
import { crossfire } from './crossfire.js'
import { crumble } from './crumble.js'
import { dodgeball } from './dodgeball.js'
import { dodgeRun } from './dodge-run.js'
import { duckShoot } from './duck-shoot.js'
import { echoSequence } from './echo-sequence.js'
import { estimation } from './estimation.js'
import { exactTime } from './exact-time.js'
import { hammerThrow } from './hammer-throw.js'
import { packIt } from './pack-it.js'
import { quickDraw } from './quick-draw.js'
import { ringOut } from './ring-out.js'
import { robotRumble } from './robot-rumble.js'
import { slingshot } from './slingshot.js'
import { stack } from './stack.js'
import { tanks } from './tanks.js'
import { tugOfWar } from './tug-of-war.js'
import { twoCars } from './two-cars.js'

// Every minigame there is, in the order the picker shows them. A new one is added here, and its server half to
// apps/server/src/minigames/index.ts and its page half to apps/client/src/minigames/index.ts (a test checks that all
// three lists agree).
export const MINIGAMES: readonly MinigameInfo<Protocol>[] = [
  exactTime,
  quickDraw,
  circleDraw,
  estimation,
  colorMixer,
  coinRush,
  crumble,
  slingshot,
  robotRumble,
  tugOfWar,
  stack,
  ringOut,
  crossfire,
  dodgeRun,
  duckShoot,
  tanks,
  chaosCircuit,
  colorClash,
  echoSequence,
  hammerThrow,
  coinRecall,
  bumperCars,
  packIt,
  twoCars,
  dodgeball,
]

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
