// The part of YouTube's IFrame Player API the jukebox uses (https://developers.google.com/youtube/iframe_api_reference),
// loaded from YouTube the first time a song is played, and a player made from it. The API is a script that makes an
// <iframe> of its own, so the types here are only what is called.

type ApiPlayer = {
  loadVideoById(options: { videoId: string; startSeconds?: number }): void
  cueVideoById(options: { videoId: string; startSeconds?: number }): void
  playVideo(): void
  stopVideo(): void
  seekTo(seconds: number, allowSeekAhead: boolean): void
  setVolume(volume: number): void
  getCurrentTime(): number
  getDuration(): number
  getPlayerState(): number
  destroy(): void
}

type Api = {
  Player: new (
    target: HTMLElement,
    options: {
      width: string
      height: string
      host: string
      playerVars: Record<string, string | number>
      events: {
        onReady: () => void
        onStateChange: (event: { data: number }) => void
        onError: (event: { data: number }) => void
      }
    },
  ) => ApiPlayer
}

declare global {
  interface Window {
    YT?: Api
    onYouTubeIframeAPIReady?: () => void
  }
}

export const PlayerState = { unstarted: -1, ended: 0, playing: 1, paused: 2, buffering: 3, cued: 5 } as const

// The errors that mean this video will not play for anyone: it does not exist, is private, or its owner does not allow
// it on other sites (2 is an invalid id, 100 missing or private, 101 and 150 not for embedding). Others (5, a problem
// with the browser's player) can be this page's alone.
const UNPLAYABLE_ERRORS = new Set([2, 100, 101, 150])
export function isUnplayableError(code: number): boolean {
  return UNPLAYABLE_ERRORS.has(code)
}

const API_URL = 'https://www.youtube.com/iframe_api'
const API_TIMEOUT_MS = 15_000
let apiLoading: Promise<Api> | undefined

function loadApi(): Promise<Api> {
  if (window.YT?.Player) return Promise.resolve(window.YT)
  apiLoading ??= new Promise<Api>((resolve, reject) => {
    const fail = (): void => {
      apiLoading = undefined
      script.remove()
      reject(new Error('Could not load the YouTube player. Is youtube.com reachable?'))
    }
    const previous = window.onYouTubeIframeAPIReady
    const timeout = window.setTimeout(fail, API_TIMEOUT_MS)
    window.onYouTubeIframeAPIReady = () => {
      window.clearTimeout(timeout)
      previous?.()
      if (window.YT?.Player) resolve(window.YT)
      else fail()
    }
    const script = document.createElement('script')
    script.src = API_URL
    script.async = true
    script.addEventListener('error', fail)
    document.head.append(script)
  })
  return apiLoading
}

export type PlayerHandlers = {
  onState(state: number): void
  onError(code: number): void
}

// One YouTube player, in the page: plays, cues and seeks, at a volume from 0 to 100. Its video is not shown by the
// player's own controls (they are off, and clicks do not reach it), so what it plays is the lobby's to choose.
export class YouTubePlayer {
  private constructor(private readonly player: ApiPlayer, private readonly mountPoint: HTMLElement) {}

  // Makes the player inside `host` and resolves once it is ready for a song.
  static async create(host: HTMLElement, handlers: PlayerHandlers): Promise<YouTubePlayer> {
    const api = await loadApi()
    const mountPoint = document.createElement('div')
    host.replaceChildren(mountPoint)
    return new Promise<YouTubePlayer>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('The YouTube player did not start.')), API_TIMEOUT_MS)
      const player: ApiPlayer = new api.Player(mountPoint, {
        width: '100%',
        height: '100%',
        // The player is YouTube's, and a page that plays it tells YouTube about its viewers; this address is the one
        // for embedding without cookies.
        host: 'https://www.youtube-nocookie.com',
        playerVars: {
          autoplay: 0,
          controls: 0,
          disablekb: 1,
          fs: 0,
          iv_load_policy: 3,
          playsinline: 1,
          rel: 0,
          ...(window.location.protocol.startsWith('http') ? { origin: window.location.origin } : {}),
        },
        events: {
          onReady: () => {
            window.clearTimeout(timeout)
            resolve(new YouTubePlayer(player, mountPoint))
          },
          onStateChange: (event) => handlers.onState(event.data),
          onError: (event) => handlers.onError(event.data),
        },
      })
    })
  }

  get state(): number {
    return this.player.getPlayerState()
  }

  // Where in the video it is, and how long it is, in seconds (the length is 0 until it is known).
  get time(): number {
    return this.player.getCurrentTime() || 0
  }

  get duration(): number {
    return this.player.getDuration() || 0
  }

  // Starts a video playing from `startSeconds`.
  load(videoId: string, startSeconds: number): void {
    this.player.loadVideoById({ videoId, startSeconds })
  }

  // Gets a video ready, showing but not playing, until `play`.
  cue(videoId: string, startSeconds: number): void {
    this.player.cueVideoById({ videoId, startSeconds })
  }

  play(): void {
    this.player.playVideo()
  }

  stop(): void {
    this.player.stopVideo()
  }

  seek(seconds: number): void {
    this.player.seekTo(seconds, true)
  }

  setVolume(percent: number): void {
    this.player.setVolume(Math.max(0, Math.min(100, Math.round(percent))))
  }

  destroy(): void {
    try {
      this.player.destroy()
    } catch {
      // Already gone.
    }
    this.mountPoint.remove()
  }
}
