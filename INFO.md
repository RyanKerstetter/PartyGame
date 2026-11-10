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
  bracket.ts             a knockout tournament (pairings, byes, standings) for any one-against-one minigame
  reliable-messages.ts   ReliableMessenger (from the MOBA), used for 'acked' delivery
  lag-simulator.ts       ?lag= support (from the MOBA)
  minigames/
    catalog.ts           MINIGAMES: the list the picker shows
    exact-time.ts        Split Second: protocol and scoring
    circle-draw.ts       Perfect Circle: protocol and scoring (circle fit, roundness/size/coverage)
    coin-rush.ts         Coin Rush (real-time example): protocol and movement
    crumble.ts           Crumble (real-time): protocol, the tile floor, spawning and ranking
    slingshot.ts         Slingshot (real-time tournament): protocol, the table's physics, the bands

apps/server/src/
  index.ts               HTTP lobby API and Geckos connections
  session.ts             PartySession: a lobby's party, its phases, connections and current run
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
  minigames/             each minigame's page half, and index.ts listing them; kit.ts (board, animation, countdown
                         beeps, movement keys, player strip); for real-time games, prediction.ts (InputTimeline,
                         Correction) and snapshots.ts (SnapshotBuffer)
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

**Sound on/Sound off** in the party bar mutes everything, and the browser remembers it. Browsers keep a page silent
until it has been clicked or a key pressed on it; anyone who clicked to join has, and otherwise sound starts from
their first click or key.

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

**Event-driven minigames** (Split Second, Perfect Circle) use `tickHz: 0` and no snapshot. They send events, set
deadlines with `ctx.after`, and time things on the page where fairness matters. Split Second times each player's press
on their own page, from the frame GO was shown on to the press event's timestamp, so latency does not count; the server
only rejects a time longer than it could be (`latestPossibleMs`).

**Real-time minigames** (Coin Rush, Crumble, Slingshot) are server-authoritative, with no lockstep. Pages stream input with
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

Coin Rush and Crumble both do all four in a few dozen lines; start a new real-time game from whichever is closer.

**Physics objects** (Slingshot's pucks) are better drawn where they are now than 100 ms behind, since players aim at
them. Snapshots carry each one's velocity, and the page moves each on from the newest snapshot to `ctx.serverNow()`
with the same physics the server uses (on its own, ignoring the others), easing in whatever a newer snapshot changes
(a collision) with a `Correction` per puck. A shot flies on the page from the moment it is let go; the message says
when that was, and the server moves the puck on by however long the message took (up to 200 ms), so the page and the
server agree on where it is.

Anything the server decides (coins, scores, being pushed by someone) still comes from the snapshots. Coin Rush hides a
coin the moment you run over it, and shows it again if the server does not agree within 600 ms. Crumble shows a tile
crumbling the moment you step on it, the same way. Since your own player is drawn where the server will have it once
your moves reach it (about half a round trip and a tick ahead of the server's clock), Crumble draws the floor as it
will be then too, so a hole you see under you is one the server will find there.

The server's repeating timers correct for drift, so a 60 Hz tick really is 60 a second on average, even on Windows,
where timers fire on a ~15.6 ms grid. Ticks there are uneven, so `tick` is given the real `dtMs`.

## The minigames

- **Split Second** (`exact-time`). You are shown a target (2 to 9 s, to the hundredth). After a 3 s countdown the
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
- **Slingshot** (`slingshot`). A knockout tournament for 2 to 8. Each match is one against one on a table split by a
  wall with a gap: grab one of the pucks on your side, which loads it into the elastic band at your end, pull it back
  and let go. The further back, the harder the shot; pulling to one side angles it. Whoever has had no pucks on their
  side for half a second wins (4 pucks each). A round's matches are played at once, and anyone with a bye or out of
  the tournament picks one to watch. The bracket is shown for 6 s before each round, and at the end. With an odd
  number left, one player has a bye (someone who has not had one yet). A match lasts 90 s at most: then fewer pucks on
  your side wins, and if it is level, the next puck through wins (or a coin, after 30 s more). Your own side of the
  table is always on the left. The tournament logic is in `packages/shared/src/bracket.ts` and the bracket's drawing in
  `apps/client/src/ui/bracket.ts`, ready for another one-against-one minigame.
