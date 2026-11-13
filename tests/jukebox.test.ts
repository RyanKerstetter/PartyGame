import assert from 'node:assert/strict'
import test from 'node:test'
import { HttpError } from '../apps/server/src/http.ts'
import { Jukebox, type JukeboxUser } from '../apps/server/src/jukebox.ts'
import { cleanText, lookupVideo, type Fetcher } from '../apps/server/src/youtube.ts'
import {
  JUKEBOX_LEAD_IN_MS,
  JUKEBOX_MAX_PER_PLAYER,
  JUKEBOX_MAX_QUEUE,
  JUKEBOX_MIN_PLAY_MS,
  parseYouTubeVideoId,
  playbackPosition,
  resyncTarget,
} from '../packages/shared/src/index.ts'

// The jukebox is the server's: who may add what, what plays next, what the leader decides. How the pages play the songs
// is the browser's and is tried there; what they are told, and how they work out where in a song to be, is here.

const ID = 'dQw4w9WgXcQ'

// ---------------------------------------------------------------------------- reading a link

test('every kind of YouTube link gives its video, with or without https://', () => {
  const links = [
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?v=${ID}&t=42s&list=PL123`,
    `https://m.youtube.com/watch?v=${ID}`,
    `https://music.youtube.com/watch?v=${ID}&si=abc`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?t=30`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `https://www.youtube.com/live/${ID}?feature=share`,
    `http://www.youtube.com/v/${ID}`,
    `www.youtube.com/watch?v=${ID}`,
    `youtu.be/${ID}`,
    `  https://YOUTUBE.com/watch?v=${ID}  `,
  ]
  for (const link of links) assert.equal(parseYouTubeVideoId(link), ID, link)
})

test('anything that is not a link to one video gives nothing', () => {
  const notVideos = [
    '',
    '   ',
    'hello there',
    ID,
    'https://www.youtube.com/',
    'https://www.youtube.com/playlist?list=PLabc',
    'https://www.youtube.com/@somechannel',
    'https://www.youtube.com/watch',
    'https://www.youtube.com/watch?v=short',
    `https://www.youtube.com/watch?v=${ID}extra`,
    `https://vimeo.com/watch?v=${ID}`,
    `https://youtube.com.example.org/watch?v=${ID}`,
    `https://notyoutube.com/watch?v=${ID}`,
    `https://example.org/?u=youtu.be/${ID}`,
    `javascript://www.youtube.com/watch?v=${ID}`,
    `ftp://www.youtube.com/watch?v=${ID}`,
    `https://youtu.be/${ID.slice(0, 10)}%20`,
    `https://www.youtube.com/watch?v=${ID}${'a'.repeat(400)}`,
  ]
  for (const text of notVideos) assert.equal(parseYouTubeVideoId(text), undefined, text)
})

// ---------------------------------------------------------------------------- where in a song to be

test('where a song should be is how long ago it started, and before it starts is below zero', () => {
  assert.equal(playbackPosition(10_000, 10_000), 0)
  assert.equal(playbackPosition(10_000, 75_500), 65.5)
  assert.equal(playbackPosition(10_000, 7_000), -3)
})

test('a page jumps only when it is well off, and sooner right after it started', () => {
  assert.equal(resyncTarget(60, 60.4, true), undefined)
  assert.equal(resyncTarget(60, 62.9, true), undefined)
  assert.equal(resyncTarget(60, 63.5, true), 60, 'ahead by more than 3 s')
  assert.equal(resyncTarget(60, 55, true), 60, 'behind by more than 3 s')
  assert.equal(resyncTarget(60, 61.5, false), 60, 'a page that has only just loaded is held to 1 s')
  assert.equal(resyncTarget(60, 60.8, false), undefined)
  assert.equal(resyncTarget(-1, 4, true), 0, 'never to before the start')
})

// ---------------------------------------------------------------------------- the jukebox

const leader: JukeboxUser = { id: 'lea', name: 'Lea', isLeader: true }
const ann: JukeboxUser = { id: 'ann', name: 'Ann', isLeader: false }
const bob: JukeboxUser = { id: 'bob', name: 'Bob', isLeader: false }

