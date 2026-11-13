import './style.css'
import {
  getColor,
  getMinigame,
  MINIGAMES,
  PLAYER_COLORS,
  playerCountText,
  type PublicLobby as Lobby,
  type PublicPlayer as Player,
} from '../../../packages/shared/src/index.ts'
import { lobbyCodeFromSearch, searchWithLobby, searchWithoutLobby } from './lobby-link.ts'
import { errorMessage, request } from './lobby-api.ts'
import { createJukebox } from './jukebox/jukebox.ts'
import { openPartyScreen, type LeaderAction, type PartyScreen } from './party/party-screen.ts'
import { element, requireElement } from './ui/dom.ts'
import { renderStandings } from './ui/standings.ts'

type LobbyResponse = {
  lobby: Lobby
  player: Player
}

const sessionKey = 'party-session-id'
const sessionId = sessionStorage.getItem(sessionKey) ?? createSessionId()
sessionStorage.setItem(sessionKey, sessionId)

const entryPanel = requiredElement<HTMLElement>('#entry-panel')
const lobbyPanel = requiredElement<HTMLElement>('#lobby-panel')
const partyPanel = requiredElement<HTMLElement>('#party-panel')
const usernameInput = requiredElement<HTMLInputElement>('#username')
const createButton = requiredElement<HTMLButtonElement>('#create-button')
const joinForm = requiredElement<HTMLFormElement>('#join-form')
const codeInput = requiredElement<HTMLInputElement>('#lobby-code')
const message = requiredElement<HTMLParagraphElement>('#message')
const activeCode = requiredElement<HTMLElement>('#active-code')
const copyButton = requiredElement<HTMLButtonElement>('#copy-button')
const copyStatus = requiredElement<HTMLSpanElement>('#copy-status')
const renameForm = requiredElement<HTMLFormElement>('#rename-form')
const lobbyUsernameInput = requiredElement<HTMLInputElement>('#lobby-username')
const playerCount = requiredElement<HTMLSpanElement>('#player-count')
const playerList = requiredElement<HTMLUListElement>('#player-list')
const colorPicker = requiredElement<HTMLDivElement>('#color-picker')
const minigameList = requiredElement<HTMLUListElement>('#minigame-list')
const lastResults = requiredElement<HTMLDivElement>('#last-results')
const lastResultsTitle = requiredElement<HTMLElement>('#last-results-title')
const lastResultsList = requiredElement<HTMLOListElement>('#last-results-list')
const chatMessages = requiredElement<HTMLUListElement>('#chat-messages')
const chatForm = requiredElement<HTMLFormElement>('#chat-form')
const chatInput = requiredElement<HTMLInputElement>('#chat-input')
const leaveButton = requiredElement<HTMLButtonElement>('#leave-button')
const startButton = requiredElement<HTMLButtonElement>('#start-button')
const lobbyMessage = requiredElement<HTMLParagraphElement>('#lobby-message')

const LOBBY_POLL_MS = 1500

let currentLobby: Lobby | null = null
let pollTimer: number | undefined
let party: PartyScreen | undefined

// The jukebox is one panel for the page: its songs play in the lobby and in the party, and its buttons are in the bar
// of each. What it asks the lobby server for comes back as the lobby, which it (like everything else) is shown.
const jukebox = createJukebox({
  root: requiredElement<HTMLElement>('#jukebox'),
  sessionId,
  toggles: [requiredElement<HTMLButtonElement>('#lobby-jukebox-button'), requiredElement<HTMLButtonElement>('#party-jukebox-button')],
  act: async (action, body) => {
    let problem: string | undefined
    const result = await lobbyAction(`jukebox/${action}`, body, (text) => {
      problem = text
    })
    if (!result) return { ok: false, problem: problem ?? 'You are not in a lobby.' }
    return { ok: true, ...(typeof result.outcome === 'string' ? { outcome: result.outcome } : {}) }
  },
})

// crypto.randomUUID only exists on HTTPS pages and localhost; a server reached over plain HTTP still has
// getRandomValues.
function createSessionId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function requiredElement<T extends HTMLElement>(selector: string): T {
  return requireElement<T>(document, selector, 'lobby')
}

// A request about the lobby the player is in, which always says who is asking.
function lobbyRequest<T = { lobby: Lobby }>(lobby: Lobby, action: string, method = 'POST', body: Record<string, unknown> = {}): Promise<T> {
  return request<T>(`/api/lobbies/${encodeURIComponent(lobby.code)}/${action}`, method, { sessionId, ...body })
}

