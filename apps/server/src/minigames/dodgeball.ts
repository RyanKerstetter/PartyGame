import {
  assignTeams,
  ballHits,
  ballStarts,
  deflect,
  DODGE_COUNTDOWN_MS,
  DODGE_MAX_MS,
  DODGER_RADIUS,
  dodgeball,
  dodgerStarts,
  PICKUP_REACH,
  rankDodgeball,
  stepBall,
  stepDodger,
  THROW_COOLDOWN_MS,
  throwBall,
  type Ball,
  type Team,
  type Vector,
} from '../../../../packages/shared/src/minigames/dodgeball.js'
import { InputWatch } from '../input-watch.js'
import { defineServerMinigame } from '../minigame.js'

type Dodger = {
  team: Team
  position: Vector
  direction: Vector
  // How far the server has got through the player's movement inputs, for their page's prediction.
  seq: number
  appliedMs: number
  // The ball they hold, if any.
  holding: number | null
  outAt: number | null
  // The last press heard, and when they last threw.
  presses: number
  thrownAt: number
  hits: number
}

// A ball never moves further than this in one go, so a fast one cannot pass through someone between ticks.
const BALL_STEP_MS = 8

// Dodgeball on the server, which decides everything: it moves everyone, flies the balls, and decides every pick-up,
// throw and hit.
export default defineServerMinigame(dodgeball, (ctx) => {
  const teams = assignTeams(ctx.players.map((player) => player.id), ctx.random)
  const dodgers = new Map<string, Dodger>()
  for (const team of [0, 1] as const) {
    const members = ctx.players.filter((player) => teams.get(player.id) === team)
    const starts = dodgerStarts(team, members.length)
    members.forEach((player, index) => dodgers.set(player.id, {
      team,
      position: starts[index],
      direction: { x: 0, y: 0 },
      seq: 0,
      appliedMs: 0,
      holding: null,
      outAt: null,
      presses: 0,
      thrownAt: Number.NEGATIVE_INFINITY,
      hits: 0,
    }))
  }
  let balls: Ball[] = ballStarts(ctx.players.length)
  const endsAt = DODGE_COUNTDOWN_MS + DODGE_MAX_MS
  const watch = new InputWatch()
  const idle: Vector = { x: 0, y: 0 }
  let over = false

  const inGame = (): Array<[string, Dodger]> => [...dodgers].filter(([, dodger]) => dodger.outAt === null)
  const left = (team: Team): number => inGame().filter(([, dodger]) => dodger.team === team).length

  // A player is out: whatever they hold drops where they are.
  const putOut = (dodger: Dodger, now: number): void => {
    if (dodger.outAt !== null) return
    dodger.outAt = Math.round(now)
    if (dodger.holding !== null) {
      balls = balls.map((ball) => (ball.id === dodger.holding ? { ...ball, holder: null, x: dodger.position.x, y: dodger.position.y, vx: 0, vy: 0, live: false } : ball))
      dodger.holding = null
    }
  }

  const finish = (winner: Team | null): void => {
    if (over) return
    over = true
    ctx.finish(rankDodgeball([...dodgers].map(([playerId, dodger]) => ({
      playerId,
      team: dodger.team,
      out: dodger.outAt !== null,
      hits: dodger.hits,
    })), winner))
  }

  const checkEnd = (now: number): void => {
    const [a, b] = [left(0), left(1)]
    if (a === 0 || b === 0) finish(a === b ? null : a > 0 ? 0 : 1)
    else if (now >= endsAt) finish(a === b ? null : a > b ? 0 : 1)
  }

  // A press: a throw, if its player holds a ball (and has not just thrown).
  const press = (playerId: string, dodger: Dodger, angle: number, now: number): void => {
    if (dodger.holding === null || now < DODGE_COUNTDOWN_MS || now - dodger.thrownAt < THROW_COOLDOWN_MS) return
    const held = dodger.holding
    dodger.holding = null
    dodger.thrownAt = now
    balls = balls.map((ball) => (ball.id === held ? throwBall(ball, dodger.position, angle, playerId, dodger.team) : ball))
  }

  return {
    start() {},
    message(playerId, message) {
      const dodger = dodgers.get(playerId)
      if (over || !dodger || dodger.outAt !== null) return
      const now = ctx.now()
      if (message.type === 'input') {
        watch.hear(playerId, now)
        const { seq, x, y } = message.data
        if (seq <= dodger.seq) return
        dodger.seq = seq
        dodger.direction = { x, y }
        dodger.appliedMs = 0
        return
      }
      if (message.data.n <= dodger.presses) return
      dodger.presses = message.data.n
      press(playerId, dodger, message.data.angle, now)
      checkEnd(now)
    },
    tick(dtMs) {
      if (over) return
      const now = ctx.now()
      const ms = Math.min(now, endsAt) - Math.max(now - dtMs, DODGE_COUNTDOWN_MS)
      if (ms > 0) {
        for (const [id, dodger] of inGame()) {
          dodger.position = stepDodger(dodger.position, watch.stale(id, now) ? idle : dodger.direction, ms, dodger.team)
          dodger.appliedMs += ms
        }
        // The balls: held ones go with their holders; the rest fly, in small steps, hitting whoever they meet.
        for (let done = 0; done < ms; done += BALL_STEP_MS) {
          const part = Math.min(BALL_STEP_MS, ms - done)
          balls = balls.map((ball) => {
            if (ball.holder !== null) return ball
            let moved = stepBall(ball, part)
            for (const [, dodger] of inGame()) {
              if (!ballHits(moved, dodger.position, dodger.team)) continue
              // Hit: out, and it counts for the thrower.
              const thrower = moved.thrower === null ? undefined : dodgers.get(moved.thrower)
              if (thrower) thrower.hits += 1
              putOut(dodger, now)
              moved = deflect(moved)
              break
            }
            return moved
          })
        }
        // Empty hands pick up a dead ball they reach.
        for (const [id, dodger] of inGame()) {
          if (dodger.holding !== null) continue
          const ball = balls.find((each) => each.holder === null && !each.live && Math.hypot(each.x - dodger.position.x, each.y - dodger.position.y) <= PICKUP_REACH)
          if (!ball) continue
          dodger.holding = ball.id
          balls = balls.map((each) => (each.id === ball.id ? { ...each, holder: id, vx: 0, vy: 0 } : each))
        }
        // Held balls are where their holders are.
        balls = balls.map((ball) => {
          if (ball.holder === null) return ball
          const holder = dodgers.get(ball.holder)
          return holder ? { ...ball, x: holder.position.x, y: holder.position.y + DODGER_RADIUS * 0.4 } : { ...ball, holder: null }
        })
      }
      if (now >= DODGE_COUNTDOWN_MS) checkEnd(now)
    },
    snapshot() {
      const round = (value: number): number => Math.round(value * 100) / 100
      return {
        elapsedMs: Math.max(0, Math.round(ctx.now())),
        players: [...dodgers].map(([id, dodger]) => ({
          id,
          team: dodger.team,
          x: round(dodger.position.x),
          y: round(dodger.position.y),
          seq: dodger.seq,
          ms: Math.round(dodger.appliedMs),
          holding: dodger.holding !== null,
          outAt: dodger.outAt,
        })),
        balls: balls.map((ball) => ({ id: ball.id, x: round(ball.x), y: round(ball.y), live: ball.live, holder: ball.holder })),
      }
    },
    playerLeft(playerId) {
      const dodger = dodgers.get(playerId)
      if (dodger) putOut(dodger, ctx.now())
      dodgers.delete(playerId)
      balls = balls.map((ball) => (ball.holder === playerId ? { ...ball, holder: null, live: false } : ball))
      if (!over && ctx.now() >= DODGE_COUNTDOWN_MS) checkEnd(ctx.now())
    },
  }
})
