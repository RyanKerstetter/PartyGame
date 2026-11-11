// Random numbers both sides can make the same: from the same seed, the same numbers in the same order, on the server
// and on every page. A minigame whose course, flight paths or obstacles are made on both sides sends only the seed.

// mulberry32: small, fast, and good enough for games. Every number is in [0, 1).
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// A seed for `seededRandom`, from any source of random numbers (the server's `ctx.random`).
export function newSeed(random: () => number): number {
  return Math.floor(random() * 2 ** 31)
}
