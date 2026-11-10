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
