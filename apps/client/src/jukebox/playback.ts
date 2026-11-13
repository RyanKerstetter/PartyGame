import {
  playbackPosition,
  resyncTarget,
  type JukeboxNowPlaying,
  type PublicJukebox,
} from '../../../../packages/shared/src/index.ts'
import { isUnplayableError, PlayerState, YouTubePlayer } from './youtube.ts'

// Keeps this page's player where the lobby's song is. The server says which song is on and when it started (on its own
// clock); this works out where in it the page should be and starts the song there, a little before its start if it has
// not started yet, and jumps back to the right place if the page falls behind (it buffered, or its tab slept). It tells
// the server when the song ends or cannot be played. What is shown is the panel's (`jukebox.ts`).

export type PlaybackStatus =
  | 'idle' // nothing is on
  | 'loading' // YouTube's player, or the song, is loading
  | 'waiting' // the song has been loaded and is about to start
  | 'playing'
  | 'blocked' // the browser will not play sound until the listener clicks
  | 'paused' // something outside the page paused it (a media key, another app): the listener rejoins when they choose
  | 'failed' // YouTube's player cannot be loaded or cannot play this

export type PlaybackEvents = {
  // The song this page was playing has finished.
  ended(trackId: number): void
  // It cannot be played by anyone (it is private, or not for embedding).
  unplayable(trackId: number): void
  // What the panel shows has changed.
  changed(): void
}

// How many of the latest readings of the server's clock are kept to work out how far it is from this page's.
const CLOCK_SAMPLES = 10
// A song that has been loaded for this long and is still not playing has been stopped by the browser.
const BLOCKED_AFTER_MS = 3_500
// After the player fails to load, the wait before it is tried again (a poll would otherwise try every 1.5 s).
const RETRY_PLAYER_MS = 15_000

export class JukeboxPlayback {
  status: PlaybackStatus = 'idle'
  // What went wrong, when `status` is 'failed'.
  failure = ''
  private player: YouTubePlayer | undefined
  private creating = false
  private retryAt = 0
  // The song the lobby says is on, and the one the player has been given.
  private wanted: JukeboxNowPlaying | undefined
  private loadedId: number | undefined
  private loadedAt = 0
  // Whether the page has been checked against the server's clock since the song started playing.
  private settled = false
  private startTimer: number | undefined
  private endedId: number | undefined
  private unplayableId: number | undefined
  private readonly clockOffsets: number[] = []
  private percent = 50
  private muted = false
  private destroyed = false

  constructor(
    private readonly host: HTMLElement,
    private readonly events: PlaybackEvents,
  ) {}

  // The lobby's jukebox as the server last said it is.
  follow(state: PublicJukebox): void {
    // A reading is the server's clock when it answered less the page's when it heard, so the slowest answers read
    // low: the highest of a few is the nearest to the truth.
    this.clockOffsets.push(state.serverTime - Date.now())
    if (this.clockOffsets.length > CLOCK_SAMPLES) this.clockOffsets.shift()
    this.wanted = state.nowPlaying
    this.apply()
  }

  // Called about once a second: checks the page is where the song is, and notices a browser that will not play.
  tick(): void {
    const { player, wanted } = this
    if (!player || !wanted || this.loadedId !== wanted.id) return
    const position = this.positionOf(wanted)
    const state = player.state
    if (position < 0) this.setStatus('waiting')
    else if (state === PlayerState.playing || state === PlayerState.buffering) {
      if (state === PlayerState.playing) {
        const target = resyncTarget(position, player.time, this.settled)
        if (target !== undefined && (player.duration === 0 || target < player.duration)) player.seek(target)
        this.settled = true
      }
      this.setStatus('playing')
    } else if (state === PlayerState.paused) this.setStatus('paused')
    else if (state !== PlayerState.ended && performance.now() - this.loadedAt > BLOCKED_AFTER_MS) this.setStatus('blocked')
    this.events.changed()
  }

  // How far into the song the player is, for a progress bar.
  progress(): { time: number; duration: number } | undefined {
    const { player, wanted } = this
    if (!player || !wanted || this.loadedId !== wanted.id || this.status !== 'playing') return undefined
    return { time: player.time, duration: player.duration }
  }

  // The listener clicked (browsers allow sound from then on), or chose to rejoin: the song is started again from where
  // it should be.
  listen(): void {
    if (this.player && this.wanted) this.load(this.wanted)
  }

  setVolume(percent: number, muted: boolean): void {
    this.percent = percent
    this.muted = muted
    this.player?.setVolume(muted ? 0 : percent)
  }

  destroy(): void {
    this.destroyed = true
    this.clearStartTimer()
    this.player?.destroy()
    this.player = undefined
    this.host.replaceChildren()
  }

  private apply(): void {
    const wanted = this.wanted
    if (!wanted) {
      this.clearStartTimer()
      if (this.loadedId !== undefined) this.player?.stop()
      this.loadedId = undefined
      this.setStatus('idle')
    } else if (!this.player) {
      void this.createPlayer()
    } else if (this.loadedId !== wanted.id) {
      this.load(wanted)
    }
    this.events.changed()
  }

  private async createPlayer(): Promise<void> {
    if (this.creating || performance.now() < this.retryAt) return
    this.creating = true
    this.setStatus('loading')
    try {
      const player = await YouTubePlayer.create(this.host, {
        onState: (state) => this.playerState(state),
        onError: (code) => this.playerError(code),
      })
      if (this.destroyed) {
        player.destroy()
        return
      }
      this.player = player
      player.setVolume(this.muted ? 0 : this.percent)
    } catch (error) {
      this.retryAt = performance.now() + RETRY_PLAYER_MS
      this.failure = error instanceof Error ? error.message : 'Could not load the YouTube player.'
      this.setStatus('failed')
    } finally {
      this.creating = false
    }
    this.apply()
  }

  // Gives the player the song: playing from where it should be now, or, if it has not started, ready at its start and
  // played the moment it does.
  private load(track: JukeboxNowPlaying): void {
    const player = this.player
    if (!player) return
    this.clearStartTimer()
    this.loadedId = track.id
    this.loadedAt = performance.now()
    this.settled = false
    const position = this.positionOf(track)
    if (position >= 0) {
      player.load(track.videoId, position)
      this.setStatus('loading')
    } else {
      player.cue(track.videoId, 0)
      this.setStatus('waiting')
      this.startTimer = window.setTimeout(() => {
        if (this.loadedId === track.id) player.play()
      }, -position * 1000)
    }
  }

  private playerState(state: number): void {
    if (state !== PlayerState.ended || this.loadedId === undefined || this.loadedId !== this.wanted?.id) return
    if (this.endedId === this.loadedId) return
    this.endedId = this.loadedId
    this.events.ended(this.loadedId)
  }

  private playerError(code: number): void {
    const id = this.loadedId
    if (id === undefined || id !== this.wanted?.id) return
    if (isUnplayableError(code)) {
      if (this.unplayableId === id) return
      this.unplayableId = id
      this.events.unplayable(id)
      return
    }
    this.failure = 'YouTube’s player ran into a problem with this song.'
    this.setStatus('failed')
    this.events.changed()
  }

  private positionOf(track: JukeboxNowPlaying): number {
    return playbackPosition(track.startedAt, Date.now() + this.clockOffset())
  }

  private clockOffset(): number {
    return this.clockOffsets.length > 0 ? Math.max(...this.clockOffsets) : 0
  }

  private clearStartTimer(): void {
    window.clearTimeout(this.startTimer)
    this.startTimer = undefined
  }

  private setStatus(status: PlaybackStatus): void {
    this.status = status
  }
}
