import {
  parseYouTubeVideoId,
  type JukeboxTrack,
  type PublicJukebox,
  type PublicLobby,
} from '../../../../packages/shared/src/index.ts'
import { element, requireElement } from '../ui/dom.ts'
import { JukeboxPlayback } from './playback.ts'

// The jukebox panel: what is playing, the queue, adding a song, the listener's own volume, and the leader's controls.
// It is one panel for the whole page, in the lobby and in a party, opened from a button in each screen's bar. It stays
// in the page (out of sight when closed) so a song plays on as the lobby becomes a party and back. What is playing is
// the server's, and comes with the lobby the page polls (`update`); what the listener can do goes back to the server
// through `act`.

export type JukeboxResult = { ok: true; outcome?: string } | { ok: false; problem: string }

export type JukeboxOptions = {
  root: HTMLElement
  sessionId: string
  // The buttons that open and close the panel, one in each screen's bar.
  toggles: readonly HTMLButtonElement[]
  // Asks the lobby server to do something with the jukebox (`jukebox/<action>`).
  act: (action: string, body?: Record<string, unknown>) => Promise<JukeboxResult>
}

export type Jukebox = {
  update(lobby: PublicLobby): void
  // The player has left the lobby: the music stops and the panel goes.
  close(): void
}

const VOLUME_KEY = 'party-jukebox-volume'
const MUTED_KEY = 'party-jukebox-muted'
const DEFAULT_VOLUME = 50
const MESSAGE_MS = 6_000

// Read and written without complaint when the browser keeps nothing (private windows, blocked storage).
function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Not kept, then: it holds until the page closes.
  }
}

function readVolume(): number {
  const stored = readStored(VOLUME_KEY)
  const value = stored === null ? Number.NaN : Number(stored)
  return Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : DEFAULT_VOLUME
}

function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

function button(label: string, onClick: () => void, className = ''): HTMLButtonElement {
  const made = element('button', className, label)
  made.type = 'button'
  made.addEventListener('click', onClick)
  return made
}