let counter = 0
function video(title?: string) {
  counter += 1
  // Eleven characters, as a real video's id is, and different for every song.
  return { videoId: `vid${String(counter).padStart(8, '0')}`, title: title ?? `Song ${counter}`, channel: 'Channel' }
}

function jukebox() {
  const clock = { time: 1_000_000 }
  const box = new Jukebox(() => clock.time)
  return { box, clock, advance: (ms: number) => { clock.time += ms } }
}

function refusal(action: () => unknown): HttpError {
  try {
    action()
  } catch (error) {
    assert.ok(error instanceof HttpError, `expected an HttpError, got ${String(error)}`)
    return error
  }
  throw new assert.AssertionError({ message: 'expected the jukebox to refuse' })
}

test('the first song plays at once, after a lead-in so that every page can load it, and the rest queue behind it', () => {
  const { box, clock } = jukebox()
  const first = box.add(ann, video('First'))
  assert.equal(first.outcome, 'playing')
  const second = box.add(bob, video('Second'))
  assert.equal(second.outcome, 'queued')

  const state = box.snapshot()
  assert.equal(state.nowPlaying?.title, 'First')
  assert.equal(state.nowPlaying?.byName, 'Ann')
  assert.equal(state.nowPlaying?.startedAt, clock.time + JUKEBOX_LEAD_IN_MS)
  assert.equal(state.serverTime, clock.time, 'the page gets the server clock to work out where in the song it is')
  assert.deepEqual(state.queue.map((track) => track.title), ['Second'])
  assert.equal(state.pending.length, 0)
})

test('a song that has ended is followed by the next, and the last one leaves the jukebox empty', () => {
  const { box, advance } = jukebox()
  box.add(ann, video('First'))
  box.add(bob, video('Second'))
  advance(JUKEBOX_LEAD_IN_MS + 200_000)
  const firstId = box.snapshot().nowPlaying?.id ?? 0
  assert.equal(box.ended(firstId), true)
  assert.equal(box.snapshot().nowPlaying?.title, 'Second')
  assert.equal(box.snapshot().queue.length, 0)
  const startedAt = box.snapshot().nowPlaying?.startedAt ?? 0
  assert.equal(startedAt, 1_000_000 + JUKEBOX_LEAD_IN_MS + 200_000 + JUKEBOX_LEAD_IN_MS, 'it too starts after the lead-in')

  advance(JUKEBOX_LEAD_IN_MS + 180_000)
  assert.equal(box.ended(box.snapshot().nowPlaying?.id ?? 0), true)
  assert.equal(box.snapshot().nowPlaying, undefined)
  assert.equal(box.add(bob, video('Third')).outcome, 'playing', 'and the next song to be added plays at once')
})

test('every page says a song has ended, and only the first counts; one about an old song, or too early, counts for nothing', () => {
  const { box, advance } = jukebox()
  const first = box.add(ann, video('First')).track
  box.add(ann, video('Second'))
  box.add(ann, video('Third'))
  assert.equal(box.ended(first.id), false, 'it has not even started')
  advance(JUKEBOX_LEAD_IN_MS + JUKEBOX_MIN_PLAY_MS - 1)
  assert.equal(box.ended(first.id), false, 'a song cannot be over this soon')
  advance(1)
  assert.equal(box.ended(first.id), true)
  const second = box.snapshot().nowPlaying
  assert.equal(second?.title, 'Second')
  assert.equal(box.ended(first.id), false, 'the same song again (another page saying it too)')
  assert.equal(box.snapshot().nowPlaying?.id, second?.id, 'is not the end of the one that is on')
  assert.equal(box.ended(9999), false)
})

test('a song that cannot be played is skipped, and whoever added it is told', () => {
  const { box } = jukebox()
  const first = box.add(ann, video('Blocked one')).track
  box.add(bob, video('Fine'))
  assert.equal(box.unplayable(9999), undefined)
  assert.equal(box.unplayable(first.id)?.title, 'Blocked one')
  assert.equal(box.snapshot().nowPlaying?.title, 'Fine')
  assert.equal(box.unplayable(first.id), undefined, 'the other pages say so too, and that does nothing')
  const notices = box.snapshot().notices
  assert.equal(notices.length, 1)
  assert.equal(notices[0].playerId, 'ann')
  assert.match(notices[0].text, /Blocked one/)
})

