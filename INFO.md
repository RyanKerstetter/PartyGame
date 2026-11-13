# Party

A browser party game of minigames, built with TypeScript, Geckos, Vite and a lightweight HTTP server. It has the same
shape as the MOBA in `examples/Game`: an HTTP lobby API that pages poll, and a Geckos (WebRTC) connection for the game.

## Run the project

```sh
npm install
npm run dev      # client on http://localhost:5180, lobby API on 9210, Geckos on 9211
npm test         # unit tests (node:test via tsx)
npm run build    # typecheck both sides and bundle the client
```

Vite forwards `/api` and `/.wrtc` to the server, so the browser only talks to port 5180 (plus WebRTC's UDP port, 10010
by default). The ports are not the MOBA's, so both can run at once. They are set with the same environment variables:
`CLIENT_PORT`, `LOBBY_API_PORT`, `GECKOS_PORT`, `WEBRTC_PORT_MIN`/`WEBRTC_PORT_MAX`, `WEBRTC_ICE_SERVERS`, and
`LOBBY_MAX_PLAYERS` (1 to 8).

**Testing alone:** each browser tab is its own player (the session ID is kept in `sessionStorage`), so open the lobby
link in a second tab to get a second player. Every minigame here also plays with one player. Add `?lag=120&jitter=30&loss=0.05`
to the address to try a minigame over a poor connection, or change `window.lag` in the console while it runs.

## How a party goes

1. **Lobby** (`idle`). Players join with a six-character code or the `?lobby=` link, pick a name and a colour, and chat.
   The leader can promote or kick players. Polled over HTTP, as in the MOBA.
2. **Start party.** The leader starts it, and every page opens the party screen and its **one Geckos connection for the
   whole party**. From here on the server pushes the party's state (`session:state`) over that connection, so pages
   change screens at once and do not wait for a poll.
3. **Picking.** The leader picks a minigame from the grid.
4. **Loading.** Every player's page loads that minigame's code and mounts it, then says it is ready. The minigame starts
   when everyone is, or after 15 s (`LOAD_TIMEOUT_MS`) for whoever is ready; anyone left sits it out.
5. **Playing**, until the minigame calls `ctx.finish(standings)`.
6. **Results** beside the minigame's own reveal. The leader chooses **Play again** (the same minigame as a new run),
   **Choose another** (back to 3), or **Back to lobby** (back to 1). The leader can also stop a minigame part way.

Each play of a minigame is a **run** with its own id. Every minigame message carries its run id, so a late message from
the last run is never read by the next. Someone who joins the lobby mid-party plays from the next minigame on, and a
player who leaves or loses their connection is taken out of the run that is on.

## Project structure