export function createJukebox(options: JukeboxOptions): Jukebox {
  const { root, sessionId, toggles } = options
  const get = <T extends HTMLElement>(selector: string): T => requireElement<T>(root, selector, 'jukebox')
  const closeButton = get<HTMLButtonElement>('#jukebox-close')
  const playerHost = get<HTMLDivElement>('#jukebox-player')
  const videoBox = get<HTMLDivElement>('#jukebox-video')
  const title = get<HTMLParagraphElement>('#jukebox-title')
  const byLine = get<HTMLParagraphElement>('#jukebox-by')
  const progressBar = get<HTMLDivElement>('#jukebox-progress-bar')
  const timeText = get<HTMLParagraphElement>('#jukebox-time')
  const playbackNote = get<HTMLParagraphElement>('#jukebox-playback-note')
  const listenButton = get<HTMLButtonElement>('#jukebox-listen')
  const skipButton = get<HTMLButtonElement>('#jukebox-skip')
  const muteButton = get<HTMLButtonElement>('#jukebox-mute')
  const volumeSlider = get<HTMLInputElement>('#jukebox-volume-slider')
  const volumeText = get<HTMLOutputElement>('#jukebox-volume-text')
  const form = get<HTMLFormElement>('#jukebox-form')
  const urlInput = get<HTMLInputElement>('#jukebox-url')
  const addButton = get<HTMLButtonElement>('#jukebox-add')
  const note = get<HTMLParagraphElement>('#jukebox-note')
  const message = get<HTMLParagraphElement>('#jukebox-message')
  const requests = get<HTMLElement>('#jukebox-requests')
  const requestsTitle = get<HTMLElement>('#jukebox-requests-title')
  const requestsList = get<HTMLUListElement>('#jukebox-requests-list')
  const queueList = get<HTMLOListElement>('#jukebox-queue')
  const queueEmpty = get<HTMLParagraphElement>('#jukebox-queue-empty')
  const leaderSection = get<HTMLElement>('#jukebox-leader')
  const approval = get<HTMLInputElement>('#jukebox-approval')
  const people = get<HTMLUListElement>('#jukebox-people')

  let lobby: PublicLobby | undefined
  let state: PublicJukebox | undefined
  let playback: JukeboxPlayback | undefined
  let version = -1
  let lastNoticeId: number | undefined
  let open = false
  let news = false
  let busy = false
  let listKey = ''
  let messageTimer: number | undefined
  let tickTimer: number | undefined

  let volume = readVolume()
  let muted = readStored(MUTED_KEY) === '1'

  const isLeader = (): boolean => lobby?.leaderId === sessionId
  const nameOf = (id: string, fallback: string): string => lobby?.players.find((player) => player.id === id)?.name ?? fallback

  // ---------------------------------------------------------------- what the listener says

  const say = (text: string, isError = false): void => {
    window.clearTimeout(messageTimer)
    message.textContent = text
    message.classList.toggle('is-error', isError)
    if (text) messageTimer = window.setTimeout(() => say(''), MESSAGE_MS)
  }

  // Does one thing at a time, so a double click is one request, not two (the second would only be turned down).
  const run = async (action: string, body?: Record<string, unknown>, done?: string): Promise<boolean> => {
    if (busy) return false
    busy = true
    const result = await options.act(action, body)
    busy = false
    if (!result.ok) say(result.problem, true)
    else if (done) say(done)
    return result.ok
  }

  const applyVolume = (): void => {
    playback?.setVolume(volume, muted)
    volumeSlider.value = String(volume)
    volumeText.textContent = muted ? 'Muted' : `${volume}%`
    muteButton.textContent = muted ? 'Unmute' : 'Mute'
    muteButton.setAttribute('aria-pressed', String(muted))
  }

  volumeSlider.addEventListener('input', () => {
    volume = Number(volumeSlider.value)
    // Moving the slider is asking to hear it.
    muted = false
    writeStored(VOLUME_KEY, String(volume))
    writeStored(MUTED_KEY, '0')
    applyVolume()
  })
  muteButton.addEventListener('click', () => {
    muted = !muted
    writeStored(MUTED_KEY, muted ? '1' : '0')
    applyVolume()
  })
  applyVolume()

  skipButton.addEventListener('click', () => void run('skip'))
  listenButton.addEventListener('click', () => playback?.listen())
  approval.addEventListener('change', () => {
    void run('settings', { requireApproval: approval.checked }).then((worked) => {
      if (!worked) approval.checked = state?.requireApproval ?? false
    })
  })

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const text = urlInput.value.trim()
    if (!text) return
    if (parseYouTubeVideoId(text) === undefined) {
      say('That is not a YouTube link. Paste the address of a video.', true)
      return
    }
    addButton.disabled = true
    void options.act('add', { url: text }).then((result) => {
      renderAdding()
      if (!result.ok) {
        say(result.problem, true)
        return
      }
      urlInput.value = ''
      say(
        result.outcome === 'pending' ? 'Sent to the leader to approve.'
          : result.outcome === 'playing' ? 'Added. It starts in a moment.'
            : 'Added to the queue.',
      )
    })
  })

  // ---------------------------------------------------------------- opening and closing

  // Under the button that was pressed, which is the one in the screen that is showing.
  const place = (): void => {
    const toggle = toggles.find((candidate) => candidate.getClientRects().length > 0)
    const rect = toggle?.getBoundingClientRect()
    const top = Math.round((rect?.bottom ?? 40) + 6)
    // Its right edge is under the button's, but never so far left that the panel runs off the screen (on a phone the
    // button is on the left, and the panel is nearly as wide as the screen).
    // (The page's width less its scrollbar, which is what `right` is measured from.)
    const width = document.documentElement.clientWidth
    const rightEdge = Math.min(width - 8, Math.max(rect?.right ?? width, root.offsetWidth + 8))
    root.style.top = `${top}px`
    root.style.right = `${Math.round(width - rightEdge)}px`
    root.style.maxHeight = `calc(100vh - ${top}px - 8px)`
  }

  const setOpen = (next: boolean): void => {
    open = next
    if (open) {
      news = false
      place()
    }
    root.classList.toggle('is-closed', !open)
    root.inert = !open
    renderToggles()
    if (open) renderPlayback()
  }

  const onToggle = (event: MouseEvent): void => {
    // A browser only plays sound once the page has been clicked: this click is that, if it is what the song waits for.
    if (playback?.status === 'blocked') playback.listen()
    setOpen(!open)
    // A button that was clicked keeps the keys (a space presses it again), which would take them from the minigame.
    if (event.detail > 0) (event.currentTarget as HTMLElement).blur()
  }
  for (const toggle of toggles) {
    toggle.setAttribute('aria-controls', root.id)
    toggle.addEventListener('click', onToggle)
  }
  closeButton.addEventListener('click', () => setOpen(false))
  window.addEventListener('resize', () => open && place())

  // What is typed, or pressed, in the panel is the panel's: a minigame listens for keys on the whole page.
  for (const type of ['keydown', 'keyup'] as const) {
    root.addEventListener(type, (event) => {
      event.stopPropagation()
      if (type === 'keydown' && event.key === 'Escape') {
        setOpen(false)
        toggles.find((candidate) => candidate.getClientRects().length > 0)?.focus()
      }
    })
  }
  // A mouse click on a button or the slider leaves it holding the keys, which a game then cannot have.
  root.addEventListener('click', (event) => {
    if (event.detail > 0 && event.target instanceof HTMLButtonElement) event.target.blur()
  })
  volumeSlider.addEventListener('pointerup', () => volumeSlider.blur())
  // The first click anywhere lets the browser play sound, so a song that was held back is started then.
  // A press anywhere outside the panel closes it. (Not on the buttons that open it: their click toggles it, and a panel
  // closed by the press would just be opened again by the click.) The press goes on to do what it was for.
  document.addEventListener('pointerdown', (event) => {
    if (playback?.status === 'blocked') playback.listen()
    const target = event.target
    if (open && target instanceof Node && !root.contains(target) && !toggles.some((toggle) => toggle.contains(target))) setOpen(false)
  }, true)

  // ---------------------------------------------------------------- showing it

  function renderToggles(): void {
    const now = state?.nowPlaying
    const waiting = isLeader() ? state?.pending.length ?? 0 : 0
    const blocked = playback?.status === 'blocked'
    const held = blocked || playback?.status === 'paused'
    const label = held ? '♪ Click to hear' : waiting > 0 ? `♪ Jukebox (${waiting})` : '♪ Jukebox'
    for (const toggle of toggles) {
      toggle.textContent = label
      toggle.classList.toggle('is-playing', Boolean(now))
      toggle.classList.toggle('has-news', news && !open)
      toggle.title = now ? `Now playing: ${now.title}` : 'Open the jukebox'
      toggle.setAttribute('aria-expanded', String(open))
    }
  }

  // The part that moves every second: the song, how far through it is, and whether it is playing.
  function renderPlayback(): void {
    const now = state?.nowPlaying
    const status = playback?.status ?? 'idle'
    videoBox.hidden = !now
    title.textContent = now ? now.title : 'Nothing is playing.'
    byLine.textContent = now
      ? [now.channel, `added by ${nameOf(now.byId, now.byName)}`].filter(Boolean).join(' · ')
      : 'Paste a YouTube link below to start the music.'
    const progress = playback?.progress()
    progressBar.style.width = progress && progress.duration > 0 ? `${Math.min(100, (progress.time / progress.duration) * 100)}%` : '0%'
    timeText.textContent = progress && progress.duration > 0 ? `${clock(progress.time)} / ${clock(progress.duration)}` : ''
    const notes: Partial<Record<typeof status, string>> = {
      loading: now ? 'Loading…' : '',
      waiting: 'Starting in a moment…',
      blocked: 'Your browser is holding back the sound until you click.',
      paused: 'The music is paused on this page.',
      failed: playback?.failure ?? '',
    }
    playbackNote.textContent = notes[status] ?? ''
    playbackNote.hidden = playbackNote.textContent === ''
    playbackNote.classList.toggle('is-error', status === 'failed')
    listenButton.hidden = status !== 'blocked' && status !== 'paused'
    listenButton.textContent = status === 'paused' ? 'Rejoin the music' : 'Click to hear it'
    skipButton.hidden = !isLeader() || !now
  }

  function renderPeople(): void {
    if (!lobby || !state) return
    const others = lobby.players.filter((player) => player.id !== sessionId)
    const bannedIds = new Set(state.banned.map((banned) => banned.id))
    const rows = others.map((player) => {
      const banned = bannedIds.has(player.id)
      return element('li', 'jukebox-item',
        element('div', 'jukebox-track', element('strong', '', player.name), banned ? element('span', 'jukebox-meta', 'Banned from adding songs') : ''),
        banned
          ? button('Unban', () => void run('unban', { targetSessionId: player.id }, `${player.name} can add songs again.`))
          : button('Ban', () => {
            if (window.confirm(`Ban ${player.name} from adding songs? Their songs in the queue are removed.`)) {
              void run('ban', { targetSessionId: player.id }, `${player.name} is banned from adding songs.`)
            }
          }),
      )
    })
    // Someone banned who has since left is still banned if they come back. (Not the leader, banned before they led: a
    // ban does not stop the leader.)
    for (const banned of state.banned) {
      if (banned.id === sessionId || others.some((player) => player.id === banned.id)) continue
      rows.push(element('li', 'jukebox-item',
        element('div', 'jukebox-track', element('strong', '', banned.name), element('span', 'jukebox-meta', 'Banned, and not in the lobby')),
        button('Unban', () => void run('unban', { targetSessionId: banned.id }, `${banned.name} can add songs again.`)),
      ))
    }
    people.replaceChildren(...(rows.length > 0 ? rows : [element('li', 'jukebox-meta', 'No one else is here.')]))
  }

  function trackRow(track: JukeboxTrack, ...actions: HTMLButtonElement[]): HTMLLIElement {
    const by = `added by ${nameOf(track.byId, track.byName)}`
    return element('li', 'jukebox-item',
      element('div', 'jukebox-track', element('strong', '', track.title), element('span', 'jukebox-meta', track.channel ? `${track.channel} · ${by}` : by)),
      ...(actions.length > 0 ? [element('span', 'jukebox-item-actions', ...actions)] : []),
    )
  }

  // The lists are rebuilt only when something in them changed: the page is told every second and a half, and a button
  // that is replaced while it is being clicked does not get the click.
  function renderLists(): void {
    if (!lobby || !state) return
    const leader = isLeader()
    const key = JSON.stringify([state.version, lobby.leaderId, lobby.players.map((player) => [player.id, player.name])])
    if (key === listKey) return
    listKey = key

    const mine = (track: JukeboxTrack): boolean => track.byId === sessionId
    queueList.replaceChildren(...state.queue.map((track) => trackRow(
      track,
      ...(leader || mine(track) ? [button('Remove', () => void run('remove', { trackId: track.id }))] : []),
    )))
    queueEmpty.hidden = state.queue.length > 0

    const shown = leader ? state.pending : state.pending.filter(mine)
    requests.hidden = shown.length === 0
    requestsTitle.textContent = leader ? `Waiting for your approval (${shown.length})` : 'Waiting for the leader'
    requestsList.replaceChildren(...shown.map((track) => leader
      ? trackRow(
        track,
        button('Accept', () => void run('approve', { trackId: track.id })),
        button('Turn down', () => void run('remove', { trackId: track.id })),
      )
      : trackRow(track, button('Take back', () => void run('remove', { trackId: track.id })))))

    leaderSection.hidden = !leader
    approval.checked = state.requireApproval
    if (leader) renderPeople()
  }

  // The leader cannot be banned from the jukebox, whatever its list says (it may be left from before they led).
  function bannedNow(from: PublicJukebox): boolean {
    return !isLeader() && from.banned.some((entry) => entry.id === sessionId)
  }

  function renderAdding(): void {
    if (!state) return
    const banned = bannedNow(state)
    urlInput.disabled = banned
    addButton.disabled = banned
    note.textContent = banned ? 'The leader has banned you from adding songs.'
      : state.requireApproval && !isLeader() ? 'The leader accepts songs before they are queued.' : ''
    note.hidden = note.textContent === ''
  }

  // A notice for this player (their request was turned down, they were banned) is said once. One that was there before
  // the page first saw the jukebox is old news.
  function hearNotices(next: PublicJukebox): void {
    if (lastNoticeId === undefined) {
      lastNoticeId = next.notices.at(-1)?.id ?? 0
      return
    }
    const fresh = next.notices.filter((notice) => notice.playerId === sessionId && notice.id > (lastNoticeId ?? 0))
    lastNoticeId = Math.max(lastNoticeId, next.notices.at(-1)?.id ?? 0)
    const latest = fresh.at(-1)
    if (!latest) return
    // Someone banned is already told so, under the box they cannot use.
    if (!bannedNow(next)) say(latest.text)
    if (!open) news = true
  }

  let lobbyCode: string | undefined
  const startTicking = (): void => {
    tickTimer ??= window.setInterval(() => {
      playback?.tick()
      if (open) renderPlayback()
    }, 1000)
  }

  return {
    update(next) {
      if (lobbyCode !== next.code) {
        lobbyCode = next.code
        version = -1
        lastNoticeId = undefined
        listKey = ''
      }
      // An answer that arrives after a newer one is old.
      if (next.jukebox.version < version) return
      version = next.jukebox.version
      lobby = next
      state = next.jukebox
      root.hidden = false
      hearNotices(state)
      playback ??= new JukeboxPlayback(playerHost, {
        ended: (trackId) => void options.act('ended', { trackId }),
        unplayable: (trackId) => void options.act('unplayable', { trackId }),
        changed: () => {
          renderToggles()
          if (open) renderPlayback()
        },
      })
      applyVolume()
      startTicking()
      // The screen the player is on may have changed (the lobby became a party), and with it where the button is.
      if (open) place()
      playback.follow(state)
      renderToggles()
      renderPlayback()
      renderLists()
      renderAdding()
    },

    close() {
      window.clearTimeout(messageTimer)
      window.clearInterval(tickTimer)
      tickTimer = undefined
      playback?.destroy()
      playback = undefined
      lobby = undefined
      state = undefined
      lobbyCode = undefined
      version = -1
      lastNoticeId = undefined
      listKey = ''
      busy = false
      say('')
      setOpen(false)
      root.hidden = true
    },
  }
}
