import { randomInt } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import geckos from '@geckos.io/server'
import {
  CHAT_MAX_LENGTH,
  EVENTS,
  freeColor,
  isColorId,
  isMinigameId,
  LOBBY_CODE_LENGTH,
  LOBBY_MAX_PLAYERS,
  MinigameLink,
  NAME_MAX_LENGTH,
  parseYouTubeVideoId,
  PingSchema,
  SessionJoinSchema,
  SessionReadySchema,
  type ChatMessage,
  type PublicLobby,
  type PublicPlayer,
  type RunPlayer,
} from '../../../packages/shared/src/index.js'
import { HttpError, CORS_HEADERS, readJson, requireSessionField, sendJson } from './http.js'
import { Jukebox, type JukeboxUser } from './jukebox.js'
import { Logger } from './log.js'
import { serverMinigames } from './minigames/index.js'
import { PartySession, type SessionConnection } from './session.js'
import { StaticFiles } from './static-files.js'
import { lookupVideo } from './youtube.js'

// The game host (github.com/RyanKerstetter/Host) sets HOST, PORT and UDP_PORT. The pages, the lobby API and Geckos
// signaling all share the one web port.
const host = process.env.HOST ?? '127.0.0.1'
const port = readPort('PORT', 9210)
// WebRTC runs over UDP. Geckos puts every connection on this one port, so it is the only one to open in the firewall.
const udpPort = readPort('UDP_PORT', 10_010)
// A STUN server lets the game server learn its public address when it is behind NAT. A comma-separated list, or empty
// for none.
const iceServers = (process.env.WEBRTC_ICE_SERVERS ?? 'stun:stun.l.google.com:19302')
  .split(',')
  .map((urls) => urls.trim())
  .filter(Boolean)
  .map((urls) => ({ urls }))
const codeCharacters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
// A player who has not been heard from for this long is dropped from the lobby. Long, because a browser throttles a
// tab that is not showing.
const playerTimeoutMs = 15 * 60_000
const maxPlayers = Number(process.env.LOBBY_MAX_PLAYERS ?? LOBBY_MAX_PLAYERS)

if (!Number.isInteger(maxPlayers) || maxPlayers < 1 || maxPlayers > LOBBY_MAX_PLAYERS) {
  throw new Error(`LOBBY_MAX_PLAYERS must be a whole number from 1 to ${LOBBY_MAX_PLAYERS}.`)
}

function readPort(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback)
  if (!Number.isInteger(value) || value < 1025 || value > 65_535) {
    throw new Error(`${name} must be an integer from 1025 to 65535.`)
  }
  return value
}

type Player = PublicPlayer & { lastSeen: number }

type Lobby = {
  code: string
  players: Map<string, Player>
  leaderId: string
  messages: ChatMessage[]
  nextMessageId: number
  session: PartySession
  jukebox: Jukebox
}

const lobbies = new Map<string, Lobby>()
const log = new Logger()
const gameServer = geckos({ multiplex: true, portRange: { min: udpPort, max: udpPort }, iceServers })
const clientFiles = new StaticFiles(fileURLToPath(new URL('../../client/dist', import.meta.url)))
// Anyone can ask to join any lobby, so a kind of refusal is logged once in this long.
const REFUSAL_LOG_MS = 10_000
const LOBBY_NOT_FOUND = 'Lobby not found. Check the code and try again.'

function normalizeName(name: string): string {
  return name.trim().slice(0, NAME_MAX_LENGTH) || 'Player'
}

function createLobbyCode(): string {
  for (;;) {
    let code = ''
    for (let index = 0; index < LOBBY_CODE_LENGTH; index += 1) code += codeCharacters[randomInt(codeCharacters.length)]
    if (!lobbies.has(code)) return code
  }
}

