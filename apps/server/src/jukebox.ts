import {
  JUKEBOX_LEAD_IN_MS,
  JUKEBOX_MAX_PENDING,
  JUKEBOX_MAX_PER_PLAYER,
  JUKEBOX_MAX_QUEUE,
  JUKEBOX_MIN_PLAY_MS,
  trackLabel,
  type JukeboxNotice,
  type JukeboxNowPlaying,
  type JukeboxTrack,
  type PublicJukebox,
} from '../../../packages/shared/src/index.js'
import { HttpError } from './http.js'

// A lobby's jukebox: the song playing, the queue, and the songs waiting for the leader to accept them. It knows
// nothing of lobbies or the network: the lobby server says who is asking (and whether they lead), and a refusal is an
// `HttpError` that says why.
//
// Whoever adds a song to an empty jukebox starts it. Each song then plays for as long as it is, and the pages tell the
// server when it has ended (`ended`), or cannot be played (`unplayable`), and the next one starts. The server does not
// know how long a song is, so a jukebox that none of the pages reports on stays on its song until the leader skips it.

export type JukeboxUser = {
  id: string
  name: string
  isLeader: boolean
}

// A video as YouTube describes it (see `lookupVideo`).
export type JukeboxVideo = Pick<JukeboxTrack, 'videoId' | 'title' | 'channel'>

export type AddOutcome = 'playing' | 'queued' | 'pending'

// How many notices are kept for pages to pick up: each page reads them as it polls, so a few polls' worth.
const MAX_NOTICES = 20

export class Jukebox {
  requireApproval = false
  private version = 0
  private nextTrackId = 1
  private nextNoticeId = 1
  // With a song playing, the queue is what follows it; with none, the queue is empty.
  private current: JukeboxNowPlaying | undefined
  private queue: JukeboxTrack[] = []
  private pending: JukeboxTrack[] = []
  // Who is banned from adding songs, with the name they had. Kept by player, so leaving does not lift a ban.
  private readonly banned = new Map<string, string>()
  private notices: JukeboxNotice[] = []

  constructor(private readonly now: () => number = Date.now) {}

  // Why this player cannot add a song now, if they cannot. The lobby server asks before looking the video up, and `add`
  // asks again after (the player may have been banned meanwhile).
  assertCanAdd(by: JukeboxUser): void {
    if (by.isLeader) return
    if (this.banned.has(by.id)) throw new HttpError(403, 'The leader has banned you from adding songs.')
    if (this.waitingFor(by.id) >= JUKEBOX_MAX_PER_PLAYER) {
      throw new HttpError(409, `You can have ${JUKEBOX_MAX_PER_PLAYER} songs waiting at once. Wait for one to play, or take one back.`)
    }
  }

  // A player adds a song. It plays at once if nothing is playing, otherwise it joins the queue, or waits for the
  // leader if they ask to accept songs first. The leader's own songs never wait.
  add(by: JukeboxUser, video: JukeboxVideo): { track: JukeboxTrack; outcome: AddOutcome } {
    this.assertCanAdd(by)
    if (this.listed(video.videoId)) throw new HttpError(409, 'That song is already playing or in the queue.')
    const track: JukeboxTrack = { id: this.nextTrackId, ...video, byId: by.id, byName: by.name }
    if (this.requireApproval && !by.isLeader) {
      if (this.pending.length >= JUKEBOX_MAX_PENDING) throw new HttpError(409, 'Too many songs are waiting for the leader. Try again in a bit.')
      this.nextTrackId += 1
      this.pending.push(track)
      this.changed()
      return { track, outcome: 'pending' }
    }
    this.assertRoomInQueue()
    this.nextTrackId += 1
    return { track, outcome: this.enqueue(track) }
  }

  // The leader lets a song asked for into the queue.
  approve(trackId: number): JukeboxTrack {
    const track = this.pending.find((candidate) => candidate.id === trackId)
    if (!track) throw new HttpError(404, 'That song is no longer waiting for approval.')
    this.assertRoomInQueue()
    this.pending = this.pending.filter((candidate) => candidate !== track)
    const outcome = this.enqueue(track)
    this.notify(track.byId, outcome === 'playing' ? `${trackLabel(track)} was accepted and is playing.` : `${trackLabel(track)} was accepted and is in the queue.`)
    return track
  }

