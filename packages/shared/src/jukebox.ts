// The jukebox: YouTube songs that the whole lobby hears at once. Anyone can add a song; the leader can skip, remove,
// ban people from adding, and ask to approve songs before they join the queue. This file is what the server tells the
// pages about it (the lobby carries a `PublicJukebox`), the limits both sides agree on, and the pure parts: reading a
// YouTube link, and working out where in a song everyone should be.

// A song that starts does not start at once: it starts this long after the server decided, so that every page has
// heard about it (the lobby is polled every 1.5 s) and loaded it by then, and nobody comes in late or misses its start.
export const JUKEBOX_LEAD_IN_MS = 3_000
// The server does not believe a song has ended sooner than this after it started: a page says when one has, and this
// stops a stray or forged message from skipping the song.
export const JUKEBOX_MIN_PLAY_MS = 5_000
export const JUKEBOX_MAX_QUEUE = 30
export const JUKEBOX_MAX_PENDING = 20
// How many songs one player can have waiting (queued, or asked for) at once. The leader has no limit.
export const JUKEBOX_MAX_PER_PLAYER = 5
export const JUKEBOX_URL_MAX_LENGTH = 300
export const JUKEBOX_TITLE_MAX_LENGTH = 120
export const JUKEBOX_CHANNEL_MAX_LENGTH = 60

// A page that is further than this from where the song should be (it buffered, or its tab slept) jumps to the right
// place. Tighter, once, right after it starts: loading a song takes a moment, and that moment is made up for then.
export const JUKEBOX_RESYNC_SECONDS = 3
export const JUKEBOX_FIRST_RESYNC_SECONDS = 1

export type JukeboxTrack = {
  // Counts up with every song added, so two adds of the same video are two tracks.
  id: number
  videoId: string
  title: string
  channel: string
  byId: string
  // Their name when they added it, for when they have left the lobby.
  byName: string
}

export type JukeboxNowPlaying = JukeboxTrack & {
  // The server's clock (`Date.now()`) at the song's start. In the future while the song is about to start.
  startedAt: number
}

// Something that happened to one player's songs, that the page tells them about (a request turned down, a ban).
export type JukeboxNotice = {
  id: number
  playerId: string
  text: string
}

export type JukeboxBan = { id: string; name: string }

export type PublicJukebox = {
  // Counts up with every change, so a page that hears an old state after a newer one knows to ignore it.
  version: number
  // The server's clock when this was made, for the page to work out how far its own is from it.
  serverTime: number
  // Whether the leader has to accept a song before it joins the queue (their own go straight in).
  requireApproval: boolean
  nowPlaying?: JukeboxNowPlaying
  queue: JukeboxTrack[]
  // Songs asked for, waiting for the leader to accept them.
  pending: JukeboxTrack[]
  banned: JukeboxBan[]
  notices: JukeboxNotice[]
}

// What a song is called in a sentence.
export function trackLabel(track: Pick<JukeboxTrack, 'title'>): string {
  return `“${track.title}”`
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
// Hosts that serve a YouTube video's page or player. Compared whole, so `youtube.com.example.org` is not one.
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
])
const PATHS_WITH_THE_ID_NEXT = new Set(['embed', 'shorts', 'live', 'v'])

// The video a pasted YouTube link points at: a watch, short, embed, live or youtu.be link, with or without `https://`.
// A playlist, a channel, another site, or something that is not a link gives nothing.
export function parseYouTubeVideoId(text: string): string | undefined {
  const trimmed = text.trim()
  if (trimmed === '' || trimmed.length > JUKEBOX_URL_MAX_LENGTH || /\s/.test(trimmed)) return undefined
  let url: URL
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
  const host = url.hostname.toLowerCase()
  const parts = url.pathname.split('/').filter(Boolean)
  let id: string | undefined
  if (host === 'youtu.be') id = parts[0]
  else if (YOUTUBE_HOSTS.has(host)) {
    if (parts[0] === 'watch') id = url.searchParams.get('v') ?? undefined
    else if (PATHS_WITH_THE_ID_NEXT.has(parts[0] ?? '')) id = parts[1]
  }
  return id !== undefined && VIDEO_ID.test(id) ? id : undefined
}

// Where in a song everyone should be, in seconds, `serverNow` ms after the server's clock started: negative before the
// song starts.
export function playbackPosition(startedAt: number, serverNow: number): number {
  return (serverNow - startedAt) / 1000
}

// Where a page that is playing a song at `actual` seconds should jump to, if it is too far from `expected`.
export function resyncTarget(expected: number, actual: number, settled: boolean): number | undefined {
  const tolerance = settled ? JUKEBOX_RESYNC_SECONDS : JUKEBOX_FIRST_RESYNC_SECONDS
  return Math.abs(expected - actual) > tolerance ? Math.max(0, expected) : undefined
}