// Asks the lobby server to do something in the lobby the player is in, and shows the lobby it answers with. Nothing if
// there is no lobby or the server turns it down: the reason is shown, or handed to `onError`.
async function lobbyAction(
  action: string,
  body: Record<string, unknown> = {},
  onError: (text: string) => void = (text) => setLobbyMessage(text, true),
): Promise<({ lobby: Lobby } & Record<string, unknown>) | undefined> {
  if (!currentLobby) return undefined
  try {
    const result = await lobbyRequest<{ lobby: Lobby } & Record<string, unknown>>(currentLobby, action, 'POST', body)
    // The player may have left the lobby while the server was answering.
    if (currentLobby) showLobbyState(result.lobby)
    return result
  } catch (error) {
    onError(errorMessage(error))
    return undefined
  }
}

function setEntryMessage(text: string, isError = false): void {
  message.textContent = text
  message.classList.toggle('is-error', isError)
}

function setLobbyMessage(text: string, isError = false): void {
  lobbyMessage.textContent = text
  lobbyMessage.classList.toggle('is-error', isError)
}

// The lobby as the server last said it is, and the party screen over it once the party has started.
function showLobbyState(lobby: Lobby): void {
  currentLobby = lobby
  renderLobby(lobby)
  jukebox.update(lobby)
  if (lobby.session.phase !== 'idle') openParty(lobby)
  else closeParty()
}

function renderLobby(lobby: Lobby): void {
  const isLeader = lobby.leaderId === sessionId
  startButton.disabled = !isLeader || lobby.session.phase !== 'idle'
  startButton.textContent = lobby.session.phase === 'idle' ? 'Start party' : 'Party in progress'
  startButton.title = isLeader ? '' : 'Only the lobby leader can start the party.'

  playerList.replaceChildren(...lobby.players.map((player) => {
    const leads = player.id === lobby.leaderId
    const indicator = element('span', leads ? 'player-icon leader-icon' : 'player-icon', leads ? '♛' : '♟')
    indicator.setAttribute('aria-label', leads ? 'Leader' : 'Player')
    const swatch = element('span', 'team-swatch')
    swatch.style.background = getColor(player.color).hex
    swatch.setAttribute('aria-hidden', 'true')
    const item = element('li', 'player-row', indicator, swatch, element('span', '', player.name), element('span', 'team-name', getColor(player.color).name))
    if (!leads && isLeader) {
      item.append(element('span', 'player-actions', playerButton('Promote', 'leader', player), playerButton('Kick', 'players/kick', player)))
    }
    return item
  }))
  playerCount.textContent = `${lobby.players.length}/${lobby.maxPlayers}`
  renderColorPicker(lobby)
  renderLastResults(lobby)

  const previousLatestId = chatMessages.lastElementChild?.getAttribute('data-message-id')
  chatMessages.replaceChildren(...lobby.messages.map((chat) => {
    const item = element('li', '', element('strong', '', `${chat.name}: `), chat.text)
    item.dataset.messageId = String(chat.id)
    return item
  }))
  const latestMessage = lobby.messages.at(-1)
  if (latestMessage && String(latestMessage.id) !== previousLatestId) {
    chatMessages.lastElementChild?.scrollIntoView({ block: 'nearest' })
  }
  party?.update(lobby)
}

// A button on a player's row, for the leader to promote or kick them with.
function playerButton(label: string, action: 'leader' | 'players/kick', player: Player): HTMLButtonElement {
  const button = element('button', '', label)
  button.type = 'button'
  button.addEventListener('click', () => void managePlayer(action, player))
  return button
}

// One button per colour, the player's own ringed; a colour someone else has cannot be picked.
function renderColorPicker(lobby: Lobby): void {
  const own = lobby.players.find((player) => player.id === sessionId)?.color
  const taken = new Map(lobby.players.filter((player) => player.id !== sessionId).map((player) => [player.color, player.name]))
  colorPicker.replaceChildren(...PLAYER_COLORS.map((color) => {
    const owner = taken.get(color.id)
    const button = element('button')
    button.type = 'button'
    button.style.background = color.hex
    button.title = owner ? `${color.name} (${owner})` : color.name
    button.setAttribute('aria-label', owner ? `${color.name}, taken by ${owner}` : color.name)
    button.setAttribute('aria-pressed', String(color.id === own))
    button.disabled = owner !== undefined
    button.addEventListener('click', () => void lobbyAction('color', { color: color.id }))
    return button
  }))
}

function renderLastResults(lobby: Lobby): void {
  const results = lobby.lastResults
  lastResults.hidden = !results
  if (!results) return
  lastResultsTitle.textContent = `Last minigame: ${getMinigame(results.minigameId)?.name ?? results.minigameId}`
  renderStandings(lastResultsList, results.standings, lobby.players)
}