```
packages/shared/src/
  minigame.ts            what a minigame is: Delivery, message(), Protocol, defineMinigame, standings
  protocol.ts            the party's wire format (session events, envelopes) and timeouts
  link.ts                MinigameLink: sends a message by its delivery, receives each message once
  lobby.ts               what the lobby API returns (PublicLobby), player colours
  jukebox.ts             the jukebox: its public state, limits, reading a YouTube link, where in a song to be
  bracket.ts             a knockout tournament (pairings, byes, standings) for any one-against-one minigame
  reliable-messages.ts   ReliableMessenger (from the MOBA), used for 'acked' delivery
  random.ts              seededRandom: the same random numbers from the same seed on the server and every page
  lag-simulator.ts       ?lag= support (from the MOBA)
  minigames/
    catalog.ts           MINIGAMES: the list the picker shows
    exact-time.ts        Split Second: protocol and scoring
    circle-draw.ts       Perfect Circle: protocol and scoring (circle fit, roundness/size/coverage)
    coin-rush.ts         Coin Rush (real-time example): protocol and movement
    crumble.ts           Crumble (real-time): protocol, the tile floor, spawning and ranking
    slingshot.ts         Slingshot (real-time tournament): protocol, the table's physics, the bands
    robot-rumble.ts      Robot Rumble (real-time tournament): protocol, back and forward, attacks and blocks
    stack.ts             Tower Stack: protocol, the sliding block, cutting off the overhang
    ring-out.ts          Ring Out (turn-based): protocol, the platform, the turn's physics (the same on both sides)
    dodge-run.ts         Dodge Run: protocol, the course from a seed, a runner's steps (the same on both sides)
    duck-shoot.ts        Duck Shoot (real-time): protocol, every duck's flight from a seed, hitting one
    tanks.ts             Tank Battle (real-time): protocol, the arena's walls, driving and shells
    chaos-circuit.ts     Chaos Circuit (real-time): protocol, the track, the cars' handling, crashes and laps
    color-clash.ts       Color Clash: protocol, the words from a seed, scoring
    quick-draw.ts        Quick Draw (tournament of duels): protocol, the waits, false starts, who wins a round
    estimation.ts        Estimation: protocol, the rounds, where the dots, angle and line go, how far off
    color-mixer.ts       Color Mixer: protocol, the targets, how alike two colours look (CIE Lab)
    hammer-throw.ts      Hammer Throw: protocol, the spin, where a throw goes and whether it is fair
    echo-sequence.ts     Echo Sequence: protocol, the sequence from a seed, its pace
    coin-recall.ts       Coin Recall: protocol, where the coins are (from a seed), ranking
    tug-of-war.ts        Tug of War (real-time tournament): protocol, the rope, counting clicks, who has won

apps/server/src/
  index.ts               HTTP lobby API and Geckos connections
  session.ts             PartySession: a lobby's party, its phases, connections and current run
  jukebox.ts             Jukebox: a lobby's song queue, requests, bans and what is playing (no network in it)
  youtube.ts             lookupVideo: a video's title and channel from YouTube's oEmbed address
  minigame-run.ts        MinigameRun: one play of a minigame (ready, timers, validation, tick/snapshot loops)
  minigame.ts            the server half's contract (MinigameServerContext, defineServerMinigame)
  minigames/             each minigame's server half, and index.ts listing them

apps/client/src/
  main.ts                the lobby page
  party/party-screen.ts  the party screen: picker, loading, stage, results
  party/connection.ts    the party's Geckos connection, clock sync and MinigameLink
  party/minigame-host.ts mounts one minigame and checks what reaches it
  clock.ts               ClockSync: the page's estimate of the server's clock
  ui/bracket.ts          renderBracket: a tournament bracket as columns, for any minigame that runs one
  sound.ts               sound effects (Web Audio, no files) and muting
  jukebox/               the jukebox panel (jukebox.ts), keeping the player on the lobby's song (playback.ts), and
                         YouTube's IFrame player (youtube.ts)
  minigames/             each minigame's page half, and index.ts listing them; kit.ts (board, animation, countdown
                         beeps, movement keys, other held keys, player strip, colour mixing); paint-palette.ts (Color
                         Mixer's painter's palette, drawn by palette-board.ts and paint-smear.ts);
                         for real-time games, prediction.ts (InputTimeline, Correction) and snapshots.ts
                         (SnapshotBuffer)
```

## Adding a minigame

A minigame is three files with the same name, one in each place above, plus a line in each list. The server decides
everything that matters (who wins); the page draws and sends input.

**1. Shared definition** (`packages/shared/src/minigames/my-game.ts`). Every message each way, its zod schema, and how
it travels:

```ts
export const myGame = defineMinigame({
  id: 'my-game',
  name: 'My Game',
  summary: 'One line for the picker.',
  controls: 'Shown while it loads.',
  minPlayers: 1,
  maxPlayers: LOBBY_MAX_PLAYERS,
  tickHz: 0,                       // > 0 for a server that moves on its own (see real-time, below)
  protocol: {
    toServer: {
      answer: message(z.object({ choice: z.number().int() }), delivery.acked),
    },
    toClient: {
      question: message(z.object({ text: z.string() }), delivery.reliable),
    },
    // snapshot: { hz: 20, schema: z.object({ ... }) }   // real-time state, server to every page
  },
})
```

Put pure logic (scoring, movement) here too, so both halves and the tests can use it. Add it to `MINIGAMES` in
`catalog.ts`.

**2. Server half** (`apps/server/src/minigames/my-game.ts`), added to `serverMinigames` in `index.ts`:

```ts
export default defineServerMinigame(myGame, (ctx) => {
  const answers = new Map<string, number>()
  const end = () => ctx.finish(rankStandings(/* one entry per player */, 'higher'))
  return {
    start() {
      ctx.broadcast('question', { text: '2 + 2?' })
      ctx.after(10_000, end)                  // timers stop by themselves when the run ends
    },
    message(playerId, message) {              // already checked against the schema; `message.type` narrows `data`
      if (message.type === 'answer') answers.set(playerId, message.data.choice)
    },
    playerLeft(playerId) {},                  // optional
  }
})
```

The context also has `players`, `activePlayerIds()`, `now()` (ms since start), `send(playerId, ...)` and `random()`. A
minigame that throws is stopped and logged, and the party goes back to the picker; the server keeps running.

**3. Page half** (`apps/client/src/minigames/my-game.ts`), added to `loaders` in `index.ts`:

```ts
export default defineClientMinigame(myGame, (ctx) => {
  ctx.root.append(/* your DOM, or createBoard(...) for a canvas */)
  return {
    message(message) { /* from the server, already checked */ },
    snapshot(state, serverTime) { /* real-time state */ },
    start() {},       // everyone is ready (messages can arrive just before this)
    finished() {},    // the results are up beside it
    destroy() {},     // take down listeners, timers and animation frames
  }
})
```

