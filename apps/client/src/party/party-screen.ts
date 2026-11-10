import {
  getColor,
  getMinigame,
  MINIGAMES,
  playerCountProblem,
  playerCountText,
  type PublicLobby,
  type RunInfo,
  type SessionState,
} from '../../../../packages/shared/src/index.ts'
import { sfx, sound } from '../sound.ts'
import { element, requireElement } from '../ui/dom.ts'
import { renderStandings } from '../ui/standings.ts'
import { connectToParty, type PartyConnection } from './connection.ts'
import { MinigameHost } from './minigame-host.ts'

// The party screen, which takes the place of the lobby from when the leader starts the party until they take everyone
// back: the minigame picker, the minigame loading and then being played on the stage, and its results beside it. What
// is shown follows the party's state as the game connection hears it; who leads and who is in the lobby come from the
// lobby's polling (`update`).

export type LeaderAction = 'minigame' | 'minigame/stop' | 'end'

export type PartyScreenOptions = {
  root: HTMLElement
  sessionId: string
  lobby: PublicLobby
  // Asks the lobby server for something only the leader can do. Resolves with why not, if it was turned down.
  leaderAction: (action: LeaderAction, body?: Record<string, unknown>) => Promise<string | undefined>
  // The player leaves the lobby altogether.
  onLeave: () => void
  // The party is over and everyone is back in the lobby.
  onIdle: () => void
}

export type PartyScreen = {
  update(lobby: PublicLobby): void
  close(): void
}

// How long after a minigame ends its results sound plays, so it follows the minigame's own last sound.
const RESULTS_SOUND_DELAY_MS = 400

const PHASE_TEXT = {
  idle: '',
  picking: 'Choosing a minigame',
  loading: 'Loading',
  playing: 'Playing',
  results: 'Results',
} as const

