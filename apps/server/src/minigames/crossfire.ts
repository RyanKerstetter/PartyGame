import {
  arenaRadius,
  beamWidth,
  crossfire,
  CROSSFIRE_AIM_MS,
  CROSSFIRE_FIRE_MS,
  CROSSFIRE_INTRO_MS,
  CROSSFIRE_MAX_TURNS,
  CROSSFIRE_MOVE_MS,
  CROSSFIRE_PAUSE_MS,
  CROSSFIRE_REVEAL_MS,
  CROSSFIRE_SLACK_MS,
  crossfireReach,
  crossfireStarts,
  keepInside,
  rankCrossfire,
  runTurn,
  type Point,
} from '../../../../packages/shared/src/minigames/crossfire.js'
import { defineServerMinigame } from '../minigame.js'

// Where they stand (nowhere, before the first turn), and in which turn they went out, or null while they are standing.
type Player = { at: Point | null; outTurn: number | null }

// Crossfire on the server: it runs the turns. Each one, it closes the arena in (moving in anyone it closes in on), collects
// everyone's plan (until all are in or the time is up), moves everyone and fires the beams, and waits for the pages to
// have shown it before the next. Everyone fires: someone with no plan when the time is up stays put and fires at random.
export default defineServerMinigame(crossfire, (ctx) => {
  const fallbacks = new Map(ctx.players.map((player, index) => [player.id, crossfireStarts(ctx.players.length)[index]]))
  const players = new Map<string, Player>(ctx.players.map((player) => [player.id, { at: null, outTurn: null }]))
  const present = new Set(ctx.players.map((player) => player.id))
  let turn = 0
  let planning = false
  let over = false
  let plans = new Map<string, { n: number; x: number; y: number; angle: number }>()
  let cancelDeadline: () => void = () => {}

  const standing = (): string[] => [...players].filter(([id, player]) => player.outTurn === null && present.has(id)).map(([id]) => id)

  const end = (): void => {
    if (over) return
    over = true
    // Anyone who left is not ranked.
    const ranked = ctx.players.filter((player) => present.has(player.id))
    ctx.finish(rankCrossfire(ranked.map((player) => ({ playerId: player.id, outTurn: players.get(player.id)?.outTurn ?? null }))))
  }

  const startTurn = (): void => {
    if (over) return
    if (standing().length <= 1 || turn >= CROSSFIRE_MAX_TURNS) {
      end()
      return
    }
    turn += 1
    planning = true
    plans = new Map()
    // The arena closes in, and takes anyone near its edge in with it.
    const radius = arenaRadius(turn)
    for (const id of standing()) {
      const player = players.get(id)!
      if (player.at) player.at = keepInside(player.at, radius)
    }
    ctx.broadcast('turn', {
      turn,
      aimMs: CROSSFIRE_AIM_MS,
      radius,
      reach: crossfireReach(turn),
      beamWidth: beamWidth(turn),
      players: standing().map((id) => ({ id, x: players.get(id)!.at?.x ?? null, y: players.get(id)!.at?.y ?? null })),
    })
    cancelDeadline = ctx.after(CROSSFIRE_AIM_MS + CROSSFIRE_SLACK_MS, resolve)
  }

  // Everyone moves, and everyone fires, at once.
  const resolve = (): void => {
    if (!planning || over) return
    planning = false
    cancelDeadline()
    const results = runTurn(turn, standing().map((id) => {
      const at = players.get(id)!.at
      // Someone who did not plan stays where they are (the first turn, where they were put) and fires at random.
      const spot = at ?? fallbacks.get(id)!
      return { id, at, plan: plans.get(id) ?? { x: spot.x, y: spot.y, angle: (ctx.random() * 2 - 1) * Math.PI } }
    }))
    for (const result of results) {
      const player = players.get(result.id)!
      player.at = result.at
      if (result.out) player.outTurn = turn
    }
    ctx.broadcast('fire', {
      turn,
      beamWidth: beamWidth(turn),
      players: results.map((result) => ({
        id: result.id,
        fromX: result.from?.x ?? null,
        fromY: result.from?.y ?? null,
        x: result.at.x,
        y: result.at.y,
        angle: result.angle,
        hit: result.hit,
        out: result.out,
      })),
    })
    ctx.after(CROSSFIRE_REVEAL_MS + CROSSFIRE_MOVE_MS + CROSSFIRE_FIRE_MS + CROSSFIRE_PAUSE_MS, startTurn)
  }

  return {
    start() {
      ctx.after(CROSSFIRE_INTRO_MS, startTurn)
    },
    message(playerId, message) {
      if (!planning || message.type !== 'plan' || message.data.turn !== turn || !standing().includes(playerId)) return
      const { n, x, y, angle } = message.data
      const previous = plans.get(playerId)
      if (previous && previous.n >= n) return
      plans.set(playerId, { n, x, y, angle })
      if (!previous) ctx.broadcast('planned', { turn, playerId })
      if (standing().every((id) => plans.has(id))) resolve()
    },
    playerLeft(playerId) {
      present.delete(playerId)
      // Between turns, the next turn sees who is left.
      if (over || !planning) return
      if (standing().length <= 1) end()
      else if (standing().every((id) => plans.has(id))) resolve()
    },
  }
})