`ctx` has `me`, `players`, `send(type, data)`, `serverNow()`, `rttMs()`, `colorOf(id)` and `nameOf(id)`. `mount` can be
async: the server is told the page is ready only once it resolves, so load any assets there. Each minigame's page code
is a chunk of its own, loaded when it is picked.

`tests/catalog.test.ts` fails if the three lists stop agreeing.

## Sound

Every sound effect is made as it plays with the Web Audio API, from notes and noise, so there are no audio files.
They are all in `sfx` in `apps/client/src/sound.ts`, each a few lines of frequencies, lengths and volumes: change
those to change how one sounds, or add one the same way. A minigame plays one with `sfx.coin()` and so on, and
`countdownBeeps()` from `kit.ts` beeps for each number of a countdown. The party screen plays a chime when a minigame
is picked and a sound when its results come in (a fanfare for whoever won), so a new minigame has those already.
Sounds that last as long as something goes on are made with `sound.continuous` (noise, like Perfect Circle's pen) or
`sound.hum` (a tone whose pitch follows `set`, like Chaos Circuit's engine: kept low, muffled and quiet, with a second
tone a few Hz off so it throbs rather than buzzes), and stopped when the minigame ends. A
steady hiss soon grates, though: Hammer Throw's spin is a whoosh each time the hammer comes round instead.

**Sound on/Sound off** in the party bar mutes the sound effects, and the browser remembers it. Browsers keep a page
silent until it has been clicked or a key pressed on it; anyone who clicked to join has, and otherwise sound starts from
their first click or key. The jukebox's music is separate: it has its own volume (below).

## Jukebox

Anyone in a lobby can paste a YouTube link and it plays for the whole lobby at once, in the lobby and through a party.
**♪ Jukebox** in the lobby's bar and in the party bar opens one panel (`#jukebox`, over either screen): what is
playing (with its video and how far through it is), the queue, a box to add a song, the listener's own volume, and the
leader's controls.

- **Adding.** Watch, `youtu.be`, shorts, embed, live and music.youtube.com links all work (`parseYouTubeVideoId` in
  `packages/shared/src/jukebox.ts`). The server asks YouTube's oEmbed address for the title and channel
  (`lookupVideo`, `apps/server/src/youtube.ts`), which also turns down a video that does not exist, is private, or is
  not allowed on other sites. If YouTube cannot be asked, the song goes in under a plain title. The first song plays at
  once; the rest queue. The same video cannot be queued twice at once, a player can have 5 songs waiting (the leader
  any number), and the queue holds 30.
- **Volume.** A slider and a Mute button in the panel, for that listener only, kept in their browser
  (`party-jukebox-volume`, `party-jukebox-muted`). It does not touch the sound effects.
- **Leader.** Skip the song that is on; remove any song from the queue (whoever added it is told); **Songs need my OK
  before they are queued**, which sends other players' songs to a list the leader accepts or turns down (the leader's
  own songs never wait, and the button in their bar counts the requests); and **Ban** / **Unban** for each player,
  which stops them adding songs and takes their queued songs and requests away (the one that is playing plays on). A ban
  belongs to the player's session, so leaving and coming back does not lift it. The leader cannot be banned. Players can
  take back their own songs and requests.
- **Who is told.** A request turned down, a song removed, a ban and an unban are said to the player they are about
  (`notices` in the state), and a song YouTube will not play is skipped and its adder told.

**How it stays together.** The jukebox is `Jukebox` in `apps/server/src/jukebox.ts`, one for each lobby, with no
network in it (the clock is passed in, so `tests/jukebox.test.ts` can say exactly what happens when). Its state is part
of `PublicLobby.jukebox`, so it travels with the lobby's polling (every 1.5 s) in the lobby and in a party, and a page
ignores a state older than one it has seen (`version`). The server decides which song is on and when it started, in its
own clock (`startedAt`); each page works out how far its clock is from that (the highest of its last ten readings,
since a slow answer reads low) and so where in the song to be (`playbackPosition`). A song starts 3 s after it is
decided (`JUKEBOX_LEAD_IN_MS`): every page has heard of it and cued it by then, and starts it at the same moment, rather
than coming in late and missing its first seconds. A page that joins late, or whose tab slept, jumps to where the song
is (`resyncTarget`: more than 3 s off, or more than 1 s the first time).

