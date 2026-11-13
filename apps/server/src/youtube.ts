import { JUKEBOX_CHANNEL_MAX_LENGTH, JUKEBOX_TITLE_MAX_LENGTH } from '../../../packages/shared/src/index.js'
import { HttpError } from './http.js'
import type { JukeboxVideo } from './jukebox.js'

// What YouTube says about a video, from its public oEmbed address (no key needed). It also tells whether the video can
// be played at all: a video that does not exist, is private, or whose owner does not allow it on other sites is
// turned down here, rather than after everyone has been given a silent player.

export type Fetcher = (url: string, init: { signal: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>

const OEMBED_URL = 'https://www.youtube.com/oembed'
const LOOKUP_TIMEOUT_MS = 5_000
// What YouTube answers for a video that is missing, private, or not for embedding.
const NOT_PLAYABLE = new Set([400, 401, 403, 404])

// Text from YouTube, made safe to show and to log: no control characters or line breaks, one space between words, and
// not too long.
export function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength)
}

// The title and channel of a video. When YouTube cannot be asked (no connection, too slow, an error that is not about
// the video), the song is let in under a plain title instead: its page will find out if it cannot be played.
export async function lookupVideo(
  videoId: string,
  { fetcher = fetch as unknown as Fetcher, timeoutMs = LOOKUP_TIMEOUT_MS }: { fetcher?: Fetcher; timeoutMs?: number } = {},
): Promise<JukeboxVideo> {
  const fallback: JukeboxVideo = { videoId, title: `YouTube video ${videoId}`, channel: '' }
  const address = `${OEMBED_URL}?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`
  let response: Awaited<ReturnType<Fetcher>>
  try {
    response = await fetcher(address, { signal: AbortSignal.timeout(timeoutMs) })
  } catch {
    return fallback
  }
  if (NOT_PLAYABLE.has(response.status)) {
    throw new HttpError(422, 'YouTube has no such video, or its owner does not allow it to be played here. Try another.')
  }
  if (response.status !== 200) return fallback
  let body: unknown
  try {
    body = await response.json()
  } catch {
    return fallback
  }
  const details = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}
  return {
    videoId,
    title: cleanText(details.title, JUKEBOX_TITLE_MAX_LENGTH) || fallback.title,
    channel: cleanText(details.author_name, JUKEBOX_CHANNEL_MAX_LENGTH),
  }
}
