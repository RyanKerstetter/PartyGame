import { getColor, type RunPlayer, type Standing } from '../../../../packages/shared/src/index.ts'
import { element } from './dom.ts'

const PLACE_NAMES = ['1st', '2nd', '3rd']

export function placeName(place: number): string {
  return PLACE_NAMES[place - 1] ?? `${place}th`
}

// A minigame's places as a list, best first: the place, the player in their colour, and how they did.
export function renderStandings(list: HTMLOListElement, standings: readonly Standing[], players: readonly RunPlayer[]): void {
  list.replaceChildren(...standings.map((standing) => {
    const player = players.find((candidate) => candidate.id === standing.playerId)
    const swatch = element('span', 'team-swatch')
    swatch.style.background = getColor(player?.color ?? 0).hex
    return element('li', standing.place === 1 ? 'is-winner' : '',
      element('span', 'standing-place', placeName(standing.place)),
      swatch,
      element('span', 'standing-name', player?.name ?? 'Someone who left'),
      element('span', 'standing-detail', standing.detail),
    )
  }))
}
