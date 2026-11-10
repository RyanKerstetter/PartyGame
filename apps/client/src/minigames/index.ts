import type { AnyClientMinigame } from './minigame-client.ts'

// The page half of every minigame in the catalog (packages/shared/src/minigames/catalog.ts), by id. Each is loaded
// only when it is picked, so a party with many minigames still opens quickly.
const loaders: Readonly<Record<string, () => Promise<{ default: AnyClientMinigame }>>> = {
  'exact-time': () => import('./exact-time.ts'),
  'circle-draw': () => import('./circle-draw.ts'),
  'coin-rush': () => import('./coin-rush.ts'),
  crumble: () => import('./crumble.ts'),
  slingshot: () => import('./slingshot.ts'),
}

export const clientMinigameIds: readonly string[] = Object.keys(loaders)

export async function loadClientMinigame(id: string): Promise<AnyClientMinigame> {
  const load = Object.hasOwn(loaders, id) ? loaders[id] : undefined
  if (!load) throw new Error(`This page has no minigame "${id}". Reload it to get the newest version.`)
  return (await load()).default
}
