import type { AnyClientMinigame } from './minigame-client.ts'

// The page half of every minigame in the catalog (packages/shared/src/minigames/catalog.ts), by id. Each is loaded
// only when it is picked, so a party with many minigames still opens quickly.
const loaders: Readonly<Record<string, () => Promise<{ default: AnyClientMinigame }>>> = {
  'exact-time': () => import('./exact-time.ts'),
  'quick-draw': () => import('./quick-draw.ts'),
  'circle-draw': () => import('./circle-draw.ts'),
  estimation: () => import('./estimation.ts'),
  'color-mixer': () => import('./color-mixer.ts'),
  'coin-rush': () => import('./coin-rush.ts'),
  crumble: () => import('./crumble.ts'),
  slingshot: () => import('./slingshot.ts'),
  'robot-rumble': () => import('./robot-rumble.ts'),
  'tug-of-war': () => import('./tug-of-war.ts'),
  stack: () => import('./stack.ts'),
  'ring-out': () => import('./ring-out.ts'),
  crossfire: () => import('./crossfire.ts'),
  'dodge-run': () => import('./dodge-run.ts'),
  'duck-shoot': () => import('./duck-shoot.ts'),
  tanks: () => import('./tanks.ts'),
  'chaos-circuit': () => import('./chaos-circuit.ts'),
  'color-clash': () => import('./color-clash.ts'),
  'echo-sequence': () => import('./echo-sequence.ts'),
  'hammer-throw': () => import('./hammer-throw.ts'),
  'coin-recall': () => import('./coin-recall.ts'),
  'bumper-cars': () => import('./bumper-cars.ts'),
  'pack-it': () => import('./pack-it.ts'),
  'two-cars': () => import('./two-cars.ts'),
  dodgeball: () => import('./dodgeball.ts'),
}

export const clientMinigameIds: readonly string[] = Object.keys(loaders)

export async function loadClientMinigame(id: string): Promise<AnyClientMinigame> {
  const load = Object.hasOwn(loaders, id) ? loaders[id] : undefined
  if (!load) throw new Error(`This page has no minigame "${id}". Reload it to get the newest version.`)
  return (await load()).default
}