test('skipping moves on to the next song, and with nothing on there is nothing to skip', () => {
  const { box } = jukebox()
  const problem = refusal(() => box.skip())
  assert.equal(problem.status, 409)
  box.add(ann, video('First'))
  box.add(ann, video('Second'))
  assert.equal(box.skip().title, 'First')
  assert.equal(box.snapshot().nowPlaying?.title, 'Second')
  box.skip()
  assert.equal(box.snapshot().nowPlaying, undefined)
})

test('the same song cannot be in the queue twice, and a song can come back once it has played', () => {
  const { box, advance } = jukebox()
  const song = video('Once')
  box.add(ann, song)
  assert.equal(refusal(() => box.add(bob, song)).status, 409, 'while it plays')
  box.add(ann, video('Other'))
  assert.equal(refusal(() => box.add(bob, { ...song, title: 'Same video' })).status, 409)
  advance(JUKEBOX_LEAD_IN_MS + JUKEBOX_MIN_PLAY_MS)
  box.ended(box.snapshot().nowPlaying?.id ?? 0)
  assert.equal(box.add(bob, song).outcome, 'queued', 'it is not on any more')
})

test('with approval on, a song waits for the leader; the leader own songs, and everything already queued, do not', () => {
  const { box } = jukebox()
  box.add(leader, video('Playing'))
  box.add(ann, video('Already queued'))
  box.setRequireApproval(true)
  assert.equal(box.snapshot().requireApproval, true)
  const asked = box.add(ann, video('Asked for'))
  assert.equal(asked.outcome, 'pending')
  assert.equal(box.add(leader, video('Leader pick')).outcome, 'queued')
  const state = box.snapshot()
  assert.deepEqual(state.queue.map((track) => track.title), ['Already queued', 'Leader pick'])
  assert.deepEqual(state.pending.map((track) => track.title), ['Asked for'])
})

test('accepting a request puts it at the back of the queue, or plays it if nothing is on; nobody has to be told it was seen', () => {
  const { box } = jukebox()
  box.setRequireApproval(true)
  const first = box.add(ann, video('First request')).track
  const second = box.add(bob, video('Second request')).track
  assert.equal(box.snapshot().nowPlaying, undefined, 'a request is not played before it is accepted')

  box.approve(second.id)
  assert.equal(box.snapshot().nowPlaying?.title, 'Second request', 'nothing was playing')
  box.approve(first.id)
  assert.deepEqual(box.snapshot().queue.map((track) => track.title), ['First request'])
  assert.equal(box.snapshot().pending.length, 0)
  assert.deepEqual(box.snapshot().notices.map((notice) => notice.playerId), ['bob', 'ann'])
  assert.equal(refusal(() => box.approve(first.id)).status, 404, 'a request that is not waiting')
})

test('turning a request down tells whoever asked; taking back your own does not', () => {
  const { box } = jukebox()
  box.setRequireApproval(true)
  const asked = box.add(ann, video('Nope')).track
  const own = box.add(ann, video('Changed my mind')).track
  box.remove(asked.id, leader)
  box.remove(own.id, ann)
  const notices = box.snapshot().notices
  assert.equal(notices.length, 1)
  assert.equal(notices[0].playerId, 'ann')
  assert.match(notices[0].text, /Nope/)
  assert.equal(box.snapshot().pending.length, 0)
})

test('with approval off, the leader can still take a song out of the queue, and whoever added it is told', () => {
  const { box } = jukebox()
  box.add(leader, video('Playing'))
  const unwanted = box.add(ann, video('Unwanted')).track
  box.add(bob, video('Wanted'))
  box.remove(unwanted.id, leader)
  assert.deepEqual(box.snapshot().queue.map((track) => track.title), ['Wanted'])
  assert.match(box.snapshot().notices[0].text, /Unwanted/)
  assert.equal(box.snapshot().notices[0].playerId, 'ann')
  assert.equal(refusal(() => box.remove(unwanted.id, leader)).status, 404)
})