function getUniqueName(lobby: Lobby, sessionId: string, requestedName: string): string {
  const baseName = normalizeName(requestedName)
  const usedNames = new Set(
    [...lobby.players.values()].filter((player) => player.id !== sessionId).map((player) => player.name.toLocaleLowerCase()),
  )
  if (!usedNames.has(baseName.toLocaleLowerCase())) return baseName
  for (let suffix = 1; ; suffix += 1) {
    const suffixText = String(suffix)
    const candidate = `${baseName.slice(0, NAME_MAX_LENGTH - suffixText.length)}${suffixText}`
    if (!usedNames.has(candidate.toLocaleLowerCase())) return candidate
  }
}

function toPublicLobby(lobby: Lobby): PublicLobby {
  return {
    code: lobby.code,
    players: [...lobby.players.values()].map(({ id, name, color }) => ({ id, name, color })),
    leaderId: lobby.leaderId,
    messages: lobby.messages,
    maxPlayers,
    session: lobby.session.publicSession(),
    jukebox: lobby.jukebox.snapshot(),
    ...(lobby.session.lastResults ? { lastResults: lobby.session.lastResults } : {}),
  }
}

function runPlayers(lobby: Lobby): RunPlayer[] {
  return [...lobby.players.values()].map(({ id, name, color }) => ({ id, name, color }))
}

function upsertPlayer(lobby: Lobby, sessionId: string, name: string): PublicPlayer {
  const existing = lobby.players.get(sessionId)
  const color = existing?.color ?? freeColor([...lobby.players.values()].map((player) => player.color)) ?? 0
  const player: Player = { id: sessionId, name: getUniqueName(lobby, sessionId, name), color, lastSeen: Date.now() }
  lobby.players.set(sessionId, player)
  return { id: player.id, name: player.name, color: player.color }
}

type Departure = 'left lobby' | 'kicked from lobby' | 'timed out of lobby'

function dropPlayer(lobby: Lobby, sessionId: string, departure: Departure, by?: string): boolean {
  const name = lobby.players.get(sessionId)?.name
  const removed = lobby.players.delete(sessionId)
  lobby.session.removePlayer(sessionId)
  lobby.jukebox.playerLeft(sessionId)
  if (removed) log.info(`player ${departure}`, { lobby: lobby.code, name, by, players: `${lobby.players.size}/${maxPlayers}` })
  return removed
}

function promoteOldestPlayer(lobby: Lobby): void {
  if (lobby.players.has(lobby.leaderId)) return
  const oldest = lobby.players.keys().next()
  if (oldest.done) {
    lobby.session.end()
    lobbies.delete(lobby.code)
    log.info('lobby closed', { lobby: lobby.code, reason: 'no players left', lobbies: lobbies.size })
  } else {
    lobby.leaderId = oldest.value
    log.info('leader changed', { lobby: lobby.code, leader: lobby.players.get(oldest.value)?.name, reason: 'the leader left' })
  }
}

function getPlayerRequest(body: Record<string, unknown>): { sessionId: string; name: string } {
  const sessionId = requireBodySessionId(body)
  if (body.name !== undefined && typeof body.name !== 'string') throw new HttpError(400, 'Username must be text.')
  return { sessionId, name: normalizeName(typeof body.name === 'string' ? body.name : '') }
}

function requireBodySessionId(body: Record<string, unknown>): string {
  return requireSessionField(body, 'sessionId', 'A valid session ID is required.')
}

function requireMember(lobby: Lobby, sessionId: string): Player {
  const player = lobby.players.get(sessionId)
  if (!player) throw new HttpError(404, 'You are no longer in this lobby.')
  return player
}

function requireLeader(lobby: Lobby, sessionId: string): void {
  if (sessionId !== lobby.leaderId || !lobby.players.has(sessionId)) {
    throw new HttpError(403, 'Only the lobby leader can do that.')
  }
}

function refuseJoin(code: string, name: string | undefined, status: number, message: string, kind: string): never {
  log.warn('join rejected', { lobby: code, name, reason: message }, { key: `join-rejected:${kind}`, everyMs: REFUSAL_LOG_MS })
  throw new HttpError(status, message)
}

