import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'

// Color Mixer: a few rounds of matching a colour. Each round everyone is shown the same target and mixes their own
// from red, green and blue sliders, then locks it in. How close it is counts by how different the two look (CIE76
// colour difference in Lab, which follows the eye far better than the RGB numbers do), as a match out of 100. The
// best match, on average over the rounds, wins.

export const MIXER_ROUNDS = 3
export const MIXER_READY_MS = 1_500
export const MIXER_MIX_MS = 20_000
export const MIXER_REVEAL_MS = 4_500
// Allowance for a page's mix sent as its time ran out.
export const MIXER_SLACK_MS = 500

export type Rgb = [number, number, number]

const Round = z.number().int().min(1).max(MIXER_ROUNDS)
const Channel = z.number().int().min(0).max(255)
const RgbSchema = z.tuple([Channel, Channel, Channel])

export const colorMixer = defineMinigame({
  id: 'color-mixer',
  name: 'Color Mixer',
  summary: 'Mix red, green and blue paint on your palette to match the smear of paint you are shown. The closest match wins.',
  controls: 'Drag a paint up to add more of it, down to add less, until your smear matches the target smear above it, then lock it in. Hold Shift to drag slowly.',
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,
  protocol: {
    toServer: {
      // The player's colour, locked in (or as it stood when their time ran out). It must arrive, once.
      lock: message(z.object({ round: Round, rgb: RgbSchema }), delivery.acked),
    },
    toClient: {
      round: message(z.object({
        round: Round,
        target: RgbSchema,
        readyMs: z.number().int().nonnegative(),
        mixMs: z.number().int().positive(),
      }), delivery.reliable),
      // Someone has locked in (not what).
      locked: message(z.object({ round: Round, playerId: z.string() }), delivery.reliable),
      reveal: message(z.object({
        round: Round,
        target: RgbSchema,
        mixes: z.array(z.object({ playerId: z.string(), rgb: RgbSchema.nullable(), match: z.number() })),
      }), delivery.reliable),
    },
  },
})

// A target: any hue, neither too grey nor too dark or pale, so there is something to match.
export function pickTarget(random: () => number): Rgb {
  return hslToRgb(random() * 360, 0.35 + random() * 0.6, 0.25 + random() * 0.5)
}

export function hslToRgb(hue: number, saturation: number, lightness: number): Rgb {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation
  const part = chroma * (1 - Math.abs(((hue / 60) % 2) - 1))
  const [r, g, b] = hue < 60 ? [chroma, part, 0]
    : hue < 120 ? [part, chroma, 0]
    : hue < 180 ? [0, chroma, part]
    : hue < 240 ? [0, part, chroma]
    : hue < 300 ? [part, 0, chroma]
    : [chroma, 0, part]
  const lift = lightness - chroma / 2
  return [r, g, b].map((channel) => Math.round((channel + lift) * 255)) as Rgb
}

// A colour in CIE Lab (D65 white), where the distance between two is how different they look.
export function toLab(rgb: Rgb): [number, number, number] {
  const [r, g, b] = rgb.map((channel) => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  const x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047
  const y = r * 0.2126 + g * 0.7152 + b * 0.0722
  const z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883
  const f = (value: number): number => (value > 216 / 24389 ? Math.cbrt(value) : (value * 24389) / 27 / 116 + 16 / 116)
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))]
}

// How alike two colours look, out of 100 (one place): 100 less their CIE76 difference, and never below 0.
export function colorMatch(a: Rgb, b: Rgb): number {
  const [l1, a1, b1] = toLab(a)
  const [l2, a2, b2] = toLab(b)
  const difference = Math.hypot(l1 - l2, a1 - a2, b1 - b2)
  return Math.max(0, Math.round((100 - difference) * 10) / 10)
}

export function rgbText(rgb: Rgb): string {
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`
}

// How far each channel of a mix is from the target: above 0 where it has too much of that channel, below where too
// little. Shown at the reveal beside the real values, so a player can see what they were out by.
export function channelOffsets(mix: Rgb, target: Rgb): Rgb {
  return [mix[0] - target[0], mix[1] - target[1], mix[2] - target[2]]
}

// The best match on average first. A round with no colour locked in counts as no match at all.
export function rankMixes(records: ReadonlyArray<{ playerId: string; matches: readonly number[] }>, rounds: number): Standing[] {
  return rankStandings(records.map(({ playerId, matches }) => {
    const average = matches.reduce((sum, match) => sum + match, 0) / Math.max(1, rounds)
    return { playerId, score: Math.round(average * 10) / 10, detail: `${average.toFixed(1)}% match` }
  }), 'higher')
}