test('players can take back their own songs, and not other players', () => {
  const { box } = jukebox()
  box.add(leader, video('Playing'))
  const mine = box.add(ann, video('Mine')).track
  const his = box.add(bob, video('His')).track
  assert.equal(refusal(() => box.remove(his.id, ann)).status, 403)
  box.remove(mine.id, ann)
  assert.deepEqual(box.snapshot().queue.map((track) => track.title), ['His'])
  assert.equal(box.snapshot().notices.length, 0)
})

test('the song that is playing is skipped, not removed', () => {
  const { box } = jukebox()
  const playing = box.add(ann, video('Playing')).track
  assert.equal(refusal(() => box.remove(playing.id, leader)).status, 404)
  assert.equal(box.snapshot().nowPlaying?.id, playing.id)
})

test('a banned player cannot add songs, and loses the ones they had waiting, but their song that is playing plays on', () => {
  const { box } = jukebox()
  const playing = box.add(ann, video('Ann playing')).track
  box.add(ann, video('Ann queued'))
  box.add(bob, video('Bob queued'))
  box.setRequireApproval(true)
  box.add(ann, video('Ann asked'))
  box.ban('ann', 'Ann')

  const state = box.snapshot()
  assert.equal(state.nowPlaying?.id, playing.id)
  assert.deepEqual(state.queue.map((track) => track.title), ['Bob queued'])
  assert.equal(state.pending.length, 0)
  assert.deepEqual(state.banned, [{ id: 'ann', name: 'Ann' }])
  assert.equal(refusal(() => box.add(ann, video())).status, 403)
  assert.equal(box.add(bob, video('Bob asks')).outcome, 'pending', 'someone else still can')
  assert.equal(state.notices.at(-1)?.playerId, 'ann')
})

test('an unbanned player can add songs again, and unbanning someone who is not banned is refused', () => {
  const { box } = jukebox()
  box.ban('ann', 'Ann')
  assert.equal(refusal(() => box.unban('bob')).status, 404)
  box.unban('ann')
  assert.deepEqual(box.snapshot().banned, [])
  assert.equal(box.add(ann, video()).outcome, 'playing')
})

test('the leader cannot be stopped from adding songs, even by an old ban', () => {
  const { box } = jukebox()
  box.ban('lea', 'Lea')
  assert.equal(box.add(leader, video()).outcome, 'playing')
})

test('what a player can have waiting is limited, the leader excepted, and so is the queue', () => {
  const { box } = jukebox()
  box.add(leader, video('Playing'))
  for (let index = 0; index < JUKEBOX_MAX_PER_PLAYER; index += 1) box.add(ann, video())
  assert.equal(refusal(() => box.add(ann, video())).status, 409)
  assert.equal(box.add(bob, video()).outcome, 'queued', 'one player\'s songs do not use up another\'s')
  const mine = box.snapshot().queue.find((track) => track.byId === 'ann')
  assert.ok(mine)
  box.remove(mine.id, ann)
  assert.equal(box.add(ann, video()).outcome, 'queued', 'taking one back makes room')

  const full = jukebox().box
  full.add(leader, video('Playing'))
  for (let index = 0; index < JUKEBOX_MAX_QUEUE; index += 1) full.add(leader, video())
  assert.equal(refusal(() => full.add(leader, video())).status, 409)
  assert.equal(refusal(() => full.add(leader, video())).message, 'The queue is full.')
})

test('a player who leaves loses what they asked for, but what they queued still plays', () => {
  const { box } = jukebox()
  box.add(leader, video('Playing'))
  box.add(ann, video('Queued'))
  box.setRequireApproval(true)
  box.add(ann, video('Asked'))
  box.add(bob, video('Bob asked'))
  box.playerLeft('ann')
  const state = box.snapshot()
  assert.deepEqual(state.queue.map((track) => track.title), ['Queued'])
  assert.deepEqual(state.pending.map((track) => track.title), ['Bob asked'])
  assert.equal(state.queue[0].byName, 'Ann', 'it still says who added it')
})

