import type { AnyServerMinigame } from '../minigame.js'
import circleDraw from './circle-draw.js'
import coinRush from './coin-rush.js'
import crumble from './crumble.js'
import slingshot from './slingshot.js'
import exactTime from './exact-time.js'

// The server half of every minigame in the catalog (packages/shared/src/minigames/catalog.ts), by id.
export const serverMinigames: ReadonlyMap<string, AnyServerMinigame> = new Map(
  [exactTime, circleDraw, coinRush, crumble, slingshot].map((minigame) => [minigame.info.id, minigame]),
)
