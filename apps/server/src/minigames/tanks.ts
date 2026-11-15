import {
  muzzle,
  rankTanks,
  SHELL_BOUNCES,
  SHELL_LIFE_MS,
  SHELL_RADIUS,
  SHELL_SPEED,
  stepShell,
  stepTank,
  TANK_COUNTDOWN_MS,
  TANK_HP,
  TANK_MAX_MS,
  TANK_MAX_SHELLS,
  TANK_RADIUS,
  TANK_RELOAD_MS,
  TANK_RELOAD_SLACK_MS,
  tankSpawns,
  tanks,
  pushOut,
  type Pose,
  type Shell,
  type TankInput,
} from '../../../../packages/shared/src/minigames/tanks.js'
import { InputWatch } from '../input-watch.js'
import { defineServerMinigame } from '../minigame.js'

type Tank = {
  index: number
  pose: Pose
  input: TankInput
  // How far the server has got through the player's inputs, for their page's prediction.
  seq: number
  appliedMs: number
  hp: number
  destroyedAt: number | null
  // Fire presses heard, and when it last fired.
  shots: number
  firedAt: number
}

type FlyingShell = Shell & { id: number; owner: number; firedAt: number }

// Tank Battle on the server: it drives every tank by its player's input, fires their shells, flies the shells and
// decides every hit.
export default defineServerMinigame(tanks, (ctx) => {
  const spawns = tankSpawns(ctx.players.length)
  const fleet = new Map<string, Tank>(ctx.players.map((player, index) => [player.id, {
    index,
    pose: spawns[index],
    input: { turn: 0, drive: 0 },
    seq: 0,
    appliedMs: 0,
    hp: TANK_HP,
    destroyedAt: null,
    shots: 0,
    firedAt: Number.NEGATIVE_INFINITY,
  }]))
  let shells: FlyingShell[] = []
  let nextShell = 1
  // A page that goes quiet (a tab in the background) has let go of the keys, whatever its last input said.
  const watch = new InputWatch()
  const idle: TankInput = { turn: 0, drive: 0 }
  const endsAt = TANK_COUNTDOWN_MS + TANK_MAX_MS
  let over = false

  const standing = (): Tank[] => [...fleet.values()].filter((tank) => tank.destroyedAt === null)

  const end = (): void => {
    if (over) return
    over = true
    ctx.finish(rankTanks([...fleet].map(([playerId, tank]) => ({ playerId, destroyedAt: tank.destroyedAt, hp: tank.hp }))))
  }

  // A press of fire: a shell now if the gun is ready, and nothing if it is not (it is not kept for later).
  const fire = (tank: Tank, now: number): void => {
    const flying = shells.filter((shell) => shell.owner === tank.index).length
    if (over || now < TANK_COUNTDOWN_MS || now >= endsAt) return
    if (now - tank.firedAt < TANK_RELOAD_MS - TANK_RELOAD_SLACK_MS || flying >= TANK_MAX_SHELLS) return
    tank.firedAt = now
    const from = muzzle(tank.pose)
    shells.push({
      id: nextShell++,
      owner: tank.index,
      firedAt: now,
      ...from,
      vx: Math.cos(tank.pose.angle) * SHELL_SPEED,
      vy: Math.sin(tank.pose.angle) * SHELL_SPEED,
      bounces: 0,
    })
  }

  // Tanks that overlap push each other apart, half each.
  const separate = (): void => {
    const alive = standing()
    for (let a = 0; a < alive.length; a += 1) {
      for (let b = a + 1; b < alive.length; b += 1) {
        const one = alive[a].pose
        const two = alive[b].pose
        const dx = two.x - one.x
        const dy = two.y - one.y
        const distance = Math.hypot(dx, dy)
        if (distance >= TANK_RADIUS * 2) continue
        const nx = distance > 0 ? dx / distance : 1
        const ny = distance > 0 ? dy / distance : 0
        const overlap = (TANK_RADIUS * 2 - distance) / 2
        alive[a].pose = { ...one, ...pushOut({ x: one.x - nx * overlap, y: one.y - ny * overlap }, TANK_RADIUS) }
        alive[b].pose = { ...two, ...pushOut({ x: two.x + nx * overlap, y: two.y + ny * overlap }, TANK_RADIUS) }
      }
    }
  }

  return {
    start() {},
    message(playerId, message) {
      const tank = fleet.get(playerId)
      if (!tank || tank.destroyedAt !== null || message.type !== 'input') return
      watch.hear(playerId, ctx.now())
      const { seq, turn, drive, shots } = message.data
      if (shots > tank.shots) {
        tank.shots = shots
        fire(tank, ctx.now())
      }
      // The same input comes many times (it is a stream), and an older one can arrive after a newer.
      if (seq <= tank.seq) return
      tank.seq = seq
      tank.input = { turn, drive }
      tank.appliedMs = 0
    },
    tick(dtMs) {
      if (over) return
      const now = ctx.now()
      // Only play moves anyone: none of the countdown, nothing past the end. The page predicts the same.
      const ms = Math.min(now, endsAt) - Math.max(now - dtMs, TANK_COUNTDOWN_MS)
      if (ms <= 0) return
      for (const [id, tank] of fleet) {
        if (tank.destroyedAt !== null) continue
        tank.pose = stepTank(tank.pose, watch.stale(id, now) ? idle : tank.input, ms)
        tank.appliedMs += ms
      }
      separate()
      const players = [...fleet.values()]
      shells = shells.flatMap((shell) => {
        const moved = { ...shell, ...stepShell(shell, ms) }
        if (moved.bounces > SHELL_BOUNCES || now - shell.firedAt > SHELL_LIFE_MS) return []
        // A shell cannot hit its own tank until it has bounced.
        const hit = players.find((tank) => tank.destroyedAt === null
          && (tank.index !== shell.owner || moved.bounces > 0)
          && Math.hypot(tank.pose.x - moved.x, tank.pose.y - moved.y) < TANK_RADIUS + SHELL_RADIUS)
        if (!hit) return [moved]
        hit.hp -= 1
        if (hit.hp <= 0) hit.destroyedAt = Math.round(now)
        return []
      })
      if (standing().length <= 1 || now >= endsAt) end()
    },
    snapshot() {
      return {
        elapsedMs: Math.max(0, Math.round(ctx.now())),
        tanks: [...fleet].map(([id, tank]) => ({
          id,
          x: Math.round(tank.pose.x * 100) / 100,
          y: Math.round(tank.pose.y * 100) / 100,
          angle: Math.round(tank.pose.angle * 1000) / 1000,
          hp: tank.hp,
          seq: tank.seq,
          ms: Math.round(tank.appliedMs),
          destroyedAt: tank.destroyedAt,
        })),
        shells: shells.map((shell): [number, number, number, number, number, number, number] => [
          shell.id,
          Math.round(shell.x * 10) / 10,
          Math.round(shell.y * 10) / 10,
          Math.round(shell.vx),
          Math.round(shell.vy),
          shell.owner,
          shell.bounces,
        ]),
      }
    },
    playerLeft(playerId) {
      fleet.delete(playerId)
      if (!over && standing().length <= 1) end()
    },
  }
})