  // Takes a queued song, or a request, away: the leader can any, and everyone their own. (The song that is playing is
  // `skip`ped.) Whoever it was added by is told, if somebody else took it away.
  remove(trackId: number, by: Pick<JukeboxUser, 'id' | 'isLeader'>): JukeboxTrack {
    const asked = this.pending.find((candidate) => candidate.id === trackId)
    const track = asked ?? this.queue.find((candidate) => candidate.id === trackId)
    if (!track) throw new HttpError(404, 'That song is no longer in the queue.')
    if (!by.isLeader && track.byId !== by.id) throw new HttpError(403, 'Only the leader can remove a song someone else added.')
    if (asked) this.pending = this.pending.filter((candidate) => candidate !== track)
    else this.queue = this.queue.filter((candidate) => candidate !== track)
    if (track.byId !== by.id) {
      this.notify(track.byId, asked ? `${trackLabel(track)} was turned down.` : `${trackLabel(track)} was removed from the queue.`)
    }
    this.changed()
    return track
  }

  // The leader moves on to the next song.
  skip(): JukeboxTrack {
    if (!this.current) throw new HttpError(409, 'Nothing is playing.')
    const skipped = this.current
    this.advance()
    return skipped
  }

  // A page says the song it was playing has finished. Only the song that is playing counts (the page that finishes
  // last says it of one that is already over), and only once it has had time to play.
  ended(trackId: number): boolean {
    const current = this.current
    if (!current || current.id !== trackId || this.now() - current.startedAt < JUKEBOX_MIN_PLAY_MS) return false
    this.advance()
    return true
  }

  // A page cannot play the song (it is private, or its owner does not allow it to be played on other sites). It is
  // skipped, and whoever added it is told.
  unplayable(trackId: number): JukeboxTrack | undefined {
    const current = this.current
    if (!current || current.id !== trackId) return undefined
    this.notify(current.byId, `${trackLabel(current)} could not be played (YouTube would not play it here), so it was skipped.`)
    this.advance()
    return current
  }

  setRequireApproval(require: boolean): void {
    if (this.requireApproval === require) return
    this.requireApproval = require
    this.changed()
  }

  // The leader stops someone adding songs. Their songs in the queue and their requests go with it; the one that is
  // playing plays on (the leader can skip it).
  ban(playerId: string, name: string): void {
    this.banned.set(playerId, name)
    this.queue = this.queue.filter((track) => track.byId !== playerId)
    this.pending = this.pending.filter((track) => track.byId !== playerId)
    this.notify(playerId, 'The leader banned you from adding songs.')
    this.changed()
  }

  unban(playerId: string): void {
    if (!this.banned.delete(playerId)) throw new HttpError(404, 'That player is not banned.')
    this.notify(playerId, 'You can add songs again.')
    this.changed()
  }

  // A player has left the lobby. What they asked for is dropped (nobody is left to be told if it is turned down); what
  // they queued plays on.
  playerLeft(playerId: string): void {
    const before = this.pending.length
    this.pending = this.pending.filter((track) => track.byId !== playerId)
    if (this.pending.length !== before) this.changed()
  }

  snapshot(): PublicJukebox {
    return {
      version: this.version,
      serverTime: this.now(),
      requireApproval: this.requireApproval,
      ...(this.current ? { nowPlaying: { ...this.current } } : {}),
      queue: this.queue.map((track) => ({ ...track })),
      pending: this.pending.map((track) => ({ ...track })),
      banned: [...this.banned].map(([id, name]) => ({ id, name })),
      notices: this.notices.map((notice) => ({ ...notice })),
    }
  }

  private enqueue(track: JukeboxTrack): 'playing' | 'queued' {
    let outcome: 'playing' | 'queued'
    if (this.current) {
      this.queue.push(track)
      outcome = 'queued'
    } else {
      this.begin(track)
      outcome = 'playing'
    }
    this.changed()
    return outcome
  }

  private advance(): void {
    const next = this.queue.shift()
    if (next) this.begin(next)
    else this.current = undefined
    this.changed()
  }

  private begin(track: JukeboxTrack): void {
    this.current = { ...track, startedAt: this.now() + JUKEBOX_LEAD_IN_MS }
  }

  private assertRoomInQueue(): void {
    if (this.queue.length >= JUKEBOX_MAX_QUEUE) throw new HttpError(409, 'The queue is full.')
  }

  private listed(videoId: string): boolean {
    return this.current?.videoId === videoId
      || this.queue.some((track) => track.videoId === videoId)
      || this.pending.some((track) => track.videoId === videoId)
  }

  private waitingFor(playerId: string): number {
    return [...this.queue, ...this.pending].filter((track) => track.byId === playerId).length
  }

  private notify(playerId: string, text: string): void {
    this.notices.push({ id: this.nextNoticeId, playerId, text })
    this.nextNoticeId += 1
    if (this.notices.length > MAX_NOTICES) this.notices.shift()
  }

  private changed(): void {
    this.version += 1
  }
}
