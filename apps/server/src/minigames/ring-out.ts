import {
  launchVelocity,
  outMoments,
  outTime,
  rankRing,
  RING_AIM_MS,
  RING_INTRO_MS,
  RING_MAX_TURNS,
  RING_PAUSE_MS,
  RING_REVEAL_MS,
  RING_SHRINK_MS,
  RING_SLACK_MS,
  ringOut,
  ringRadius,
  ringStarts,
  simulateTurn,
  turnMs,
} from '../../../../packages/shared/src/minigames/ring-out.js'
import { defineServerMinigame } from '../minigame.js'

// When they went out (see outTime), or null while they are standing.
type Player = { x: number; y: number; outAt: number | null }

// Ring Out on the server: it runs the turns. Each one, it collects everyone's aim (until all are in or the time is
// up), runs the turn, shrinks the platform, and waits for the pages to have shown it before the next.
export default defineServerMinigame(ringOut, (ctx) => {
  const starts = ringStarts(ctx.players.length)
  const players = new Map<string, Player>(ctx.players.map((player, index) => [player.id, { ...starts[index], outAt: null }]))
  const present = new Set(ctx.players.map((player) => player.id))
  let turn = 0
  let aiming = false
  let over = false
  let aims = new Map<string, { n: number; x: number; y: number }>()
  let cancelDeadline: () => void = () => {}

  const standing = (): string[] => [...players].filter(([id, player]) => player.outAt === null && present.has(id)).map(([id]) => id)

  const end = (): void => {
    if (over) return
    over = true
    // Anyone who left is not ranked.
    const ranked = ctx.players.filter((player) => present.has(player.id))
    ctx.finish(rankRing(ranked.map((player) => ({ playerId: player.id, outAt: players.get(player.id)?.outAt ?? null }))))
  }

  const startTurn = (): void => {
    if (over) return
    if (standing().length <= 1 || turn >= RING_MAX_TURNS) {
      end()
      return
    }
    turn += 1
    aiming = true
    aims = new Map()
    ctx.broadcast('turn', {
      turn,
      radius: ringRadius(turn),
      nextRadius: ringRadius(turn + 1),
      aimMs: RING_AIM_MS,
      players: standing().map((id) => ({ id, x: players.get(id)!.x, y: players.get(id)!.y })),
    })
    cancelDeadline = ctx.after(RING_AIM_MS + RING_SLACK_MS, resolve)
  }

  // Everyone launches at once.
  const resolve = (): void => {
    if (!aiming || over) return
    aiming = false
    cancelDeadline()
    const ids = standing()
    const radius = ringRadius(turn)
    const nextRadius = ringRadius(turn + 1)
    const start = ids.map((id) => ({ id, x: players.get(id)!.x, y: players.get(id)!.y, ...launchVelocity(aims.get(id)) }))
    const run = simulateTurn(start, radius)
    const moments = outMoments(run, radius, nextRadius)
    const ended = run.bodies.map((body, index) => {
      const player = players.get(body.id)!
      player.x = body.x
      player.y = body.y
      // Off the edge during the turn, or beyond the new edge once it has shrunk: when, to the step.
      const moment = moments[index]
      if (moment !== null) player.outAt = outTime(turn, moment)
      return { id: body.id, x: body.x, y: body.y, out: moment !== null }
    })
    ctx.broadcast('launch', { turn, radius, nextRadius, players: start, ended })
    ctx.after(RING_REVEAL_MS + turnMs(run) + RING_SHRINK_MS + RING_PAUSE_MS, startTurn)
  }

  return {
    start() {
      ctx.after(RING_INTRO_MS, startTurn)
    },
    message(playerId, message) {
      if (!aiming || message.type !== 'aim' || message.data.turn !== turn || !standing().includes(playerId)) return
      const { n, x, y } = message.data
      const previous = aims.get(playerId)
      if (previous && previous.n >= n) return
      aims.set(playerId, { n, x, y })
      if (!previous) ctx.broadcast('aimed', { turn, playerId })
      if (standing().every((id) => aims.has(id))) resolve()
    },
    playerLeft(playerId) {
      present.delete(playerId)
      // Between turns, the next turn sees who is left.
      if (over || !aiming) return
      if (standing().length <= 1) end()
      else if (standing().every((id) => aims.has(id))) resolve()
    },
  }
})