function renderMinigameList(): void {
  minigameList.replaceChildren(...MINIGAMES.map((minigame) => element('li', '',
    element('strong', '', minigame.name),
    element('span', 'minigame-meta', ` · ${playerCountText(minigame)}`),
    element('p', '', minigame.summary),
  )))
}

// The party screen takes the place of the lobby while the party is on. It has its own game connection, and goes when
// the party does.
function openParty(lobby: Lobby): void {
  if (party) return
  lobbyPanel.hidden = true
  party = openPartyScreen({
    root: partyPanel,
    sessionId,
    lobby,
    leaderAction: async (action: LeaderAction, body?: Record<string, unknown>) => {
      let problem: string | undefined
      await lobbyAction(action, body, (text) => {
        problem = text
      })
      return problem
    },
    onLeave: () => void leaveLobby(),
    onIdle: () => {
      closeParty()
      void refreshLobby()
    },
  })
}

function closeParty(): void {
  if (!party) return
  party.close()
  party = undefined
  if (currentLobby) lobbyPanel.hidden = false
}

async function managePlayer(action: 'leader' | 'players/kick', player: Player): Promise<void> {
  const confirmation = action === 'leader'
    ? `Promote ${player.name} to lobby leader? You will lose leader permissions.`
    : `Kick ${player.name} from the lobby?`
  if (!window.confirm(confirmation)) return
  if (await lobbyAction(action, { targetSessionId: player.id })) {
    setLobbyMessage(action === 'leader' ? `${player.name} is now the leader.` : `${player.name} was kicked.`)
  }
}

// The address of the page names the lobby the player is in (`?lobby=ABC123`), so it can be copied from the bar and
// sent to a friend, who joins by opening it. The rest of the address (the page's testing options) stays as it was.
function showLobbyInAddress(code?: string): void {
  const search = code === undefined ? searchWithoutLobby(window.location.search) : searchWithLobby(window.location.search, code)
  try {
    window.history.replaceState(null, '', window.location.pathname + search + window.location.hash)
  } catch {
    // A page that may not change its address (in a frame, say) works all the same.
  }
}

function enterLobby(lobby: Lobby, player: Player): void {
  activeCode.textContent = lobby.code
  showLobbyInAddress(lobby.code)
  lobbyUsernameInput.value = player.name
  usernameInput.value = player.name
  entryPanel.hidden = true
  lobbyPanel.hidden = false
  setLobbyMessage('')
  showLobbyState(lobby)
  beginPolling()
}

// Makes a lobby or joins one, with the button that asked for it off while that is under way.
async function openLobby(path: string, button: HTMLButtonElement | null, pending: string): Promise<void> {
  if (button) button.disabled = true
  setEntryMessage(pending)
  try {
    const result = await request<LobbyResponse>(path, 'POST', { sessionId, name: usernameInput.value })
    setEntryMessage('')
    enterLobby(result.lobby, result.player)
  } catch (error) {
    setEntryMessage(errorMessage(error), true)
  } finally {
    if (button) button.disabled = false
  }
}

async function joinLobby(event: SubmitEvent): Promise<void> {
  event.preventDefault()
  const code = codeInput.value.trim().toUpperCase()
  if (!code) {
    setEntryMessage('Enter a lobby code to join.', true)
    return
  }
  await openLobby(`/api/lobbies/${encodeURIComponent(code)}/join`, joinForm.querySelector('button[type="submit"]'), 'Joining lobby…')
}

async function refreshLobby(): Promise<void> {
  if (!currentLobby) return
  try {
    const result = await request<{ lobby: Lobby }>(
      `/api/lobbies/${encodeURIComponent(currentLobby.code)}?sessionId=${encodeURIComponent(sessionId)}`,
    )
    if (currentLobby) showLobbyState(result.lobby)
  } catch (error) {
    if (error instanceof Error && error.message === 'You are no longer in this lobby.') {
      returnToEntry()
      setEntryMessage(error.message, true)
      return
    }
    setLobbyMessage(errorMessage(error), true)
  }
}

function beginPolling(): void {
  window.clearInterval(pollTimer)
  pollTimer = window.setInterval(() => void refreshLobby(), LOBBY_POLL_MS)
}

async function sendChatMessage(event: SubmitEvent): Promise<void> {
  event.preventDefault()
  const text = chatInput.value.trim()
  if (!text) return
  const sendButton = chatForm.querySelector<HTMLButtonElement>('button[type="submit"]')
  if (sendButton) sendButton.disabled = true
  if (await lobbyAction('messages', { text })) {
    chatInput.value = ''
    setLobbyMessage('')
  }
  if (sendButton) sendButton.disabled = false
  chatInput.focus()
}

