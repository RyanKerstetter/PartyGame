import {
  dropBlock,
  rankStack,
  slideLeft,
  STACK_BASE,
  STACK_COUNTDOWN_MS,
  STACK_MAX_MS,
  STACK_SLACK_MS,
  stack,
  type Block,
} from '../../../../packages/shared/src/minigames/stack.js'
import { defineServerMinigame } from '../minigame.js'

type Tower = {
  blocks: Block[]
  // How long its blocks have slid, all told.
  usedMs: number
  out: boolean
  // Drops that arrived before the one before them, by layer.
  waiting: Map<number, number>
}

// Tower Stack on the server: it keeps everyone's tower, works out where each dropped block lands, and tells everyone.
export default defineServerMinigame(stack, (ctx) => {
  const towers = new Map<string, Tower>(ctx.players.map((player) => [
    player.id,
    { blocks: [STACK_BASE], usedMs: 0, out: false, waiting: new Map() },
  ]))
  let roundSentAt = 0
  let over = false

  const end = (): void => {
    if (over) return
    over = true
    ctx.finish(rankStack([...towers].map(([playerId, tower]) => ({ playerId, height: tower.blocks.length - 1 }))))
  }
  const everyoneOut = (): boolean => ctx.activePlayerIds().every((id) => towers.get(id)?.out ?? true)

  // Drops each block that is next, in order.
  const build = (playerId: string, tower: Tower): void => {
    for (;;) {
      const layer = tower.blocks.length
      const claimed = tower.waiting.get(layer)
      if (tower.out || claimed === undefined) return
      tower.waiting.delete(layer)
      // No player can have taken longer than the server has been going since GO, or than the time there is.
      const sinceGo = ctx.now() - roundSentAt - STACK_COUNTDOWN_MS + STACK_SLACK_MS
      const left = Math.min(sinceGo, STACK_MAX_MS + STACK_SLACK_MS) - tower.usedMs
      if (left < 0) return
      const ms = Math.min(claimed, left)
      tower.usedMs += ms
      const below = tower.blocks[tower.blocks.length - 1]
      const at = slideLeft(layer, below.width, ms)
      const drop = dropBlock(below, at)
      if (drop.block) tower.blocks.push(drop.block)
      else tower.out = true
      ctx.broadcast('placed', {
        playerId,
        layer,
        left: drop.block?.left ?? at,
        width: drop.block?.width ?? 0,
        perfect: drop.perfect,
      })
    }
  }

  return {
    start() {
      roundSentAt = ctx.now()
      ctx.broadcast('round', { countdownMs: STACK_COUNTDOWN_MS, maxMs: STACK_MAX_MS })
      ctx.after(STACK_COUNTDOWN_MS + STACK_MAX_MS + STACK_SLACK_MS * 2, end)
    },
    message(playerId, message) {
      const tower = towers.get(playerId)
      if (over || !tower || tower.out || message.type !== 'drop') return
      const { layer, ms } = message.data
      // An old one, or one so far ahead it cannot be real.
      if (layer < tower.blocks.length || layer > tower.blocks.length + 100) return
      tower.waiting.set(layer, ms)
      build(playerId, tower)
      if (everyoneOut()) end()
    },
    playerLeft() {
      if (!over && everyoneOut()) end()
    },
  }
})
