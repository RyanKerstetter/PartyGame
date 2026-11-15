// A page streams its player's input every frame while it is running (the protocol's `delivery.latest`), so a player the
// server has not heard from for a while is not running at all: a tab that has gone to the background stops drawing
// frames, and with them stops sending. Whatever keys were down when it stopped are not still down, and the page cannot
// say so (it is not running), so the server does not wait to be told: a silent player's input counts as none, and they
// stop pushing, driving, turning or blocking until the page is heard from again.
//
// This is for the games that keep a player's last input and apply it on every tick (Coin Rush, Crumble, Chaos Circuit,
// Tank Battle, Robot Rumble's block). It is not for one-off messages (a shot, a click, a drop), which have no "still".

// How long a page can go without sending before its input stops counting. A running page sends every frame, so this is
// a few dozen frames, long enough not to be tripped by a lost message or a hitch, and short enough that a tab put in
// the background is not seen to be holding its keys down.
export const INPUT_STALE_MS = 500

export class InputWatch {
  private readonly heardAt = new Map<string, number>()

  // A player's input arrived (a new one, or the same one again: either says the page is running), `now` into the run.
  hear(playerId: string, now: number): void {
    this.heardAt.set(playerId, now)
  }

  // Whether the player has sent nothing for INPUT_STALE_MS, or never has (their input is the idle one then anyway).
  stale(playerId: string, now: number): boolean {
    const heard = this.heardAt.get(playerId)
    return heard === undefined || now - heard > INPUT_STALE_MS
  }
}