async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (request.method === 'OPTIONS') {
    response.writeHead(204, CORS_HEADERS)
    response.end()
    return
  }

  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`)
  // The game host asks this to see that the server is up.
  if (request.method === 'GET' && url.pathname === '/health') return sendJson(response, 200, { ok: true })
  if (clientFiles.serve(request, response, url.pathname)) return

  const pathParts = url.pathname.split('/').filter(Boolean)

  if (request.method === 'POST' && url.pathname === '/api/lobbies') {
    const playerRequest = getPlayerRequest(await readJson(request))
    const code = createLobbyCode()
    const lobby: Lobby = {
      code,
      players: new Map(),
      leaderId: playerRequest.sessionId,
      messages: [],
      nextMessageId: 1,
      session: new PartySession({ lobbyCode: code, minigames: serverMinigames, log }),
      jukebox: new Jukebox(),
    }
    const player = upsertPlayer(lobby, playerRequest.sessionId, playerRequest.name)
    lobbies.set(code, lobby)
    log.info('lobby created', { lobby: code, leader: player.name, lobbies: lobbies.size })
    sendJson(response, 201, { lobby: toPublicLobby(lobby), player })
    return
  }

  if (pathParts[0] !== 'api' || pathParts[1] !== 'lobbies' || !pathParts[2]) throw new HttpError(404, 'Route not found.')

  const isAction = (name: string): boolean => request.method === 'POST' && pathParts.slice(3).join('/') === name
  const lobby = lobbies.get(pathParts[2].toUpperCase())
  if (!lobby) {
    if (isAction('join')) refuseJoin(pathParts[2].slice(0, LOBBY_CODE_LENGTH * 2), undefined, 404, LOBBY_NOT_FOUND, 'not-found')
    throw new HttpError(404, LOBBY_NOT_FOUND)
  }
  const nameOf = (sessionId: string): string | undefined => lobby.players.get(sessionId)?.name
  const reply = (status = 200, extra: Record<string, unknown> = {}): void => {
    sendJson(response, status, { lobby: toPublicLobby(lobby), ...extra })
  }
  // A request only the leader can make: its body and who sent it.
  const leaderRequest = async (): Promise<{ body: Record<string, unknown>; sessionId: string }> => {
    const body = await readJson(request)
    const sessionId = requireBodySessionId(body)
    requireLeader(lobby, sessionId)
    return { body, sessionId }
  }
  // Who is asking the jukebox for something, and whether they lead.
  const jukeboxUser = (sessionId: string): JukeboxUser => {
    const player = requireMember(lobby, sessionId)
    return { id: player.id, name: player.name, isLeader: player.id === lobby.leaderId }
  }
  const trackIdIn = (body: Record<string, unknown>): number => {
    if (typeof body.trackId !== 'number' || !Number.isInteger(body.trackId)) throw new HttpError(400, 'A song is required.')
    return body.trackId
  }

  // A party that has started can still be joined: the new player plays from the next minigame on.
  if (isAction('join')) {
    const playerRequest = getPlayerRequest(await readJson(request))
    const rejoining = lobby.players.has(playerRequest.sessionId)
    if (!rejoining && lobby.players.size >= maxPlayers) {
      refuseJoin(lobby.code, playerRequest.name, 409, `Lobby is full. The maximum is ${maxPlayers} players.`, 'full')
    }
    const player = upsertPlayer(lobby, playerRequest.sessionId, playerRequest.name)
    log.info(rejoining ? 'player rejoined' : 'player joined', { lobby: lobby.code, name: player.name, players: `${lobby.players.size}/${maxPlayers}` })
    return reply(200, { player })
  }

  // A player picks a colour nobody else has.
  if (isAction('color')) {
    const body = await readJson(request)
    const player = requireMember(lobby, requireBodySessionId(body))
    if (!isColorId(body.color)) throw new HttpError(400, 'Pick a colour from the list.')
    if ([...lobby.players.values()].some((other) => other.id !== player.id && other.color === body.color)) {
      throw new HttpError(409, 'Someone else has that colour.')
    }
    player.color = body.color
    return reply()
  }

  // The leader starts the party: everyone goes to the minigame picker.
  if (isAction('start')) {
    const { sessionId } = await leaderRequest()
    if (!lobby.session.start()) throw new HttpError(409, 'The party has already started.')
    log.info('party started', { lobby: lobby.code, by: nameOf(sessionId), players: lobby.players.size })
    return reply()
  }

  // The leader picks the minigame everyone plays next, from the picker or from the last one's results.
  if (isAction('minigame')) {
    const { body } = await leaderRequest()
    if (!isMinigameId(body.minigameId)) throw new HttpError(400, 'Pick a minigame from the list.')
    const problem = lobby.session.pick(body.minigameId, runPlayers(lobby))
    if (problem) throw new HttpError(409, problem)
    return reply()
  }

  // The leader calls off the minigame that is on, or leaves the results, for the picker.
  if (isAction('minigame/stop')) {
    await leaderRequest()
    lobby.session.backToPicking()
    return reply()
  }

  // The leader takes everyone back to the lobby.
  if (isAction('end')) {
    const { sessionId } = await leaderRequest()
    if (lobby.session.end()) log.info('party ended', { lobby: lobby.code, by: nameOf(sessionId) })
    return reply()
  }

  if (isAction('messages')) {
    const body = await readJson(request)
    const player = requireMember(lobby, requireBodySessionId(body))
    if (typeof body.text !== 'string') throw new HttpError(400, 'Message must be text.')
    const text = body.text.trim()
    if (!text) throw new HttpError(400, 'Message cannot be empty.')
    if (text.length > CHAT_MAX_LENGTH) throw new HttpError(400, `Message must be ${CHAT_MAX_LENGTH} characters or fewer.`)
    player.lastSeen = Date.now()
    lobby.messages.push({ id: lobby.nextMessageId, playerId: player.id, name: player.name, text })
    lobby.nextMessageId += 1
    if (lobby.messages.length > 100) lobby.messages.shift()
    return reply(201)
  }

  if (isAction('leader')) {
    const { body, sessionId } = await leaderRequest()
    const target = requireSessionField(body, 'targetSessionId', 'A valid target player is required.')
    if (!lobby.players.has(target)) throw new HttpError(404, 'Player is no longer in this lobby.')
    lobby.leaderId = target
    log.info('leader changed', { lobby: lobby.code, leader: nameOf(target), by: nameOf(sessionId) })
    return reply()
  }

  if (isAction('players/kick')) {
    const { body, sessionId } = await leaderRequest()
    const target = requireSessionField(body, 'targetSessionId', 'A valid target player is required.')
    if (target === lobby.leaderId) throw new HttpError(400, 'The lobby leader cannot be kicked.')
    if (!dropPlayer(lobby, target, 'kicked from lobby', nameOf(sessionId))) throw new HttpError(404, 'Player is no longer in this lobby.')
    return reply()
  }

  // The jukebox, in the lobby and in a party. Anyone can add a song, take one of their own back, and say that the song
  // they were playing has ended or cannot be played; the rest is the leader's.
  if (isAction('jukebox/add')) {
    const body = await readJson(request)
    const sessionId = requireBodySessionId(body)
    const videoId = typeof body.url === 'string' ? parseYouTubeVideoId(body.url) : undefined
    if (!videoId) throw new HttpError(400, 'That is not a YouTube link. Paste the address of a video.')
    lobby.jukebox.assertCanAdd(jukeboxUser(sessionId))
    const video = await lookupVideo(videoId)
    // Looking the video up takes a moment, in which the player may have been banned or left: who they are is checked again.
    const by = jukeboxUser(sessionId)
    const { outcome } = lobby.jukebox.add(by, video)
    log.info('jukebox song added', { lobby: lobby.code, by: by.name, title: video.title, outcome })
    return reply(201, { outcome })
  }

  if (isAction('jukebox/remove')) {
    const body = await readJson(request)
    lobby.jukebox.remove(trackIdIn(body), jukeboxUser(requireBodySessionId(body)))
    return reply()
  }

  // A page's song has ended, or cannot be played. Every page says so, and the first to is the one that counts.
  if (isAction('jukebox/ended')) {
    const body = await readJson(request)
    jukeboxUser(requireBodySessionId(body))
    lobby.jukebox.ended(trackIdIn(body))
    return reply()
  }

  if (isAction('jukebox/unplayable')) {
    const body = await readJson(request)
    const by = jukeboxUser(requireBodySessionId(body))
    const skipped = lobby.jukebox.unplayable(trackIdIn(body))
    if (skipped) log.warn('jukebox song could not be played', { lobby: lobby.code, title: skipped.title, reportedBy: by.name })
    return reply()
  }

  if (isAction('jukebox/skip')) {
    const { sessionId } = await leaderRequest()
    const skipped = lobby.jukebox.skip()
    log.info('jukebox song skipped', { lobby: lobby.code, by: nameOf(sessionId), title: skipped.title })
    return reply()
  }

  if (isAction('jukebox/approve')) {
    const { body } = await leaderRequest()
    lobby.jukebox.approve(trackIdIn(body))
    return reply()
  }

  if (isAction('jukebox/settings')) {
    const { body, sessionId } = await leaderRequest()
    if (typeof body.requireApproval !== 'boolean') throw new HttpError(400, 'Say whether songs need approval.')
    lobby.jukebox.setRequireApproval(body.requireApproval)
    log.info('jukebox approval changed', { lobby: lobby.code, by: nameOf(sessionId), requireApproval: body.requireApproval })
    return reply()
  }

  if (isAction('jukebox/ban')) {
    const { body, sessionId } = await leaderRequest()
    const target = requireSessionField(body, 'targetSessionId', 'A valid target player is required.')
    if (target === lobby.leaderId) throw new HttpError(400, 'The lobby leader cannot be banned from the jukebox.')
    const name = nameOf(target)
    if (name === undefined) throw new HttpError(404, 'Player is no longer in this lobby.')
    lobby.jukebox.ban(target, name)
    log.info('jukebox player banned', { lobby: lobby.code, name, by: nameOf(sessionId) })
    return reply()
  }

  if (isAction('jukebox/unban')) {
    const { body, sessionId } = await leaderRequest()
    const target = requireSessionField(body, 'targetSessionId', 'A valid target player is required.')
    lobby.jukebox.unban(target)
    log.info('jukebox player unbanned', { lobby: lobby.code, by: nameOf(sessionId) })
    return reply()
  }

  if (request.method === 'GET' && pathParts.length === 3) {
    const sessionId = url.searchParams.get('sessionId')
    if (!sessionId) throw new HttpError(400, 'A session ID is required.')
    requireMember(lobby, sessionId).lastSeen = Date.now()
    return reply()
  }

  if (pathParts.length === 4 && pathParts[3] === 'player') {
    if (request.method === 'PATCH') {
      const playerRequest = getPlayerRequest(await readJson(request))
      requireMember(lobby, playerRequest.sessionId)
      return reply(200, { player: upsertPlayer(lobby, playerRequest.sessionId, playerRequest.name) })
    }
    if (request.method === 'DELETE') {
      const playerRequest = getPlayerRequest(await readJson(request))
      dropPlayer(lobby, playerRequest.sessionId, 'left lobby')
      promoteOldestPlayer(lobby)
      sendJson(response, 200, { success: true })
      return
    }
  }

  throw new HttpError(404, 'Route not found.')
}

const server = createServer((request, response) => {
  void handleRequest(request, response).catch((error: unknown) => {
    if (response.headersSent) {
      response.destroy(error instanceof Error ? error : undefined)
      return
    }
    if (error instanceof HttpError) {
      sendJson(response, error.status, { error: error.message })
      return
    }
    log.error('lobby request failed', { method: request.method, path: request.url?.split('?')[0].slice(0, 100) }, error)
    sendJson(response, 500, { error: 'The lobby server encountered an unexpected error.' })
  })
})

const cleanupTimer = setInterval(() => {
  const expiredBefore = Date.now() - playerTimeoutMs
  for (const lobby of lobbies.values()) {
    for (const [sessionId, player] of lobby.players) {
      if (player.lastSeen < expiredBefore) dropPlayer(lobby, sessionId, 'timed out of lobby')
    }
    promoteOldestPlayer(lobby)
  }
}, 15_000)
cleanupTimer.unref()

// The game connection: a page opens one when its lobby's party starts, says who it is, and from then on hears where
// the party is and carries the minigames' messages both ways.
gameServer.onConnection((channel) => {
  let joined: { lobby: Lobby; connection: SessionConnection } | undefined

  const refuse = (message: string, lobbyCode?: string): void => {
    channel.emit(EVENTS.error, { message }, { reliable: true })
    log.warn('game connection refused', { lobby: lobbyCode, reason: message }, { key: 'game-connection-refused', everyMs: REFUSAL_LOG_MS })
  }

  channel.on(EVENTS.join, (data) => {
    if (joined) return
    const parsed = SessionJoinSchema.safeParse(data)
    if (!parsed.success) {
      refuse('A valid lobby code and session ID are required.')
      return
    }
    const lobby = lobbies.get(parsed.data.lobbyCode.toUpperCase())
    const player = lobby?.players.get(parsed.data.sessionId)
    if (!lobby || !player) {
      refuse('You are no longer in this lobby.', lobby?.code)
      return
    }
    if (lobby.session.phase === 'idle') {
      refuse('The party has not started.', lobby.code)
      return
    }
    const playerId = player.id
    player.lastSeen = Date.now()
    const connection: SessionConnection = {
      playerId,
      emit: (event, payload, options) => channel.emit(event, payload as never, options),
      link: new MinigameLink(channel, {
        message: (runId, type, payload) => lobby.session.receive(playerId, runId, type, payload),
      }),
    }
    joined = { lobby, connection }
    channel.emit(EVENTS.joined, { playerId }, { reliable: true })
    lobby.session.connect(connection)
    log.info('player connected to party', { lobby: lobby.code, name: player.name })
  })

  channel.on(EVENTS.ready, (data) => {
    const parsed = SessionReadySchema.safeParse(data)
    if (joined && parsed.success) joined.lobby.session.ready(joined.connection.playerId, parsed.data.runId)
  })

  channel.on(EVENTS.ping, (data) => {
    const parsed = PingSchema.safeParse(data)
    if (!joined || !parsed.success) return
    const player = joined.lobby.players.get(joined.connection.playerId)
    if (player) player.lastSeen = Date.now()
    channel.emit(EVENTS.pong, { clientTime: parsed.data.clientTime, serverTime: performance.now() })
  })

  channel.onDisconnect(() => {
    if (!joined) return
    joined.lobby.session.disconnect(joined.connection)
    const name = joined.lobby.players.get(joined.connection.playerId)?.name
    if (name) log.info('player disconnected from party', { lobby: joined.lobby.code, name })
  })
})
// Geckos answers /.wrtc on the same server, and leaves every other request to the handler above.
gameServer.addServer(server)
server.listen(port, host, () => log.info('server listening', { host, port, udpPort, clientFiles: clientFiles.size }))
log.info('minigames', { ids: [...serverMinigames.keys()].join(',') })
