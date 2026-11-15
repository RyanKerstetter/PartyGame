import {
  checkLayout,
  makePuzzle,
  PACK_COUNTDOWN_MS,
  PACK_SLACK_MS,
  PACK_TIME_MS,
  packIt,
  rankPack,
  type Placement,
} from '../../../../packages/shared/src/minigames/pack-it.js'
import { newSeed } from '../../../../packages/shared/src/random.js'
import { defineServerMinigame } from '../minigame.js'

// What the server keeps of each player: the newest layout number it has taken, that layout and how much it covers, when
// they got to that much, and whether they have locked in.
type Packer = { n: number; placements: Placement[]; covered: number; reachedAt: number; locked: boolean }

// Pack It on the server: it makes the puzzle's seed, checks every layout a page sends against the puzzle, keeps the
// newest that is allowed, and tells everyone how much each player has covered. At the end of the time, or once everyone
// has locked in, the most covered wins.
export default defineServerMinigame(packIt, (ctx) => {
  const seed = newSeed(ctx.random)
  const puzzle = makePuzzle(seed)
  const packers = new Map<string, Packer>(ctx.players.map((player) => [player.id, { n: 0, placements: [], covered: 0, reachedAt: 0, locked: false }]))
  let roundSentAt = 0
  let over = false

  const end = (): void => {
    if (over) return
    over = true
    // Everyone's board as it ended, for all to see.
    ctx.broadcast('reveal', {
      players: [...packers].map(([playerId, packer]) => ({ playerId, covered: packer.covered, placements: packer.placements })),
    })
    ctx.finish(rankPack([...packers].map(([playerId, packer]) => ({ playerId, covered: packer.covered, reachedAt: packer.reachedAt })), puzzle.area))
  }

  return {
    start() {
      roundSentAt = ctx.now()
      ctx.broadcast('round', { seed, countdownMs: PACK_COUNTDOWN_MS, timeMs: PACK_TIME_MS })
      ctx.after(PACK_COUNTDOWN_MS + PACK_TIME_MS + PACK_SLACK_MS * 2, end)
    },
    message(playerId, message) {
      const packer = packers.get(playerId)
      if (over || !packer || packer.locked) return
      // Only while there is packing to be done (with a little allowance either side).
      const sinceRound = ctx.now() - roundSentAt
      if (sinceRound < PACK_COUNTDOWN_MS - PACK_SLACK_MS || sinceRound > PACK_COUNTDOWN_MS + PACK_TIME_MS + PACK_SLACK_MS) return
      if (message.data.n > packer.n) {
        const checked = checkLayout(puzzle, message.data.placements)
        packer.n = message.data.n
        // A layout that is not allowed (the page should never send one) changes nothing.
        if (checked.ok) packer.placements = message.data.placements
        if (checked.ok && checked.covered !== packer.covered) {
          packer.covered = checked.covered
          packer.reachedAt = Math.round(ctx.now())
          ctx.broadcast('covered', { playerId, covered: checked.covered })
        }
      }
      if (message.type !== 'done') return
      packer.locked = true
      ctx.broadcast('locked', { playerId })
      if ([...packers.values()].every((each) => each.locked)) end()
    },
    playerLeft(playerId) {
      packers.delete(playerId)
      if (!over && [...packers.values()].every((each) => each.locked)) end()
    },
  }
})