The server does not know how long a song is. Each page's player (YouTube's IFrame API, `apps/client/src/jukebox/
youtube.ts`, with `playback.ts` deciding what to do) says when its song has ended (`jukebox/ended`), and the first to
say so moves the queue on: said again, or of a song that is no longer on, or less than 5 s after the song started, it
counts for nothing. A song a page cannot play (`jukebox/unplayable`) is skipped the same way. If no page reports (all
tabs closed), the leader's **Skip** moves on.

**Browsers and the keyboard.**

- A browser keeps a page silent until it has been clicked. Someone who opens a lobby link has not, so their button says
  **♪ Click to hear** and the song starts from where it is on their first click. A song something outside the page has
  paused shows **Rejoin the music**.
- The player lives in the panel, which is outside both screens, because an `<iframe>` that is moved starts again.
  Closed, the panel is moved out of sight (not hidden, which could stop the music).
- The panel stops key presses at its edge, since a minigame listens for keys on the whole page (typing a link would
  steer it), and a button clicked with the mouse is let go, or a space would press it again in the middle of a game.

The routes are all `POST /api/lobbies/:code/jukebox/<name>`: `add`, `remove`, `ended`, `unplayable` (anyone in the
lobby), `skip`, `approve`, `settings`, `ban`, `unban` (the leader). `tests/jukebox.test.ts` covers the link reading,
the position and resync sums, the rules above and the lookup; how the pages play the songs is tried in a browser.

## Choosing how each message is sent

Every message picks its delivery in the protocol. Pick by what losing or delaying that message would cost.

| Delivery | What happens | Use it for |
| --- | --- | --- |
| `delivery.unreliable` | Sent once. Can be lost or overtaken. | Frequent updates where the next one replaces a lost one. |
| `delivery.latest(hz)` | A stream: only the newest value is kept, sent unreliably at most `hz` times a second however often it is set. | Input directions, cursors, aim: set it every frame. |
| `delivery.reliable` | Geckos' reliable option: sent 10 times over ~1.5 s, duplicates dropped on arrival. | Small events everyone must see: a round starting, someone finishing. |
| `delivery.acked` | Sent, then resent with backoff until the other side acknowledges it; handled exactly once. | Things that must arrive and are sent once: a press, a drawing, a large reveal (better than `reliable` for big messages, which would otherwise go 10 times). |
| `protocol.snapshot` | The server's `snapshot()` goes to every player `hz` times a second, unreliably, with the server's time of the state in it. | The state of a real-time game. |

None of these are ordered across messages: `acked` messages are each handled once, but two can arrive in either order.
Put a counter in the data if order matters.

### Turn-based and real-time

**Event-driven minigames** (Split Second, Quick Draw, Perfect Circle, Estimation, Color Mixer, Tower Stack,
Ring Out, Color Clash, Echo Sequence, Hammer Throw, Coin Recall) use `tickHz: 0` and no snapshot. They send events, set deadlines with `ctx.after`, and time things on the page where fairness matters. Split
Second times each player's press on their own page, from the frame GO was shown on to the press event's timestamp, so
latency does not count; the server only rejects a time longer than it could be (`latestPossibleMs`). Tower Stack,
Color Clash, Quick Draw and Hammer Throw time each drop, answer, press and hold the same way. Nothing tells a page when anyone else pressed in Split Second:
hearing that would be a clue.

**Real-time minigames** (Coin Rush, Crumble, Slingshot, Robot Rumble, Tug of War, Duck Shoot, Tank Battle, Chaos
Circuit) are
server-authoritative, with no lockstep. Pages stream input with
`delivery.latest(hz)`; the server applies the newest on each `tick(dtMs)` at `tickHz`, and sends `snapshot()` at the
protocol's `hz`. Snapshots are taken just after a tick (so `hz` can be at most `tickHz`) and carry that tick's time, so
the state in each is the state at its time. Pages keep them in a `SnapshotBuffer` (`snapshots.ts`) and draw other
players `INTERPOLATION_MS` (100 ms) behind `ctx.serverNow()`, between the two snapshots either side of that moment
(`buffer.around(time)`). Snapshots go to every player every time, so keep them small.

**Your own player is predicted**, or it would move a round trip, a tick and the 100 ms later than the key (about
200 ms, even on one machine). `apps/client/src/minigames/prediction.ts` has the pieces:

1. The page keeps an `InputTimeline` and calls `set(input, ctx.serverNow())` every frame. A change of input gets the
   next number (`seq`), which goes to the server with the input.
2. The server takes an input only if its `seq` is newer than the last, and keeps how many ms of play it has applied
   it for. Both go in the snapshot (`seq`, `ms` per player).
3. The page draws its own player at `timeline.predict(serverPosition, { seq, ms }, now, step)`: the server's position
   from the newest snapshot, moved on by what the server has not applied yet. `step` is the same movement function the
   server uses, from the shared file.
