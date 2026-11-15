// Sound effects, made as they play with the Web Audio API: there are no files to load or license. Every effect is
// in `sfx` at the bottom, as notes and noise, so changing how one sounds is changing its numbers.
//
// Browsers keep a page silent until someone has clicked or pressed a key on it. Most players have (to join), and the
// first click or key press on the page lets sound start otherwise. Until then effects are skipped, not queued.

type ToneOptions = {
  // Hz, and where it glides to by the end, if anywhere.
  frequency: number
  to?: number
  wave?: OscillatorType
  ms: number
  // Peak loudness, 0 to 1.
  volume?: number
  // How long after now it starts.
  delayMs?: number
  attackMs?: number
  // Cuts the highs above this (for harsh waves).
  lowpass?: number
  // A wobble in pitch: how fast (Hz) and how far (Hz).
  vibrato?: { rate: number; depth: number }
}

type NoiseOptions = {
  ms: number
  volume?: number
  delayMs?: number
  filter: BiquadFilterType
  // Hz, and where it sweeps to by the end, if anywhere.
  frequency: number
  to?: number
  q?: number
}

// A sound that lasts as long as something goes on (a pen on the board), as loud as `set` says.
export type ContinuousSound = {
  // 0 (silent) to 1.
  set(level: number): void
  stop(): void
}

const MUTED_KEY = 'party.muted'
const MASTER_VOLUME = 0.6
const QUIET = 0.0001

type Audio = { context: AudioContext; master: GainNode; noise: AudioBuffer }

class SoundSystem {
  private audio: Audio | undefined
  private failed = false
  private mutedNow: boolean
  private readonly listeners = new Set<(muted: boolean) => void>()

  constructor() {
    this.mutedNow = readMuted()
    if (typeof window === 'undefined') return
    // The first click or key press is what lets the page make sound, so it starts the audio if nothing has yet.
    const unlock = (): void => {
      void this.ready(true)
    }
    window.addEventListener('pointerdown', unlock, { capture: true })
    window.addEventListener('keydown', unlock, { capture: true })
  }

  get muted(): boolean {
    return this.mutedNow
  }

  setMuted(muted: boolean): void {
    this.mutedNow = muted
    writeMuted(muted)
    if (this.audio) this.audio.master.gain.setTargetAtTime(muted ? 0 : MASTER_VOLUME, this.audio.context.currentTime, 0.02)
    for (const listener of this.listeners) listener(muted)
  }

