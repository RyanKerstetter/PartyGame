import { isBye, isFinal, type Bracket, type BracketSlot } from '../../../../packages/shared/src/bracket.ts'
import { element } from './dom.ts'

export type BracketPeople = {
  me: string
  nameOf(playerId: string): string
  colorOf(playerId: string): string
}

// A knockout tournament as columns, one a round: each pairing with its winner picked out and its loser crossed off,
// and byes marked, then a last column for the champion (a question mark until there is one). Any minigame played one
// against one can show its bracket with this.
export function renderBracket(container: HTMLElement, bracket: Bracket, people: BracketPeople, champion?: string): void {
  const person = (playerId: string, slot?: BracketSlot): HTMLElement => {
    const swatch = element('span', 'mg-swatch')
    swatch.style.background = people.colorOf(playerId)
    const classes = ['bracket-player']
    if (slot && !isBye(slot) && slot.winner === playerId) classes.push('is-winner')
    if (slot && slot.winner !== null && slot.winner !== playerId) classes.push('is-out')
    if (playerId === people.me) classes.push('is-me')
    return element('span', classes.join(' '), swatch, people.nameOf(playerId))
  }
  const rounds = bracket.rounds.map((round, index) => {
    const slots = round.slots.map((slot) => isBye(slot)
      ? element('li', 'bracket-slot is-bye', person(slot.players[0]), element('small', '', 'bye'))
      : element('li', 'bracket-slot', ...slot.players.map((playerId) => person(playerId, slot))))
    const current = index === bracket.rounds.length - 1 && !champion
    return element('section', current ? 'bracket-round is-current' : 'bracket-round',
      element('h4', '', isFinal(round) ? 'Final' : `Round ${index + 1}`),
      element('ol', '', ...slots),
    )
  })
  const winner = champion
    ? element('li', 'bracket-slot is-champion', person(champion))
    : element('li', 'bracket-slot', element('span', 'bracket-player is-unknown', '?'))
  container.replaceChildren(...rounds, element('section', 'bracket-round', element('h4', '', 'Champion'), element('ol', '', winner)))
}