test('every change counts the version up, and looking does not', () => {
  const { box } = jukebox()
  const versions = [box.snapshot().version]
  box.add(ann, video())
  versions.push(box.snapshot().version)
  box.add(bob, video())
  versions.push(box.snapshot().version)
  box.setRequireApproval(true)
  versions.push(box.snapshot().version)
  box.setRequireApproval(true)
  assert.equal(box.snapshot().version, versions.at(-1), 'setting it to what it was changes nothing')
  box.skip()
  versions.push(box.snapshot().version)
  assert.equal(box.snapshot().version, versions.at(-1), 'asking for the state does not count as a change')
  assert.deepEqual(versions, [...versions].sort((a, b) => a - b))
  assert.equal(new Set(versions).size, versions.length)
})

test('what a page is given cannot change the jukebox', () => {
  const { box } = jukebox()
  box.add(ann, video('Playing'))
  box.add(ann, video('Queued'))
  const state = box.snapshot()
  state.queue.length = 0
  state.queue.push({ id: 99, videoId: 'x', title: 'x', channel: '', byId: 'x', byName: 'x' })
  if (state.nowPlaying) state.nowPlaying.title = 'Changed'
  assert.deepEqual(box.snapshot().queue.map((track) => track.title), ['Queued'])
  assert.equal(box.snapshot().nowPlaying?.title, 'Playing')
})

// ---------------------------------------------------------------------------- asking YouTube

function answer(status: number, body?: unknown): Fetcher {
  return async () => ({ status, json: async () => body })
}

test('a video is looked up by its address, and its title and channel are what YouTube says', async () => {
  const asked: string[] = []
  const fetcher: Fetcher = async (url) => {
    asked.push(url)
    return { status: 200, json: async () => ({ title: 'A Song', author_name: 'An Artist', other: 1 }) }
  }
  assert.deepEqual(await lookupVideo(ID, { fetcher }), { videoId: ID, title: 'A Song', channel: 'An Artist' })
  const url = new URL(asked[0])
  assert.equal(url.origin + url.pathname, 'https://www.youtube.com/oembed')
  assert.equal(url.searchParams.get('url'), `https://www.youtube.com/watch?v=${ID}`)
})

test('a video that is missing, private or not allowed on other sites is turned down', async () => {
  for (const status of [400, 401, 403, 404]) {
    await assert.rejects(lookupVideo(ID, { fetcher: answer(status) }), (error: unknown) => error instanceof HttpError && error.status === 422, String(status))
  }
})

test('when YouTube cannot be asked, the song still goes in, under a plain title', async () => {
  const plain = { videoId: ID, title: `YouTube video ${ID}`, channel: '' }
  assert.deepEqual(await lookupVideo(ID, { fetcher: async () => { throw new Error('offline') } }), plain)
  assert.deepEqual(await lookupVideo(ID, { fetcher: answer(500) }), plain)
  assert.deepEqual(await lookupVideo(ID, { fetcher: answer(429) }), plain)
  assert.deepEqual(await lookupVideo(ID, { fetcher: async () => ({ status: 200, json: async () => { throw new Error('not json') } }) }), plain)
  assert.deepEqual(await lookupVideo(ID, { fetcher: answer(200, 'a string') }), plain)
  assert.deepEqual(await lookupVideo(ID, { fetcher: answer(200, { title: 42 }) }), plain)
})

test('a lookup that takes too long gives up', async () => {
  const slow: Fetcher = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')))
  })
  const started = performance.now()
  const video = await lookupVideo(ID, { fetcher: slow, timeoutMs: 30 })
  assert.equal(video.title, `YouTube video ${ID}`)
  assert.ok(performance.now() - started < 1000)
})

test('a title is made safe to show: no line breaks or control characters, one space between words, and not too long', () => {
  assert.equal(cleanText('  Two\n\nlines\tand\u0007bell  ', 100), 'Two lines and bell')
  assert.equal(cleanText('a b c', 100), 'a b c')
  assert.equal(cleanText('x'.repeat(500), 120).length, 120)
  assert.equal(cleanText(undefined, 10), '')
  assert.equal(cleanText({ title: 'x' }, 10), '')
})