  onMutedChange(listener: (muted: boolean) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  tone(options: ToneOptions): void {
    const audio = this.ready()
    if (!audio) return
    const { context, master } = audio
    const start = context.currentTime + (options.delayMs ?? 0) / 1000
    const end = start + options.ms / 1000
    const oscillator = context.createOscillator()
    oscillator.type = options.wave ?? 'sine'
    oscillator.frequency.setValueAtTime(options.frequency, start)
    if (options.to) oscillator.frequency.exponentialRampToValueAtTime(options.to, end)
    if (options.vibrato) {
      const lfo = context.createOscillator()
      const depth = context.createGain()
      lfo.frequency.value = options.vibrato.rate
      depth.gain.value = options.vibrato.depth
      lfo.connect(depth).connect(oscillator.frequency)
      lfo.start(start)
      lfo.stop(end)
    }
    let output: AudioNode = oscillator
    if (options.lowpass) {
      const filter = context.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.value = options.lowpass
      output = output.connect(filter)
    }
    output.connect(envelope(context, start, end, options.volume ?? 0.3, options.attackMs ?? 5)).connect(master)
    oscillator.start(start)
    oscillator.stop(end + 0.05)
  }

  noise(options: NoiseOptions): void {
    const audio = this.ready()
    if (!audio) return
    const { context, master } = audio
    const start = context.currentTime + (options.delayMs ?? 0) / 1000
    const end = start + options.ms / 1000
    const source = context.createBufferSource()
    source.buffer = audio.noise
    const filter = context.createBiquadFilter()
    filter.type = options.filter
    filter.Q.value = options.q ?? 1
    filter.frequency.setValueAtTime(options.frequency, start)
    if (options.to) filter.frequency.exponentialRampToValueAtTime(options.to, end)
    source.connect(filter).connect(envelope(context, start, end, options.volume ?? 0.3, 5)).connect(master)
    source.start(start)
    source.stop(end + 0.05)
  }

  // Filtered noise that goes on until it is stopped, as loud as it is set (a pen's scratch follows how fast it moves).
  continuous(filterHz: number, volume: number): ContinuousSound {
    const audio = this.ready()
    if (!audio) return { set() {}, stop() {} }
    const { context, master } = audio
    const source = context.createBufferSource()
    source.buffer = audio.noise
    source.loop = true
    const filter = context.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.value = filterHz
    filter.Q.value = 0.9
    const gain = context.createGain()
    gain.gain.value = 0
    source.connect(filter).connect(gain).connect(master)
    source.start()
    let stopped = false
    return {
      set(level) {
        if (stopped) return
        const clamped = Math.min(1, Math.max(0, level))
        gain.gain.setTargetAtTime(clamped * volume, context.currentTime, 0.03)
        filter.frequency.setTargetAtTime(filterHz * (0.7 + clamped * 0.6), context.currentTime, 0.05)
      },
      stop() {
        if (stopped) return
        stopped = true
        gain.gain.setTargetAtTime(0, context.currentTime, 0.03)
        source.stop(context.currentTime + 0.3)
      },
    }
  }

  // A tone that goes on until it is stopped, its pitch and loudness following `set` (an engine follows its speed):
  // at 0 it is `baseHz` and quiet, at 1 `topHz` and `volume`. A second tone `beatHz` above the first makes it throb
  // rather than buzz.
  hum(wave: OscillatorType, baseHz: number, topHz: number, volume: number, lowpass = 1200, beatHz = 0): ContinuousSound {
    const audio = this.ready()
    if (!audio) return { set() {}, stop() {} }
    const { context, master } = audio
    const filter = context.createBiquadFilter()
    filter.type = 'lowpass'
    filter.frequency.value = lowpass
    const gain = context.createGain()
    gain.gain.value = 0
    filter.connect(gain).connect(master)
    const oscillators = (beatHz > 0 ? [0, beatHz] : [0]).map((offset) => {
      const oscillator = context.createOscillator()
      oscillator.type = wave
      oscillator.frequency.value = baseHz + offset
      oscillator.connect(filter)
      oscillator.start()
      return { oscillator, offset }
    })
    let stopped = false
    return {
      set(level) {
        if (stopped) return
        const clamped = Math.min(1, Math.max(0, level))
        for (const { oscillator, offset } of oscillators) {
          oscillator.frequency.setTargetAtTime(baseHz + (topHz - baseHz) * clamped + offset, context.currentTime, 0.08)
        }
        gain.gain.setTargetAtTime(volume * (0.4 + 0.6 * clamped), context.currentTime, 0.08)
      },
      stop() {
        if (stopped) return
        stopped = true
        gain.gain.setTargetAtTime(0, context.currentTime, 0.04)
        for (const { oscillator } of oscillators) oscillator.stop(context.currentTime + 0.3)
      },
    }
  }

  // The audio, made the first time it is wanted, or undefined if the page cannot (yet) make sound or is muted.
  // `unlocking` is true inside a click or key press, which is what lets a browser start it.
  private ready(unlocking = false): Audio | undefined {
    if (this.failed || typeof window === 'undefined') return undefined
    if (this.mutedNow && !unlocking) return undefined
    if (!this.audio) {
      if (!unlocking && navigator.userActivation?.hasBeenActive === false) return undefined
      const AudioContextClass = window.AudioContext
      if (!AudioContextClass) {
        this.failed = true
        return undefined
      }
      try {
        const context = new AudioContextClass()
        // Many sounds at once are evened out rather than clipping.
        const limiter = context.createDynamicsCompressor()
        limiter.connect(context.destination)
        const master = context.createGain()
        master.gain.value = this.mutedNow ? 0 : MASTER_VOLUME
        master.connect(limiter)
        this.audio = { context, master, noise: whiteNoise(context) }
      } catch {
        this.failed = true
        return undefined
      }
    }
    if (this.audio.context.state === 'suspended') void this.audio.context.resume().catch(() => {})
    return this.mutedNow ? undefined : this.audio
  }
}

// Up quickly to `volume` and away again by `end`.
function envelope(context: AudioContext, start: number, end: number, volume: number, attackMs: number): GainNode {
  const gain = context.createGain()
  const peakAt = Math.min(end, start + attackMs / 1000)
  gain.gain.setValueAtTime(QUIET, start)
  gain.gain.exponentialRampToValueAtTime(Math.max(QUIET, volume), peakAt)
  gain.gain.exponentialRampToValueAtTime(QUIET, end)
  return gain
}

function whiteNoise(context: AudioContext): AudioBuffer {
  const buffer = context.createBuffer(1, context.sampleRate, context.sampleRate)
  const samples = buffer.getChannelData(0)
  for (let index = 0; index < samples.length; index += 1) samples[index] = Math.random() * 2 - 1
  return buffer
}

// Whether the page was muted, kept in this browser. Storage can be missing or refused; then it is simply on.
function readMuted(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(MUTED_KEY) === '1'
  } catch {
    return false
  }
}

