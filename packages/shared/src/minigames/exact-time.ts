import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'

// Split Second: everyone is given a time, the clock starts (and cannot be seen), and each player presses their button
// when they think that much time has passed. The closest wins, early or late.
//
// Each page times its own player, from when it showed GO to the press, so how far a player is from the server does
// not count. The server only checks that a time could be true: no one can have waited longer than the server has
// since it sent the round (see `latestPossibleMs`).

export const EXACT_TIME_COUNTDOWN_MS = 3_000
// The target is a whole number of hundredths, from this to that.
export const EXACT_TIME_MIN_TARGET_MS = 2_000
export const EXACT_TIME_MAX_TARGET_MS = 9_000
// How long after the target a player can still press before they are out.
export const EXACT_TIME_OVERTIME_MS = 5_000
// Allowance for timers on the two sides not firing exactly when asked.
export const EXACT_TIME_SLACK_MS = 250

export const exactTime = defineMinigame({
  id: 'exact-time',
  name: 'Split Second',
  summary: 'You are given a time. Press your button when you think exactly that much has passed. Closest wins.',
  controls: 'Click the button, or press Space, once. The clock is hidden.',
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,
  protocol: {
    toServer: {
      // Must arrive, and is sent once: acknowledged.
      press: message(z.object({ elapsedMs: z.number().finite().nonnegative().max(60_000) }), delivery.acked),
    },
    toClient: {
      round: message(z.object({
        targetMs: z.number().int().positive(),
        countdownMs: z.number().int().nonnegative(),
        // How long after GO the page stops waiting for its player.
        timeoutMs: z.number().int().positive(),
      }), delivery.reliable),
      // Someone pressed (not when: that is for the reveal).
      pressed: message(z.object({ playerId: z.string() }), delivery.reliable),
      reveal: message(z.object({
        targetMs: z.number().int().positive(),
        presses: z.array(z.object({ playerId: z.string(), elapsedMs: z.number().nullable() })),
      }), delivery.reliable),
    },
  },
})

// A random target, in hundredths of a second.
export function pickTarget(random: () => number): number {
  const steps = (EXACT_TIME_MAX_TARGET_MS - EXACT_TIME_MIN_TARGET_MS) / 10
  return EXACT_TIME_MIN_TARGET_MS + Math.floor(random() * (steps + 1)) * 10
}

// The longest a player can truly have waited after GO when the server hears their press: no more than the server has
// waited since it sent the round, less the countdown, since their GO came after the server's.
export function latestPossibleMs(sinceRoundSentMs: number): number {
  return sinceRoundSentMs - EXACT_TIME_COUNTDOWN_MS + EXACT_TIME_SLACK_MS
}

export function formatSeconds(ms: number, digits = 3): string {
  return `${(ms / 1000).toFixed(digits)} s`
}

export function formatOffset(ms: number): string {
  const sign = ms > 0 ? '+' : ms < 0 ? '−' : '±'
  return `${sign}${(Math.abs(ms) / 1000).toFixed(3)}`
}

// Closest first: the score is how far off a press was, in milliseconds, and a player who did not press comes last.
export function rankPresses(
  targetMs: number,
  presses: ReadonlyArray<{ playerId: string; elapsedMs: number | null }>,
): Standing[] {
  return rankStandings(presses.map(({ playerId, elapsedMs }) => {
    if (elapsedMs === null) return { playerId, score: null, detail: 'Did not press' }
    const offset = Math.round(elapsedMs - targetMs)
    return { playerId, score: Math.abs(offset), detail: `${formatSeconds(elapsedMs)} (${formatOffset(offset)})` }
  }), 'lower')
}
