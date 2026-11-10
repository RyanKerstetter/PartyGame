import {
  CRUMBLE_COUNTDOWN_MS,
  CRUMBLE_FALL_MS,
  CRUMBLE_MAX_MS,
  CRUMBLE_TILES,
  crumble,
  rankCrumble,
  spawnTiles,
  stepCrumble,
  tileAt,
  tileCenter,
  type Vector,
} from '../../../../packages/shared/src/minigames/crumble.js'
import { defineServerMinigame } from '../minigame.js'

// `seq` and `appliedMs` say how far the server has got through the player's inputs, for their page's prediction.
type Runner = { position: Vector; direction: Vector; seq: number; appliedMs: number; fellAt: number | null }

// Crumble on the server, which decides everything: it moves everyone on its tick, starts each tile's fall when
// someone first steps on it, and drops whoever is on a tile that has fallen.
export default defineServerMinigame(crumble, (ctx) => {
  const spawns = spawnTiles(ctx.players.length, ctx.random)
  const runners = new Map<string, Runner>(ctx.players.map((player, index) => [
    player.id,
    { position: tileCenter(spawns[index]), direction: { x: 0, y: 0 }, seq: 0, appliedMs: 0, fellAt: null },
  ]))
  // When each tile was first stepped on (ms into the run), or undefined while nobody has. It falls CRUMBLE_FALL_MS on.
  const steppedOn: Array<number | undefined> = new Array(CRUMBLE_TILES).fill(undefined)
  const endsAt = CRUMBLE_COUNTDOWN_MS + CRUMBLE_MAX_MS
  // Alone, play goes on until the player falls; together, until one is left.
  const enoughLeft = ctx.players.length > 1 ? 1 : 0

  const hasFallen = (tile: number, now: number): boolean => {
    const at = steppedOn[tile]
    return at !== undefined && at + CRUMBLE_FALL_MS <= now
  }
  const standing = (): Runner[] => [...runners.values()].filter((runner) => runner.fellAt === null)

  return {
    start() {},
    message(playerId, message) {
      const runner = runners.get(playerId)
      if (!runner || runner.fellAt !== null || message.type !== 'input') return
      // The same input comes many times (it is a stream), and an older one can arrive after a newer.
      const { seq, x, y } = message.data
      if (seq <= runner.seq) return
      runner.seq = seq
      runner.direction = { x, y }
      runner.appliedMs = 0
    },
    tick(dtMs) {
      const now = ctx.now()
      if (now < CRUMBLE_COUNTDOWN_MS) return
      // Only play moves anyone: none of the countdown, nothing past the end. The page predicts the same.
      const ms = Math.min(now, endsAt) - Math.max(now - dtMs, CRUMBLE_COUNTDOWN_MS)
      const at = Math.round(now)
      // The tiles everyone starts on are stood on from the moment play starts, not from the first tick after.
      const steppedAt = now - dtMs < CRUMBLE_COUNTDOWN_MS ? CRUMBLE_COUNTDOWN_MS : at
      for (const runner of standing()) {
        if (ms > 0) {
          runner.position = stepCrumble(runner.position, runner.direction, ms)
          runner.appliedMs += ms
        }
        const tile = tileAt(runner.position)
        if (hasFallen(tile, now)) runner.fellAt = at
        else steppedOn[tile] ??= steppedAt
      }
      if (now >= endsAt || standing().length <= enoughLeft) {
        const endedAt = Math.round(Math.min(now, endsAt))
        ctx.finish(rankCrumble([...runners].map(([playerId, runner]) => ({ playerId, fellAt: runner.fellAt })), endedAt))
      }
    },
    snapshot() {
      const now = ctx.now()
      const crumbling: Array<[number, number]> = []
      let fallen = ''
      steppedOn.forEach((at, tile) => {
        const gone = hasFallen(tile, now)
        fallen += gone ? '1' : '0'
        if (at !== undefined && !gone) crumbling.push([tile, at])
      })
      return {
        elapsedMs: Math.max(0, Math.round(now)),
        players: [...runners].map(([id, runner]) => ({
          id,
          x: Math.round(runner.position.x * 100) / 100,
          y: Math.round(runner.position.y * 100) / 100,
          seq: runner.seq,
          ms: Math.round(runner.appliedMs),
          fellAt: runner.fellAt,
        })),
        fallen,
        crumbling,
      }
    },
    playerLeft(playerId) {
      runners.delete(playerId)
    },
  }
})