function writeMuted(muted: boolean): void {
  try {
    if (muted) localStorage.setItem(MUTED_KEY, '1')
    else localStorage.removeItem(MUTED_KEY)
  } catch {
    // Not kept, then: it still holds until the page closes.
  }
}

export const sound = new SoundSystem()

// Every effect in the game. Notes are in Hz (C5 is 523, A5 880, C6 1047).
export const sfx = {
  // ---------------------------------------------------------------- shared by the minigames

  // Each number of a countdown, and the moment it ends.
  countdown() {
    sound.tone({ frequency: 660, wave: 'triangle', ms: 130, volume: 0.35 })
  },
  go() {
    sound.tone({ frequency: 880, wave: 'triangle', ms: 320, volume: 0.35 })
    sound.tone({ frequency: 1760, ms: 240, volume: 0.12 })
  },
  // The last few seconds of something timed.
  tick() {
    sound.tone({ frequency: 1400, wave: 'triangle', ms: 50, volume: 0.18 })
  },
  // Someone else has done their part (handed in a drawing).
  otherDone() {
    sound.tone({ frequency: 1000, ms: 60, volume: 0.1 })
  },
  // Too late, or out of time without having done it.
  buzzer() {
    sound.tone({ frequency: 150, to: 105, wave: 'sawtooth', ms: 450, volume: 0.2, lowpass: 1400 })
  },

  // ---------------------------------------------------------------- Split Second

  // The button is pressed: a short click with a thump under it.
  press() {
    sound.noise({ filter: 'highpass', frequency: 2500, ms: 35, volume: 0.25 })
    sound.tone({ frequency: 190, to: 90, ms: 140, volume: 0.5 })
  },

  // ---------------------------------------------------------------- Perfect Circle

  // The circle appears: a bell of two notes a fifth apart.
  show() {
    sound.tone({ frequency: 784, ms: 800, volume: 0.22 })
    sound.tone({ frequency: 1176, ms: 650, volume: 0.12 })
  },
  // It disappears: a falling whoosh.
  hide() {
    sound.noise({ filter: 'bandpass', frequency: 3200, to: 450, q: 1.2, ms: 380, volume: 0.3 })
  },
  // A drawing is handed in.
  handIn() {
    sound.tone({ frequency: 480, to: 960, ms: 90, volume: 0.35 })
  },
  // A pen on the board: set it to how fast the pen is moving (0 to 1).
  pen(): ContinuousSound {
    return sound.continuous(2800, 0.14)
  },

  // ---------------------------------------------------------------- Coin Rush

  // The page's own player picks up a coin: three quick notes up a major chord.
  coin() {
    sound.tone({ frequency: 1047, wave: 'triangle', ms: 70, volume: 0.25 })
    sound.tone({ frequency: 1319, wave: 'triangle', ms: 70, volume: 0.25, delayMs: 45 })
    sound.tone({ frequency: 1568, wave: 'triangle', ms: 140, volume: 0.25, delayMs: 90 })
  },
  // Someone else does: quieter and lower, so yours stand out.
  otherCoin() {
    sound.tone({ frequency: 700, to: 940, wave: 'triangle', ms: 90, volume: 0.1 })
  },
  // Time is up: a referee's whistle.
  whistle() {
    sound.tone({ frequency: 2100, ms: 160, volume: 0.16, vibrato: { rate: 38, depth: 70 } })
    sound.tone({ frequency: 2100, ms: 520, volume: 0.16, delayMs: 200, vibrato: { rate: 38, depth: 70 } })
  },

  // ---------------------------------------------------------------- Crumble

  // A step onto a new tile: a soft tap.
  step() {
    sound.noise({ filter: 'lowpass', frequency: 900, ms: 35, volume: 0.08 })
  },
  // The page's own player falls: a long drop, with a rumble under it.
  fall() {
    sound.tone({ frequency: 520, to: 70, ms: 800, volume: 0.32 })
    sound.noise({ filter: 'lowpass', frequency: 700, to: 120, ms: 650, volume: 0.15, delayMs: 120 })
  },
  // Someone else falls: shorter and quieter.
  otherFall() {
    sound.tone({ frequency: 440, to: 110, wave: 'triangle', ms: 450, volume: 0.12 })
  },

  // ---------------------------------------------------------------- Slingshot

  // Taking hold of a puck: a soft knock.
  grab() {
    sound.noise({ filter: 'bandpass', frequency: 1200, q: 2, ms: 40, volume: 0.15 })
  },
  // The band let go: a low twang.
  twang() {
    sound.tone({ frequency: 180, to: 95, wave: 'triangle', ms: 260, volume: 0.3, vibrato: { rate: 28, depth: 12 } })
  },
  // One of the page's player's pucks goes through to the other side.
  through() {
    sound.tone({ frequency: 660, to: 990, ms: 140, volume: 0.18 })
  },
  // One comes back through to their side.
  incoming() {
    sound.tone({ frequency: 520, to: 330, wave: 'triangle', ms: 180, volume: 0.14 })
  },
  // The page's player wins their match, or loses it.
  matchWon() {
    sound.tone({ frequency: 659, wave: 'triangle', ms: 120, volume: 0.25 })
    sound.tone({ frequency: 880, wave: 'triangle', ms: 300, volume: 0.25, delayMs: 110 })
  },
  matchLost() {
    sound.tone({ frequency: 440, wave: 'triangle', ms: 160, volume: 0.22 })
    sound.tone({ frequency: 330, wave: 'triangle', ms: 380, volume: 0.22, delayMs: 150 })
  },

  // ---------------------------------------------------------------- Tower Stack

  // A block lands squarely on the one below: a wooden knock.
  stackPlace() {
    sound.tone({ frequency: 150, to: 95, ms: 130, volume: 0.4 })
    sound.noise({ filter: 'lowpass', frequency: 700, ms: 45, volume: 0.2 })
  },
  // Some of it hangs over and is sliced off: a chop as well as the knock.
  stackCut() {
    sound.tone({ frequency: 150, to: 95, ms: 130, volume: 0.35 })
    sound.noise({ filter: 'bandpass', frequency: 3200, to: 900, q: 1.4, ms: 150, volume: 0.28 })
  },
  // Dead on: a chime, a step higher for each perfect one in a row.
  stackPerfect(streak = 1) {
    const steps = [0, 2, 4, 5, 7, 9, 11, 12]
    const frequency = 784 * 2 ** (steps[Math.min(steps.length - 1, Math.max(0, streak - 1))] / 12)
    sound.tone({ frequency, wave: 'triangle', ms: 260, volume: 0.25 })
    sound.tone({ frequency: frequency * 2, ms: 200, volume: 0.08 })
  },
  // It missed the tower altogether and falls.
  stackTopple() {
    sound.tone({ frequency: 330, to: 60, wave: 'sawtooth', ms: 700, volume: 0.2, lowpass: 900 })
    sound.noise({ filter: 'lowpass', frequency: 600, to: 120, ms: 500, volume: 0.2, delayMs: 200 })
  },

  // ---------------------------------------------------------------- Robot Rumble

  // A jab is thrown: a short swish.
  jab() {
    sound.noise({ filter: 'bandpass', frequency: 2400, to: 900, q: 1.5, ms: 90, volume: 0.2 })
  },
  // An uppercut winds up and swings: a longer rising swoosh.
  uppercut() {
    sound.noise({ filter: 'bandpass', frequency: 500, to: 2600, q: 1.2, ms: 260, volume: 0.25 })
    sound.tone({ frequency: 110, to: 260, wave: 'triangle', ms: 260, volume: 0.15 })
  },
  // A punch lands on metal: a clang.
  punchHit() {
    sound.tone({ frequency: 310, wave: 'square', ms: 140, volume: 0.22, lowpass: 2200 })
    sound.tone({ frequency: 930, wave: 'triangle', ms: 260, volume: 0.15 })
    sound.noise({ filter: 'bandpass', frequency: 3000, ms: 70, volume: 0.25 })
  },
  // A punch hits a guard: a dull clank.
  punchBlocked() {
    sound.tone({ frequency: 190, wave: 'square', ms: 90, volume: 0.18, lowpass: 900 })
    sound.noise({ filter: 'lowpass', frequency: 1200, ms: 50, volume: 0.2 })
  },
  // A jab into a block leaves the jabber dazed: a wobbling whistle down.
  dazed() {
    sound.tone({ frequency: 1300, to: 520, wave: 'triangle', ms: 700, volume: 0.14, vibrato: { rate: 9, depth: 90 } })
  },
  // A robot is knocked out: it powers down.
  powerDown() {
    sound.tone({ frequency: 620, to: 70, wave: 'sawtooth', ms: 900, volume: 0.22, lowpass: 1500 })
    sound.noise({ filter: 'bandpass', frequency: 2500, to: 300, ms: 400, volume: 0.15 })
  },

  // ---------------------------------------------------------------- Ring Out

  // An aim is locked in: a click.
  aimLock() {
    sound.tone({ frequency: 1250, wave: 'triangle', ms: 45, volume: 0.2 })
    sound.tone({ frequency: 1650, wave: 'triangle', ms: 60, volume: 0.15, delayMs: 50 })
  },
  // Everyone launches: a whoosh.
  launch() {
    sound.noise({ filter: 'bandpass', frequency: 450, to: 2300, q: 1.1, ms: 320, volume: 0.3 })
  },
  // Two players knock together: a thump, louder for a harder knock (0 to 1).
  bump(force = 0.6) {
    const level = Math.min(1, Math.max(0.15, force))
    sound.tone({ frequency: 170, to: 105, ms: 90, volume: 0.45 * level })
    sound.noise({ filter: 'lowpass', frequency: 1000, ms: 40, volume: 0.25 * level })
  },
  // The platform shrinks: a rumble.
  shrink() {
    sound.noise({ filter: 'lowpass', frequency: 320, to: 110, ms: 750, volume: 0.3 })
    sound.tone({ frequency: 70, to: 52, wave: 'sawtooth', ms: 700, volume: 0.12, lowpass: 280 })
  },

  // ---------------------------------------------------------------- Crossfire

  // A beam fires: a quick laser zap, down in pitch with a crackle. A quieter one for everyone else's.
  zap(level = 1) {
    sound.tone({ frequency: 1900, to: 240, wave: 'sawtooth', ms: 260, volume: 0.2 * level, lowpass: 3200 })
    sound.noise({ filter: 'bandpass', frequency: 3200, to: 900, q: 1.2, ms: 220, volume: 0.16 * level })
  },
  // Someone is hit by a beam: a short burst.
  zapHit() {
    sound.noise({ filter: 'lowpass', frequency: 2400, to: 200, ms: 320, volume: 0.3 })
    sound.tone({ frequency: 260, to: 60, wave: 'square', ms: 280, volume: 0.18, lowpass: 900 })
  },
  // A player's spot is placed: a soft blip.
  place() {
    sound.tone({ frequency: 520, to: 700, wave: 'triangle', ms: 70, volume: 0.14 })
  },

  // ---------------------------------------------------------------- Dodge Run

  // A jump: a springy boing.
  jump() {
    sound.tone({ frequency: 300, to: 720, wave: 'square', ms: 150, volume: 0.13, lowpass: 1800 })
  },
  // Ducking: a low swish.
  duck() {
    sound.noise({ filter: 'bandpass', frequency: 1300, to: 450, q: 1.3, ms: 100, volume: 0.15 })
  },
  // Running into something.
  crash() {
    sound.tone({ frequency: 190, to: 50, wave: 'sawtooth', ms: 420, volume: 0.25, lowpass: 800 })
    sound.noise({ filter: 'lowpass', frequency: 1600, to: 200, ms: 320, volume: 0.3 })
  },
  // Another milestone of distance.
  milestone() {
    sound.tone({ frequency: 988, wave: 'square', ms: 80, volume: 0.1, lowpass: 3000 })
    sound.tone({ frequency: 1319, wave: 'square', ms: 160, volume: 0.1, lowpass: 3000, delayMs: 90 })
  },

  // ---------------------------------------------------------------- Duck Shoot

  // A shot: a crack and a boom.
  gunshot() {
    sound.noise({ filter: 'lowpass', frequency: 3500, to: 280, ms: 230, volume: 0.42 })
    sound.tone({ frequency: 115, to: 45, ms: 170, volume: 0.4 })
  },
  // Someone else's shot: further off.
  otherGunshot() {
    sound.noise({ filter: 'lowpass', frequency: 1800, to: 250, ms: 180, volume: 0.12 })
  },
  // The page's player hits a duck: a quack, then another.
  quack() {
    for (const delayMs of [0, 140]) {
      sound.tone({ frequency: 620, to: 400, wave: 'sawtooth', ms: 120, volume: 0.22, lowpass: 1500, delayMs, vibrato: { rate: 30, depth: 25 } })
    }
  },
  // Someone else hits one: a single quieter quack.
  otherQuack() {
    sound.tone({ frequency: 560, to: 380, wave: 'sawtooth', ms: 110, volume: 0.09, lowpass: 1300, vibrato: { rate: 30, depth: 20 } })
  },

  // ---------------------------------------------------------------- Tank Battle

  // The page's player fires: a cannon.
  cannon() {
    sound.noise({ filter: 'lowpass', frequency: 1300, to: 150, ms: 320, volume: 0.4 })
    sound.tone({ frequency: 95, to: 40, ms: 260, volume: 0.45 })
  },
  // Someone else fires: further off.
  otherCannon() {
    sound.noise({ filter: 'lowpass', frequency: 900, to: 150, ms: 240, volume: 0.13 })
  },
  // A shell bounces off a wall.
  ricochet() {
    sound.tone({ frequency: 2500, to: 1300, wave: 'triangle', ms: 90, volume: 0.08 })
  },
  // A tank is hit: a clang on armour.
  armorHit() {
    sound.tone({ frequency: 250, wave: 'square', ms: 180, volume: 0.2, lowpass: 1800 })
    sound.tone({ frequency: 760, wave: 'triangle', ms: 280, volume: 0.13 })
    sound.noise({ filter: 'bandpass', frequency: 1900, ms: 90, volume: 0.25 })
  },
  // A tank is destroyed.
  explosion() {
    sound.noise({ filter: 'lowpass', frequency: 2200, to: 80, ms: 950, volume: 0.5 })
    sound.tone({ frequency: 75, to: 30, ms: 750, volume: 0.4 })
  },

  // ---------------------------------------------------------------- Chaos Circuit

  // The page's player's engine: set it to how fast the car is going (0 to 1). A low, muffled throb, well under
  // everything else.
  engine(): ContinuousSound {
    return sound.hum('sawtooth', 45, 125, 0.028, 360, 3)
  },
  // Cars crash together.
  crunch() {
    sound.noise({ filter: 'bandpass', frequency: 900, to: 280, q: 1, ms: 220, volume: 0.35 })
    sound.tone({ frequency: 125, to: 70, wave: 'square', ms: 160, volume: 0.18, lowpass: 700 })
  },
  // A car hits the barrier.
  barrier() {
    sound.tone({ frequency: 105, to: 60, ms: 130, volume: 0.32 })
    sound.noise({ filter: 'lowpass', frequency: 750, ms: 90, volume: 0.22 })
  },
  // A lap done.
  lap() {
    sound.tone({ frequency: 784, wave: 'triangle', ms: 120, volume: 0.22 })
    sound.tone({ frequency: 1047, wave: 'triangle', ms: 240, volume: 0.22, delayMs: 110 })
  },
  // The last lap starts: a bell, twice.
  finalLap() {
    for (const delayMs of [0, 260]) {
      sound.tone({ frequency: 1047, ms: 500, volume: 0.2, delayMs })
      sound.tone({ frequency: 1568, ms: 400, volume: 0.1, delayMs })
    }
  },

  // ---------------------------------------------------------------- Color Clash

  // A right answer.
  correct() {
    sound.tone({ frequency: 880, to: 1175, wave: 'triangle', ms: 80, volume: 0.18 })
  },
  // A wrong one: a short buzz.
  wrong() {
    sound.tone({ frequency: 170, wave: 'square', ms: 200, volume: 0.16, lowpass: 900 })
  },

  // ---------------------------------------------------------------- Quick Draw

  // A gust of desert wind as each round of a duel starts.
  wind() {
    sound.noise({ filter: 'bandpass', frequency: 380, to: 650, q: 0.8, ms: 1_600, volume: 0.07 })
  },
  // DRAW: a bell.
  drawBell() {
    sound.tone({ frequency: 1_568, wave: 'triangle', ms: 700, volume: 0.25 })
    sound.tone({ frequency: 3_136, ms: 400, volume: 0.05 })
  },
  // The wait for DRAW: a heartbeat, thump-thump.
  heartbeat() {
    sound.tone({ frequency: 62, to: 44, ms: 110, volume: 0.4 })
    sound.tone({ frequency: 58, to: 42, ms: 110, volume: 0.28, delayMs: 170 })
  },

  // ---------------------------------------------------------------- Color Mixer

  // A slider moved: a faint tick.
  slide() {
    sound.tone({ frequency: 2300, wave: 'triangle', ms: 18, volume: 0.04 })
  },

  // ---------------------------------------------------------------- Hammer Throw

  // The hammer comes round once: a whoosh, higher and louder the faster it goes (0 to 1).
  swish(speed = 0.5) {
    const level = Math.min(1, Math.max(0, speed))
    sound.noise({
      filter: 'bandpass',
      frequency: 380 + level * 700,
      to: 900 + level * 1_900,
      q: 2.2,
      ms: 220 - level * 120,
      volume: 0.05 + level * 0.2,
    })
  },
  // Letting go: the hammer flies off.
  release() {
    sound.noise({ filter: 'bandpass', frequency: 2_200, to: 500, q: 1.6, ms: 420, volume: 0.22 })
  },
  // The hammer lands.
  thud() {
    sound.tone({ frequency: 95, to: 55, ms: 180, volume: 0.32 })
    sound.noise({ filter: 'lowpass', frequency: 380, to: 150, ms: 160, volume: 0.18 })
  },
  // A foul: a soft "aww".
  foul() {
    sound.tone({ frequency: 392, to: 370, wave: 'triangle', ms: 220, volume: 0.16 })
    sound.tone({ frequency: 330, to: 294, wave: 'triangle', ms: 420, volume: 0.16, delayMs: 200 })
  },
  // A great throw: applause, a crowd of claps that swells and dies away.
  applause() {
    for (let clap = 0; clap < 46; clap += 1) {
      const delayMs = Math.random() ** 1.6 * 1_500
      sound.noise({
        filter: 'bandpass',
        frequency: 1_300 + Math.random() * 1_800,
        q: 1.2,
        ms: 28 + Math.random() * 18,
        volume: 0.05 + Math.random() * 0.07 * (1 - delayMs / 1_700),
        delayMs,
      })
    }
  },

  // ---------------------------------------------------------------- Echo Sequence

  // A pad lights: each of the nine has its own note, up a pentatonic scale from G3, soft and round.
  pad(index = 0) {
    const notes = [196, 220, 262, 294, 330, 392, 440, 523, 587]
    const frequency = notes[((index % notes.length) + notes.length) % notes.length]
    sound.tone({ frequency, ms: 420, volume: 0.3, attackMs: 18 })
    sound.tone({ frequency, wave: 'triangle', ms: 360, volume: 0.08, attackMs: 18, lowpass: 900 })
  },

  // ---------------------------------------------------------------- Tug of War

  // A pull on the rope: a short creak.
  tug() {
    sound.noise({ filter: 'bandpass', frequency: 320, to: 190, q: 2.2, ms: 70, volume: 0.12 })
    sound.tone({ frequency: 140, to: 110, wave: 'triangle', ms: 60, volume: 0.07 })
  },
  // Someone is pulled into the mud.
  splash() {
    sound.noise({ filter: 'lowpass', frequency: 1_800, to: 300, ms: 520, volume: 0.3 })
    sound.noise({ filter: 'bandpass', frequency: 650, q: 1.4, ms: 260, volume: 0.15, delayMs: 60 })
  },

  // ---------------------------------------------------------------- the party

  // A minigame has been picked and is loading.
  pick() {
    sound.tone({ frequency: 523, wave: 'triangle', ms: 140, volume: 0.2 })
    sound.tone({ frequency: 784, wave: 'triangle', ms: 220, volume: 0.2, delayMs: 100 })
  },
  // The results are in and the page's player won: a rising arpeggio.
  win() {
    const notes = [523, 659, 784, 1047]
    notes.forEach((frequency, index) => {
      const last = index === notes.length - 1
      sound.tone({ frequency, wave: 'triangle', ms: last ? 700 : 160, volume: 0.28, delayMs: index * 100 })
      sound.tone({ frequency: frequency / 2, ms: last ? 700 : 160, volume: 0.12, delayMs: index * 100 })
    })
  },
  // The results are in, and someone else won (or the page was watching).
  finish() {
    sound.tone({ frequency: 523, wave: 'triangle', ms: 160, volume: 0.22 })
    sound.tone({ frequency: 659, wave: 'triangle', ms: 360, volume: 0.22, delayMs: 130 })
  },
}
