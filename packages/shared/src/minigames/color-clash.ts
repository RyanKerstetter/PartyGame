import { z } from 'zod'
import { LOBBY_MAX_PLAYERS } from '../lobby.js'
import { defineMinigame, delivery, message, rankStandings, type Standing } from '../minigame.js'
import { seededRandom } from '../random.js'

// Color Clash: a speedrun of colour words. Each word (RED, BLUE...) is printed in a coloured ink, and the player says
// whether the ink is the colour the word names: accept it if it is, reject it if not. Everyone gets the same words in
// the same order. The fewest mistakes wins, and of those with as few, the fastest.
//
// The words are made on both sides from a seed the server picks, so only the seed is sent. As in Split Second, each
// page times its own player from the moment it showed the first word, so the distance to the server does not count;
// the server only makes sure no time is longer than it could truly be (see `latestPossibleMs`). The server decides
// which answers were mistakes.

export const COLOR_CLASH_COUNTDOWN_MS = 3_000
export const COLOR_CLASH_WORDS = 24
// How long after the first word everyone has to finish.
export const COLOR_CLASH_TIMEOUT_MS = 60_000
// Allowance for timers on the two sides not firing exactly when asked.
export const COLOR_CLASH_SLACK_MS = 250

// The colours, each with an ink that reads well on the page's dark card.
export const CLASH_COLORS = [
  { name: 'RED', ink: '#ff5a5f' },
  { name: 'BLUE', ink: '#4c9bff' },
  { name: 'GREEN', ink: '#3fcf7f' },
  { name: 'YELLOW', ink: '#ffd43b' },
  { name: 'PURPLE', ink: '#b57cff' },
  { name: 'ORANGE', ink: '#ff8a3d' },
] as const

// A word and its ink, each an index into CLASH_COLORS.
export type Card = { word: number; ink: number }

export const colorClash = defineMinigame({
  id: 'color-clash',
  name: 'Color Clash',
  summary: 'Colour words in coloured ink: accept each word whose ink matches it, reject the rest. Fewest mistakes, then fastest, wins.',
  controls: `Accept (the ink is the colour the word says): ← or A. Reject: → or D. Or click the buttons. ${COLOR_CLASH_WORDS} words.`,
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,
  protocol: {
    toServer: {
      // One a word. Each must arrive, once; they can arrive in any order, so each says which word it is.
      answer: message(z.object({
        index: z.number().int().min(0).max(COLOR_CLASH_WORDS - 1),
        accept: z.boolean(),
        // Ms from the first word being shown to this answer, on the page.
        ms: z.number().finite().nonnegative().max(10 * 60_000),
      }), delivery.acked),
    },
    toClient: {
      round: message(z.object({
        seed: z.number().int().nonnegative(),
        countdownMs: z.number().int().nonnegative(),
        timeoutMs: z.number().int().positive(),
      }), delivery.reliable),
      // How many words someone has answered (not how well: that is for the end).
      progress: message(z.object({ playerId: z.string(), done: z.number().int().nonnegative() }), delivery.reliable),
    },
  },
})

// The words for a seed. About half match their ink, and no card is the same as the one before it.
export function makeCards(seed: number, count = COLOR_CLASH_WORDS): Card[] {
  const random = seededRandom(seed)
  const colors = CLASH_COLORS.length
  const cards: Card[] = []
  while (cards.length < count) {
    const word = Math.floor(random() * colors)
    const ink = random() < 0.5 ? word : (word + 1 + Math.floor(random() * (colors - 1))) % colors
    const previous = cards.at(-1)
    if (previous && previous.word === word && previous.ink === ink) continue
    cards.push({ word, ink })
  }
  return cards
}

// Whether a card should be accepted: its ink is the colour its word names.
export function isMatch(card: Card): boolean {
  return card.word === card.ink
}

// The longest a player can truly have taken when the server hears an answer: no more than the server has waited since
// it sent the round, less the countdown (their first word was shown after the server's countdown ended).
export function latestPossibleMs(sinceRoundSentMs: number): number {
  return sinceRoundSentMs - COLOR_CLASH_COUNTDOWN_MS + COLOR_CLASH_SLACK_MS
}

export type ClashResult = {
  playerId: string
  answered: number
  mistakes: number
  // When they answered the last word, or null if they did not answer them all.
  ms: number | null
}

// Fewest mistakes first, then fastest. Anyone who did not answer every word comes after everyone who did, by how many
// they left, then their mistakes.
export function rankClash(results: readonly ClashResult[]): Standing[] {
  return rankStandings(results.map(({ playerId, answered, mistakes, ms }) => {
    const mistakeText = `${mistakes} mistake${mistakes === 1 ? '' : 's'}`
    if (ms === null) {
      return {
        playerId,
        score: 1e9 + (COLOR_CLASH_WORDS - answered) * 1e6 + mistakes,
        detail: answered === 0 ? 'Did not answer' : `${answered}/${COLOR_CLASH_WORDS} answered, ${mistakeText}`,
      }
    }
    return { playerId, score: mistakes * 1e7 + Math.round(ms), detail: `${mistakeText} · ${(ms / 1000).toFixed(2)} s` }
  }), 'lower')
}