4. The server applies an input on the first tick after it arrives, for that whole tick, so it can be out by up to a
   tick's movement at a turn (a few units). Each newer snapshot can move the prediction that little: a `Correction`
   eases the difference in over ~80 ms rather than jumping.

Coin Rush and Crumble both do all four in a few dozen lines; start a new real-time game from whichever is closer. Tank
Battle and Chaos Circuit predict a tank and a car the same way (the state is a pose and a velocity rather than a point,
and `step` is the shared driving function, which knows the walls but not the other players: crashes come from the
server and are eased in). A button press that must not be lost in an input stream goes in it as a count (Tank
Battle's `shots`), so a later message carries an earlier press. A press is either acted on when it arrives or
dropped: Tank Battle does not keep a shot pressed during the reload for later, and the page does not count one.

**Physics objects** (Slingshot's pucks) are better drawn where they are now than 100 ms behind, since players aim at
them. Snapshots carry each one's velocity, and the page moves each on from the newest snapshot to `ctx.serverNow()`
with the same physics the server uses (on its own, ignoring the others), easing in whatever a newer snapshot changes
(a collision) with a `Correction` per puck. A shot flies on the page from the moment it is let go; the message says
when that was, and the server moves the puck on by however long the message took (up to 200 ms), so the page and the
server agree on where it is. Its stray is worked out from a seed the server picks for the match and the shot's grab
number (`shotStray`), so the page flies it the same way the server will without being told.

Anything the server decides (coins, scores, being pushed by someone) still comes from the snapshots. Coin Rush hides a
coin the moment you run over it, and shows it again if the server does not agree within 600 ms. Crumble shows a tile
crumbling the moment you step on it, the same way. Since your own player is drawn where the server will have it once
your moves reach it (about half a round trip and a tick ahead of the server's clock), Crumble draws the floor as it
will be then too, so a hole you see under you is one the server will find there.

**Worked out the same on both sides.** Some minigames send only a seed or a few numbers and let each page work out
the rest with the same shared code as the server, from `seededRandom` (`packages/shared/src/random.ts`):

- Duck Shoot's ducks all fly from a seed (`makeDucks`, `duckAt`), so a page draws them exactly where the server has
  them now. A shot says when it was fired, and the server looks where the ducks were then, up to 250 ms back.
- Ring Out sends each turn's start (positions and launch speeds) and the page runs the turn itself (`simulateTurn`).
  That code uses only + - * / and square roots, which every JavaScript engine works out bit for bit alike, so the turn
  a page shows is the turn the server ran. (Sines, cosines and `Math.hypot` are allowed to differ between engines in
  the last digit, so code that must agree exactly avoids them.)
- Dodge Run's page runs its own runner in fixed 5 ms steps and sends each jump and duck with its step. The server runs
  the same steps with the same inputs (`RunnerSim`), as far as the page says it has got (and no further than there has
  been time for), so it decides when a player crashed from what they did, not from what their page claims. It also
  passes every input on to everyone else (`moved`), and each page runs every other player the same way, 200 ms behind
  its own clock (by when their inputs have arrived), so they run smoothly rather than jumping on with each snapshot.
  An input that arrives later than that has that player's run made again from the start.

The server's repeating timers correct for drift, so a 60 Hz tick really is 60 a second on average, even on Windows,
where timers fire on a ~15.6 ms grid. Ticks there are uneven, so `tick` is given the real `dtMs`.

## The minigames

- **Split Second** (`exact-time`). You are shown a target (2 to 9 s, to the hundredth). Nobody is shown when anyone
  else presses, until the reveal. After a 3 s countdown the
  hidden clock starts and you press once. The closest wins, early or late. You have 5 s past the target before you are
  out.
- **Perfect Circle** (`circle-draw`). A circle (radius 70 to 230 on a 600-unit board) is shown for 2.5 s, then hidden.
  You draw it from memory in one stroke, within 10 s. The score out of 100 is
  `coverage² × (0.6 × roundness + 0.4 × size)`, from the least-squares circle through your stroke: roundness is its
  mean wobble (×5), size is how far its radius is from the target's (×2), and coverage is how much of the way round it
  goes, in 10° slices. Where on the board you draw does not matter. The weights are constants in `circle-draw.ts`.
- **Coin Rush** (`coin-rush`). The real-time example: 30 s of running round an arena with WASD or the arrow keys,
  picking up coins. Most coins wins. It ticks at 60 Hz, streams input up to 60 times a second, sends 20 snapshots a
  second, and predicts your own player (see above). Remove it (its three files and three list entries) once you have
  real-time games of your own.
- **Crumble** (`crumble`). Everyone starts on a random tile of a 20 × 12 floor. A tile falls 1 s after anyone first
  steps on it, so you have to keep moving, but you can go as slowly as that allows to save tiles. Step onto a hole, or
  stay on a tile until it goes, and you fall. The last one standing wins; everyone else is ranked by how long they
  lasted. Alone, you play until you fall. It ends after 2 minutes at most, shared by whoever is still standing. The
  floor goes in each snapshot as a string of which tiles have fallen, plus when each crumbling one was stepped on
  (about 500 bytes). The sizes, speed and fall time are constants in `crumble.ts`.
- **Slingshot** (`slingshot`). A knockout tournament for 2 to 8. Each match is one against one on a long table, split
  across the middle by a wall with a gap a puck only just fits through (about 14 units either side of dead centre).
  Drag one of the pucks on your side back into the elastic band at your end: past the band it stretches round the
  puck, and letting go there shoots it, harder the further back. Every shot strays a little, up to 5° off line and
  15% faster or slower (most by much less), so even a dead-centre shot rattles back now and then. Let go in front
  of the band and the puck is just put down. Pucks coming back bounce off your band. Whoever has had no pucks on their side for half a second wins (4 pucks each). Your side is always at the
  bottom. Each half of the table is in its player's colour, and so are the pucks that started on it, wherever they
  go: a puck's colour says whose it was at the start, not whose side it is on now. A round's matches are played at
  once, and anyone with a bye or out of the tournament picks one to watch. The bracket is shown for 6 s before each
  round, and at the end. With an odd number left, one player has a bye (someone who has not had one yet). A match
  lasts 90 s at most: then fewer pucks on your side wins, and if it is level, the next puck through wins (or a coin,
  after 30 s more). The sizes, power and friction are constants in `slingshot.ts`. The tournament logic is in
  `packages/shared/src/bracket.ts` and the bracket's drawing in `apps/client/src/ui/bracket.ts`, ready for another
  one-against-one minigame.
- **Robot Rumble** (`robot-rumble`). A knockout tournament for 2 to 8, run like Slingshot's (the same bracket, byes,
  watching and overtime). Two robots box toe to toe in a ring, each player's on the left of their own screen. J or
  Space jabs (lands after 120 ms) and hits a robot that is not blocking (hold S or ↓); a jab into a block stuns the
  jabber for 1 s, long enough for the blocker to jab back. K throws an uppercut, which goes through a block but winds
  up for 200 ms first, and a jab that lands in that time stops it. So a block beats a jab, a jab beats an uppercut,
  and an uppercut beats a block. Dropping a guard takes 150 ms: a robot cannot attack until then after it stops
  blocking, and an attack pressed while blocking starts that much later. So nobody blocking can see an uppercut
  coming, let go and jab it first (that would take at least 150 + 120 ms): they have to guess it, and the risk of an
  uppercut is a jab thrown early. A jab stuns for 250 ms and an uppercut for 450 ms, and a robot that is hit loses
  whatever it was doing. Two attacks that land at once both hit. The first to land 5
  hits wins the match; after 60 s, more hits wins, and if it is level the next hit wins (or a coin, after 20 s more).
  The timings are constants in `robot-rumble.ts`.
- **Tower Stack** (`stack`). Everyone builds a tower of their own, with everyone else's drawn small beside it. A block
  slides from side to side over the top; click or press Space to drop it, and whatever hangs over the block below is
  cut off, so the tower narrows. Within 4 units of dead on it lands dead on, with a chime that rises with each in a
  row. Each block slides a little faster, and its slide reaches far enough that even the first can miss altogether,
  which ends that player's tower. The highest tower when everyone has missed, or after 40 s, wins.
- **Ring Out** (`ring-out`). For 2 to 8 on a round platform. Each turn everyone drags out an arrow from their disc (its
  length is how hard) within 7 s, in secret; when everyone has, or the time is up, everyone's arrow is shown for a
  second, and then they all launch at once. They slide, knock into each other and stop; anyone whose middle goes over
  the edge is out. Then the platform shrinks by 30 (to 90 at the least: the edge it will shrink to is shown dashed
  while aiming), and anyone beyond the new edge falls too, the moment the shrinking edge reaches them (so the nearer
  the middle, the later). The last one standing wins. Everyone else ranks by when they fell, to the step: so if the
  last ones all go out in the same turn, the last of them to fall wins.
- **Dodge Run** (`dodge-run`). A penguin on ice: a penguin belly-slides across an ice floe under the northern lights
  (drawn in `dodge-run-art.ts`; each player's penguin has a scarf in their colour). Everyone slides the same endless
  course at once, fast and getting faster (450 to 1100 units a second, 14 faster each second). Jump the barriers, which
  are seals (a pup, or a big one up out of a hole) and cracks in the ice (Space, W, ↑ or a click; some come in close
  pairs, cleared in one jump), belly-slide under the swooping seagulls at head height (hold S or ↓), and do not jump
  into the high gliding ones. Seagulls come from 3 s in and high ones from 8 s. Pressing down in the air drops you
  faster. The look is only the pictures: the rules, sizes and timings are the same as before. Everyone else is drawn faintly where they
  are on the course a moment ago, a little behind you. Furthest wins; it ends when everyone has crashed, or after 150 s. Obstacles are
  never closer together than a jump and a little more, and a bot that only reacts to what is ahead gets through 150 s
  of every course tried, so it is always possible, just very fast. The speeds and gaps are constants in
  `dodge-run.ts`.
- **Duck Shoot** (`duck-shoot`). Ducks fly up out of the reeds for 45 s, zigzag about and fly off after 3.5 to 6.5 s.
  Click to shoot (once every 350 ms); the first shot to reach a duck gets it, and most ducks wins. Everyone sees
  everyone's crosshair. There are 8 ducks and 9 more per player. How hard it is lives at the top of `duck-shoot.ts`:
  `DUCK_RADIUS` (12: how close a shot must be, and the size drawn), the numbers of ducks, their speeds, how long they
  stay, and the wait between shots.
- **Tank Battle** (`tanks`). For 2 to 8, starting round the edge of an arena with walls in it, facing the middle, on
  eight fixed start places well clear of the walls, spread as evenly as the number of players allows (two start
  opposite each other). A/D turn on the spot, W/S drive forwards and backwards, Space fires (every 500 ms, at most 3
  shells out; a bar under your tank shows the reload, and a press before it is full does nothing). Shells bounce
  once off a wall, and a shell that has bounced can hit its own tank. Three hits destroy a tank. The last tank standing
  wins; after 3 minutes, those left rank by hits left.
- **Chaos Circuit** (`chaos-circuit`). A 3-lap race on a winding track with barriers. W/↑ accelerates, S/↓ brakes and
  reverses, A/D or ←/→ steers. The cars slide in the corners, bounce off the barriers and crash into each other: a
  knock from the side sends a car spinning. How far round each car is counts along the track's middle line, so going
  backwards takes it off again. Once someone finishes, the rest have 15 s; then the others are placed by how far round
  they got. The handling numbers and the track's corners are constants in `chaos-circuit.ts` (no two stretches of it
  may come within a track's width of each other).
- **Color Clash** (`color-clash`). 24 colour words (RED, BLUE...) each printed in a coloured ink, the same words for
  everyone. Accept a word (← or A) if its ink is the colour it names, reject it (→ or D) if not. Each answer shows
  right or wrong at once, and everyone sees how far through everyone else is. Fewest mistakes wins, and of those with
  as few, the fastest. You have 60 s; anyone who has not answered them all comes after everyone who has.
- **Quick Draw** (`quick-draw`). A knockout tournament of duels for 2 to 8, run like Slingshot's (the same bracket,
  byes and watching). Two cowboys face each other across a dusk desert, the page's own player on the left. Each round
  of a duel has a "ready" (1.5 s), then a wait of 1.5 to 5 s (a gust of wind, a heartbeat, maybe a tumbleweed), then a
  bell and DRAW; the first to press Space or click after it fires first and wins the round, and the other cowboy goes
  down. A round is decided once someone fires and the other can no longer beat them, or at once for a false start. A
  higher ping is no disadvantage: the winner is whoever reacted first, not whose shot was heard first. Each duellist's
  page answers a round (`seen`) as it arrives, so the server knows how long a message takes there and back for that
  player this round, and waits for their shot until it could no longer have been quicker than the one that has come
  (that round trip + DRAW + that reaction + 150 ms, at most 1 s of round trip; a player who has not answered is given
  the 1 s). A shot from a player who is nearer than the one who fired has no one to wait for, so it is decided at once.
  A press before DRAW, or within 100 ms of it (nobody reacts that fast, as in a sprint start), is a false start,
  and the round goes to the other. A round where both false-start, neither fires, or both fire at exactly the same
  moment is played again. The first to win 3 rounds wins the duel; one that goes 9 rounds is settled by who has won
  more (or a coin). The timings are constants in `quick-draw.ts`.
- **Estimation** (`estimation`). Three rounds, one of each kind in a random order. Dots (15 to 150) flash for 1.5 s:
  type how many. An angle (20 to 160 degrees) or a line is shown for 2 s and hidden: drag a slider until the one you
  make (turned another way) is the same, and lock it in. You have 12 s. How far off counts as a share of the answer
  (at most 100%, which no guess also counts as); the least off over the three wins. The ranges and times are
  constants in `estimation.ts`.
- **Color Mixer** (`color-mixer`). A painter's palette. Three rounds of 20 s. The whole game is one realistic palette:
  a kidney-shaped varnished-wood board with a thumb hole (an SVG with feTurbulence wood grain, in `palette-board.ts`).
  On it are two smears of paint, as a loaded brush drags them (streaks that thin out, built by `paint-smear.ts`; flat
  colour with nothing laid over it): the target, wiped on from the start of the stroke when the round begins, and yours
  below it, on the same wood so the two are judged side by side. Round them are three paints, red (top left), green (top
  right) and blue (bottom right), with the thumb hole in the fourth corner: drag one up to add more of it and down to add
  less (the blob grows and shrinks and its number follows; 170 px is the whole range, Shift drags at a sixth of that,
  and the arrow keys, Page Up/Down, Home and End work on a focused paint), then lock it in; when the time is up it is
  locked as it stands. How close is 100 less the CIE76 colour difference (in Lab, which follows the eye), so 100 is a
  perfect match. The best match on average wins. At the reveal the real values are shown: the target's red, green and
  blue on its tag, and for each player what they mixed and how far each channel was out (+8 is 8 too much, −11 is 11 too
  little). The palette (paints, drag and keys) is `paint-palette.ts`. Everything on it is placed in `--u`, a hundredth of
  its width (the board is 100 × 70), so it scales as one, and it sizes itself by the room in `.cm-main`, which is a
  container (`.cm-palette` in `style.css`); moving a paint or a smear is a number there.
- **Hammer Throw** (`hammer-throw`). Three throws each in 45 s, everyone on a field of their own with everyone's
  throws marked. Hold Space (or the mouse button) to spin: the hammer speeds up for as long as it is held (two turns a
  second after 4 s), and is let go of anyway at 6.5 s. Let go and it flies off the way it was going, as far as it
  was going fast (4.4 m for each radian a second, so about 56 m after 4 s and 91.5 m at the most). It has to land in
  the 40-degree sector or it is a foul, and only one let go of dead centre goes the whole way: at the sector's edge it
  loses 30%. The longer the spin, the further, but the shorter the moment to let go: about 55 ms a turn after 4 s,
  35 ms after 6 s. A readout by the circle says how far it would go now, and a bar how long is left. Each throw starts
  from another place on the circle. The longest fair throw wins.
- **Echo Sequence** (`echo-sequence`). Nine plain pads in a 3 × 3 grid, alike but for where they are and the note
  each plays (soft, low notes up a pentatonic scale from G3). A sequence lights up and plays (3 long to start, one
  longer each round, a little faster each time: 430 ms a pad at first, down to 220 ms), then everyone repeats it by
  clicking the pads or pressing 1 to 9 (left to right, top row first; the number pad as it is laid out). The time to repeat it grows a little faster than the sequence does: `ECHO_INPUT_BASE_MS + ECHO_INPUT_LINEAR_MS × length + ECHO_INPUT_QUADRATIC_MS × length²` in `echo-sequence.ts` (2 s + 600 ms and 2 ms a pad: 3.8 s for 3, 8.2 s for 10, 14.8 s for 20, 21.8 s for 30; set the last to 0 for a straight line). A bar along the bottom of the page shows the time left, emptying from the right and red for the last 3 s; it stops when you finish or slip, to show what you had left. The first mistake, or running out of time, puts you out; the last one in wins, and those out in
  the same round share a place. Everyone gets the same sequence.
- **Tug of War** (`tug-of-war`). A knockout tournament for 2 to 8, run like Slingshot's (the same bracket, byes and
  watching). Two players hold a rope over a mud pit, with a ribbon in the middle. Every click (or press of Space)
  pulls it a little towards the one who clicked (3 units; the lines are 100 out, so a lead of 34 clicks): the rope is
  simply the difference in clicks. Pull the ribbon past your line and you win, and the other goes in the mud; if
  nobody has after 30 s, whoever has it on their side wins (level, whoever clicked more; still level, a coin). The
  page streams its click count, and the server counts no more than 16 clicks a second (and a burst of 3), so holding a
  key or a script does no better than a quick hand. The page moves the rope by its own clicks at once.
- **Coin Recall** (`coin-recall`). An 11 × 11 board with 20 gold coins on it, the same for everyone, shown for 3 s
  and then closed. Each player then has 20 guesses (as many as there were coins) and 30 s: click the squares you
  remember coins on, one at a time. Each guess is final, and shows at once whether it found a coin. At the end every
  coin is shown, the missed ones faintly. Most coins found wins; of those level, whoever finished guessing sooner. The
  numbers are constants in `coin-recall.ts`.