async function renamePlayer(event: SubmitEvent): Promise<void> {
  event.preventDefault()
  if (!currentLobby) return
  const saveButton = renameForm.querySelector<HTMLButtonElement>('button[type="submit"]')
  if (saveButton) saveButton.disabled = true
  try {
    const result = await lobbyRequest<LobbyResponse>(currentLobby, 'player', 'PATCH', { name: lobbyUsernameInput.value })
    lobbyUsernameInput.value = result.player.name
    usernameInput.value = result.player.name
    showLobbyState(result.lobby)
    setLobbyMessage('Username saved.')
  } catch (error) {
    setLobbyMessage(errorMessage(error), true)
  } finally {
    if (saveButton) saveButton.disabled = false
  }
}

async function startParty(): Promise<void> {
  startButton.disabled = true
  if (await lobbyAction('start')) setLobbyMessage('')
}

async function leaveLobby(): Promise<void> {
  if (!currentLobby) return
  const lobby = currentLobby
  window.clearInterval(pollTimer)
  try {
    await lobbyRequest<unknown>(lobby, 'player', 'DELETE')
  } catch (error) {
    setLobbyMessage(errorMessage(error), true)
    beginPolling()
    return
  }
  returnToEntry()
}

function returnToEntry(): void {
  closeParty()
  jukebox.close()
  window.clearInterval(pollTimer)
  currentLobby = null
  lobbyPanel.hidden = true
  entryPanel.hidden = false
  setLobbyMessage('')
  showLobbyInAddress()
}

const COPY_SUCCESS_MS = 2000
const COPY_FAILURE_MS = 8000
let copyResetTimer: number | undefined

function showCopyResult(failure?: string): void {
  window.clearTimeout(copyResetTimer)
  copyButton.textContent = failure === undefined ? 'Copied!' : 'Copy failed'
  copyButton.classList.toggle('is-error', failure !== undefined)
  copyStatus.textContent = failure ?? ''
  copyResetTimer = window.setTimeout(() => {
    copyButton.textContent = 'Copy'
    copyButton.classList.remove('is-error')
    copyStatus.textContent = ''
  }, failure === undefined ? COPY_SUCCESS_MS : COPY_FAILURE_MS)
}

// A page that is not on HTTPS has no clipboard to write to, so it copies the code from a selection of it. When that
// fails too, the code is left selected, so copying it by hand is one Ctrl+C away.
function copyFromSelection(reason: string): void {
  window.getSelection()?.selectAllChildren(activeCode)
  let copied = false
  try {
    copied = document.execCommand('copy')
  } catch {
    // The selection is there to be copied by hand.
  }
  showCopyResult(copied ? undefined : `${reason} The code is selected: press Ctrl+C to copy it yourself.`)
}

copyButton.addEventListener('click', () => {
  if (!currentLobby) return
  if (!navigator.clipboard) {
    copyFromSelection('Copying needs HTTPS.')
    return
  }
  void navigator.clipboard.writeText(currentLobby.code)
    .then(() => showCopyResult())
    .catch((error: unknown) => copyFromSelection(`Could not copy (${errorMessage(error)}).`))
})

createButton.addEventListener('click', () => void openLobby('/api/lobbies', createButton, 'Creating lobby…'))
joinForm.addEventListener('submit', (event) => void joinLobby(event))
renameForm.addEventListener('submit', (event) => void renamePlayer(event))
chatForm.addEventListener('submit', (event) => void sendChatMessage(event))
leaveButton.addEventListener('click', () => void leaveLobby())
startButton.addEventListener('click', () => void startParty())
renderMinigameList()

// A page opened at a link to a lobby (`?lobby=ABC123`) joins it. One that cannot be joined is taken out of the
// address, and its code is left in the join box with what went wrong.
const linkedCode = lobbyCodeFromSearch(window.location.search)
if (linkedCode) {
  codeInput.value = linkedCode
  void openLobby(
    `/api/lobbies/${encodeURIComponent(linkedCode)}/join`,
    joinForm.querySelector('button[type="submit"]'),
    `Joining lobby ${linkedCode}…`,
  ).then(() => {
    if (!currentLobby) showLobbyInAddress()
  })
}

window.addEventListener('beforeunload', () => {
  if (!currentLobby) return
  void fetch(`/api/lobbies/${encodeURIComponent(currentLobby.code)}/player`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId }),
    keepalive: true,
  })
})