export function openPartyScreen(options: PartyScreenOptions): PartyScreen {
  const { root, sessionId } = options
  const get = <T extends HTMLElement>(selector: string): T => requireElement<T>(root, selector, 'party')
  const heading = get<HTMLElement>('#party-heading')
  const phaseText = get<HTMLSpanElement>('#party-phase')
  const playerList = get<HTMLUListElement>('#party-players')
  const ping = get<HTMLSpanElement>('#party-ping')
  const soundButton = get<HTMLButtonElement>('#party-sound-button')
  const stopButton = get<HTMLButtonElement>('#party-stop-button')
  const endButton = get<HTMLButtonElement>('#party-end-button')
  const leaveButton = get<HTMLButtonElement>('#party-leave-button')
  const notice = get<HTMLParagraphElement>('#party-notice')
  const picker = get<HTMLElement>('#party-picker')
  const pickerHint = get<HTMLParagraphElement>('#party-picker-hint')
  const grid = get<HTMLUListElement>('#minigame-grid')
  const loading = get<HTMLElement>('#party-loading')
  const loadingTitle = get<HTMLElement>('#party-loading-title')
  const loadingSummary = get<HTMLParagraphElement>('#party-loading-summary')
  const loadingControls = get<HTMLParagraphElement>('#party-loading-controls')
  const loadingProgress = get<HTMLParagraphElement>('#party-loading-progress')
  const spectating = get<HTMLElement>('#party-spectating')
  const spectatingTitle = get<HTMLElement>('#party-spectating-title')
  const stage = get<HTMLDivElement>('#minigame-stage')
  const results = get<HTMLElement>('#party-results')
  const resultsTitle = get<HTMLElement>('#party-results-title')
  const standings = get<HTMLOListElement>('#party-standings')
  const resultsActions = get<HTMLDivElement>('#party-results-actions')
  const againButton = get<HTMLButtonElement>('#results-again-button')
  const pickButton = get<HTMLButtonElement>('#results-pick-button')
  const resultsWait = get<HTMLParagraphElement>('#party-results-wait')
  const status = get<HTMLParagraphElement>('#party-status')

  // Every listener this screen adds, taken off together when it closes (the elements stay for the next party).
  const listeners = new AbortController()
  const on = (target: HTMLElement, listener: () => void): void => {
    target.addEventListener('click', listener, { signal: listeners.signal })
  }
  let lobby = options.lobby
  let state: SessionState | undefined
  let host: MinigameHost | undefined
  let closed = false
  let actionPending = false
  // The runs this page has made a sound for: one picked, and one whose results it saw come in.
  let pickedRunId: number | undefined
  let playedRunId: number | undefined
  let resultsRunId: number | undefined
  let resultsSoundTimer: number | undefined

  const isLeader = (): boolean => lobby.leaderId === sessionId
  const leaderName = (): string => lobby.players.find((player) => player.id === lobby.leaderId)?.name ?? 'The leader'

  // The line at the bottom: how the connection is going, or why the leader's last request was turned down (which goes
  // again after a few seconds).
  let statusTimer: number | undefined
  const showStatus = (text: string, isError = false, forMs?: number): void => {
    window.clearTimeout(statusTimer)
    status.textContent = text
    status.hidden = text === ''
    status.classList.toggle('is-error', isError)
    if (forMs !== undefined) statusTimer = window.setTimeout(() => showStatus(''), forMs)
  }

  const connection: PartyConnection = connectToParty({
    lobbyCode: lobby.code,
    sessionId,
    onState: (next) => {
      state = next
      applyState()
    },
    onMessage: (runId, type, data) => {
      if (host?.runId === runId) host.message(type, data)
    },
    onSnapshot: (runId, serverTime, data) => {
      if (host?.runId === runId) host.snapshot(serverTime, data)
    },
    onStatus: showStatus,
  })

  const pingTimer = window.setInterval(() => {
    ping.textContent = connection.clock.synced ? `${Math.round(connection.clock.rttMs)} ms` : ''
  }, 1000)

  const leaderAction = async (action: LeaderAction, body?: Record<string, unknown>): Promise<void> => {
    if (actionPending) return
    actionPending = true
    render()
    const problem = await options.leaderAction(action, body)
    actionPending = false
    if (problem) showStatus(problem, true, 5000)
    render()
  }

  // The picker's cards, made once: which can be picked changes with the lobby.
  const cards = MINIGAMES.map((minigame) => {
    const button = element('button', 'minigame-card',
      element('strong', '', minigame.name),
      element('span', 'minigame-summary', minigame.summary),
      element('span', 'minigame-meta', [
        playerCountText(minigame),
        minigame.tickHz > 0 || minigame.protocol.snapshot ? 'real-time' : '',
      ].filter(Boolean).join(' · ')),
    )
    button.type = 'button'
    on(button, () => void leaderAction('minigame', { minigameId: minigame.id }))
    grid.append(element('li', '', button))
    return { minigame, button }
  })

  on(againButton, () => {
    if (state?.run) void leaderAction('minigame', { minigameId: state.run.minigameId })
  })
  on(pickButton, () => void leaderAction('minigame/stop'))
  on(stopButton, () => void leaderAction('minigame/stop'))
  on(endButton, () => {
    if (window.confirm('Take everyone back to the lobby?')) void leaderAction('end')
  })
  const showMuted = (muted: boolean): void => {
    soundButton.textContent = muted ? 'Sound off' : 'Sound on'
    soundButton.setAttribute('aria-pressed', String(muted))
    soundButton.title = muted ? 'Turn sound effects on' : 'Mute sound effects'
  }
  showMuted(sound.muted)
  const stopWatchingMuted = sound.onMutedChange(showMuted)
  on(soundButton, () => sound.setMuted(!sound.muted))
  on(leaveButton, () => {
    if (window.confirm('Leave the lobby?')) options.onLeave()
  })

  // The minigame on the stage follows the state: the one this page is playing, mounted while it loads, started when
  // everyone is ready, told when it is over, and taken down when the party moves on (or this page is out of it).
  function applyState(): void {
    if (!state || closed) return
    if (state.phase === 'idle') {
      options.onIdle()
      return
    }
    const run = state.run
    const me = run?.players.find((player) => player.id === sessionId)
    const playing = Boolean(run && me && run.activeIds.includes(sessionId))
    if (host && (!run || host.runId !== run.runId || !playing)) {
      host.destroy()
      host = undefined
    }
    if (run && me && playing && !host && state.phase === 'loading') mount(run, me)
    if (state.phase === 'playing' || state.phase === 'results') host?.start()
    if (state.phase === 'results') host?.finished()
    playSounds(state)
    render()
  }

  // A chime when a minigame is picked, and when one this page saw played ends, a fanfare for whoever won it and a
  // shorter one for everyone else.
  function playSounds(current: SessionState): void {
    const run = current.run
    if (!run) return
    if (current.phase === 'loading' && pickedRunId !== run.runId) {
      pickedRunId = run.runId
      sfx.pick()
    }
    if (current.phase === 'playing') playedRunId = run.runId
    if (current.phase !== 'results' || !current.results || playedRunId !== run.runId || resultsRunId === run.runId) return
    resultsRunId = run.runId
    const won = current.results.standings.some((standing) => standing.playerId === sessionId && standing.place === 1)
    window.clearTimeout(resultsSoundTimer)
    resultsSoundTimer = window.setTimeout(() => {
      if (!closed && state?.run?.runId === run.runId) (won ? sfx.win : sfx.finish)()
    }, RESULTS_SOUND_DELAY_MS)
  }

  function mount(run: RunInfo, me: RunInfo['players'][number]): void {
    const mounting = new MinigameHost({ stage, run, me, connection })
    host = mounting
    mounting.mount().then((ready) => {
      if (ready && host === mounting) connection.ready(run.runId)
    }).catch((error: unknown) => {
      console.error(error)
      if (host === mounting) showStatus(`Could not load the minigame: ${error instanceof Error ? error.message : String(error)}`, true)
    })
  }

  function render(): void {
    if (closed) return
    const phase = state?.phase ?? 'picking'
    const run = state?.run
    const minigame = run ? getMinigame(run.minigameId) : undefined
    const leader = isLeader()
    const inRun = Boolean(run?.activeIds.includes(sessionId))

    heading.textContent = minigame && phase !== 'picking' ? minigame.name : `Party ${lobby.code}`
    phaseText.textContent = state ? PHASE_TEXT[phase] : 'Connecting…'
    renderPlayers(run)

    stopButton.hidden = !leader || (phase !== 'loading' && phase !== 'playing')
    endButton.hidden = !leader
    for (const button of [stopButton, endButton, againButton, pickButton]) button.disabled = actionPending

    notice.textContent = state?.notice ?? ''
    notice.hidden = !state?.notice

    picker.hidden = phase !== 'picking'
    pickerHint.textContent = leader
      ? 'Pick the minigame everyone plays next.'
      : `Waiting for ${leaderName()} to pick a minigame.`
    for (const { minigame: candidate, button } of cards) {
      const problem = playerCountProblem(candidate, lobby.players.length)
      button.disabled = !leader || actionPending || problem !== undefined
      button.title = problem ?? ''
    }

    loading.hidden = phase !== 'loading' || !inRun
    if (minigame) {
      loadingTitle.textContent = minigame.name
      loadingSummary.textContent = minigame.summary
      loadingControls.textContent = minigame.controls
      spectatingTitle.textContent = `${minigame.name} is on`
    }
    loadingProgress.textContent = run ? `${state?.readyIds.length ?? 0}/${run.activeIds.length} players ready` : ''
    spectating.hidden = !run || inRun || (phase !== 'loading' && phase !== 'playing')

    stage.hidden = !host || (phase !== 'playing' && phase !== 'results')

    results.hidden = phase !== 'results' || !state?.results
    if (state?.results && run) {
      resultsTitle.textContent = `${minigame?.name ?? 'Minigame'}: results`
      renderStandings(standings, state.results.standings, run.players)
    }
    resultsActions.hidden = !leader
    resultsWait.hidden = leader
    resultsWait.textContent = `Waiting for ${leaderName()} to pick what is next.`
  }

  // Everyone in the lobby, in their colour; while a minigame loads, who has it, and while one is on, who is in it.
  function renderPlayers(run: RunInfo | undefined): void {
    const phase = state?.phase
    playerList.replaceChildren(...lobby.players.map((player) => {
      const swatch = element('span', 'team-swatch')
      swatch.style.background = getColor(player.color).hex
      const item = element('li', '', swatch, player.name)
      if (player.id === lobby.leaderId) item.prepend(element('span', 'leader-icon', '♛'))
      if (player.id === sessionId) item.classList.add('is-me')
      if (run && (phase === 'loading' || phase === 'playing') && !run.activeIds.includes(player.id)) item.classList.add('is-out')
      if (run && phase === 'loading' && state?.readyIds.includes(player.id)) item.append(element('span', 'ready-mark', '✓'))
      return item
    }))
  }

  showStatus('Connecting to the game server…')
  render()
  root.hidden = false

  return {
    update(next) {
      lobby = next
      render()
    },
    close() {
      if (closed) return
      closed = true
      window.clearInterval(pingTimer)
      window.clearTimeout(statusTimer)
      window.clearTimeout(resultsSoundTimer)
      stopWatchingMuted()
      host?.destroy()
      host = undefined
      connection.close()
      listeners.abort()
      grid.replaceChildren()
      stage.replaceChildren()
      showStatus('')
      root.hidden = true
    },
  }
}
