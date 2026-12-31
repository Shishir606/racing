/** Everything here is synthesised in the browser, so there are no audio files to download. */

const IDLE_RPM = 950
const MAX_RPM = 7000
/** Speed in m/s at which each gear reaches the red line. The car drives the same in all of them: gears are only heard. */
const GEARS = [14, 25, 37, 49, 64]
const SHIFT_TIME = 0.12

/** Turns the car's speed into believable engine revs. */
export class Gearbox {
  gear = 0
  rpm = IDLE_RPM
  /** Seconds left of the current gear change, when the power is briefly cut. */
  shifting = 0

  update(dt: number, speed: number, throttle: number) {
    const before = this.gear
    while (this.gear < GEARS.length - 1 && speed > GEARS[this.gear] * 0.95) this.gear++
    // Change down well below the speed for changing up, so it never hunts between two gears.
    while (this.gear > 0 && speed < GEARS[this.gear - 1] * 0.72) this.gear--
    this.shifting = this.gear === before ? Math.max(0, this.shifting - dt) : SHIFT_TIME
    // The clutch slips when pulling away, which also lets drivers rev on the grid.
    const free = speed < 1 ? 4600 : 2600
    const target = Math.max(IDLE_RPM + (free - IDLE_RPM) * throttle, (speed / GEARS[this.gear]) * MAX_RPM)
    this.rpm += (Math.min(MAX_RPM, target) - this.rpm) * (1 - Math.exp(-14 * dt))
  }
}

export interface CarSounds {
  /** Speed along the car's nose, in m/s. */
  speed: number
  throttle: number
  /** How hard the tyres are sliding, 0 to 1. */
  slide: number
  offRoad: boolean
  /** Rubbing along a barrier. */
  scraping: boolean
}

const clamp = (v: number) => Math.min(1, Math.max(0, v))

/** The car's sounds, built on any audio context so they can also be rendered offline. */
export class CarVoice {
  private readonly gearbox = new Gearbox()
  private readonly ctx: BaseAudioContext
  private readonly out: DynamicsCompressorNode
  private readonly noise: AudioBuffer
  private readonly cylinders: OscillatorNode[]
  private readonly muffler: BiquadFilterNode
  private readonly engine: GainNode
  private readonly intake: { filter: BiquadFilterNode; gain: GainNode }
  private readonly squeal: { filter: BiquadFilterNode; gain: GainNode }[]
  private readonly wind: { filter: BiquadFilterNode; gain: GainNode }
  private readonly gravel: { filter: BiquadFilterNode; gain: GainNode }
  private readonly scrape: { filter: BiquadFilterNode; gain: GainNode }
  private lastCrash = -1

  constructor(ctx: BaseAudioContext) {
    this.ctx = ctx
    // Catches the peaks when a crash lands on top of a screaming engine.
    this.out = new DynamicsCompressorNode(ctx, { threshold: -14, knee: 12, ratio: 6, attack: 0.004, release: 0.18 })
    this.out.connect(ctx.destination)

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate)
    const data = this.noise.getChannelData(0)
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1

    // Two slightly detuned copies of the exhaust note, driven into soft distortion for some growl.
    this.engine = new GainNode(ctx, { gain: 0 })
    this.muffler = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 400, Q: 0.8 })
    const growl = new WaveShaperNode(ctx, { curve: Float32Array.from({ length: 1025 }, (_, i) => Math.tanh((i / 512 - 1) * 2.6)), oversample: '2x' })
    const body = new BiquadFilterNode(ctx, { type: 'peaking', frequency: 150, Q: 0.9, gain: 5 })
    const rumble = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 38 })
    growl.connect(this.muffler).connect(body).connect(rumble).connect(this.engine).connect(this.out)
    this.cylinders = [-5, 6].map((detune, i) => {
      const osc = new OscillatorNode(ctx, { periodicWave: exhaustNote(ctx, i), detune, frequency: IDLE_RPM / 120 })
      osc.connect(new GainNode(ctx, { gain: 0.6 })).connect(growl)
      osc.start()
      return osc
    })

    this.intake = this.hiss('bandpass', 700, 0.9)
    this.wind = this.hiss('lowpass', 400, 0.3)
    this.gravel = this.hiss('lowpass', 260, 0.7)
    this.scrape = this.hiss('bandpass', 1700, 1.2)
    // Rubber sings at a few close pitches at once.
    this.squeal = [1, 1.31, 2.07].map(() => this.hiss('bandpass', 900, 16))
  }

  /** Looping filtered noise, silent until its gain is raised. */
  private hiss(type: BiquadFilterType, frequency: number, Q: number) {
    const source = new AudioBufferSourceNode(this.ctx, { buffer: this.noise, loop: true })
    const filter = new BiquadFilterNode(this.ctx, { type, frequency, Q })
    const gain = new GainNode(this.ctx, { gain: 0 })
    source.connect(filter).connect(gain).connect(this.out)
    source.start(0, Math.random() * 2) // so the layers don't share one pattern
    return { filter, gain }
  }

  /** Glide to a value, since jumping there would click. */
  private ease(param: AudioParam, value: number, seconds = 0.03) {
    param.setTargetAtTime(value, this.ctx.currentTime, seconds)
  }

  update(dt: number, { speed, throttle, slide, offRoad, scraping }: CarSounds) {
    const { gearbox } = this, fast = clamp(speed / 60)
    gearbox.update(dt, speed, throttle)
    const revs = gearbox.rpm / MAX_RPM, load = throttle * (gearbox.shifting > 0 ? 0.15 : 1)

    // Four-stroke engines repeat every two turns.
    for (const osc of this.cylinders) this.ease(osc.frequency, gearbox.rpm / 120, 0.015)
    this.ease(this.muffler.frequency, 260 + 1500 * revs * revs + load * (350 + 1900 * revs))
    this.ease(this.engine.gain, 0.045 + 0.03 * revs + 0.05 * load)
    this.ease(this.intake.filter.frequency, 500 + 1500 * revs)
    this.ease(this.intake.gain.gain, 0.04 * load * revs)

    this.ease(this.wind.filter.frequency, 250 + 900 * fast)
    this.ease(this.wind.gain.gain, 0.13 * fast * fast)
    this.ease(this.gravel.gain.gain, offRoad ? 0.8 * clamp(speed / 25) : 0, 0.05)
    this.ease(this.scrape.gain.gain, scraping ? 0.34 * clamp(speed / 30) : 0, 0.04)

    const grip = slide * clamp((speed - 6) / 14)
    this.squeal.forEach(({ filter, gain }, i) => {
      this.ease(filter.frequency, [1, 1.31, 2.07][i] * (720 + 260 * grip + 120 * fast), 0.08)
      this.ease(gain.gain, [0.9, 0.6, 0.3][i] * grip, 0.06)
    })
  }

  /** Fade everything out, for when there is no car. */
  silence() {
    const looping = [this.engine, ...[this.intake, this.wind, this.gravel, this.scrape, ...this.squeal].map((s) => s.gain)]
    for (const { gain } of looping) this.ease(gain, 0, 0.08)
  }

  /** `impact` is the speed lost against the barrier, in m/s. */
  crash(impact: number) {
    const now = this.ctx.currentTime
    if (now - this.lastCrash < 0.15) return // one hit often lasts several physics steps
    this.lastCrash = now
    const force = clamp(impact / 22) ** 0.7
    // A deep thud, the crunch of bodywork, and a little ringing metal from harder hits.
    this.tone('sine', 120, 38, 0.95 * force, 0.28)
    const crunch = new AudioBufferSourceNode(this.ctx, { buffer: this.noise })
    const filter = new BiquadFilterNode(this.ctx, { type: 'lowpass', frequency: 900 + 3600 * force })
    filter.frequency.setTargetAtTime(300, now, 0.09)
    crunch.connect(filter).connect(this.fade(0.8 * force, 0.32)).connect(this.out)
    crunch.start(now, Math.random() * 1.5, 0.4)
    if (force > 0.4) for (const f of [523, 811, 1370]) this.tone('triangle', f, f * 0.98, 0.09 * force, 0.35)
  }

  /** Countdown beep: the same note for 3, 2, 1, then a longer one an octave up. */
  beep(go: boolean) {
    this.tone('triangle', go ? 1047 : 523, go ? 1047 : 523, 0.4, go ? 0.7 : 0.2)
    this.tone('sine', go ? 2093 : 1047, go ? 2093 : 1047, 0.12, go ? 0.5 : 0.15)
  }

  private tone(type: OscillatorType, from: number, to: number, volume: number, seconds: number) {
    const now = this.ctx.currentTime
    const osc = new OscillatorNode(this.ctx, { type, frequency: from })
    osc.frequency.setValueAtTime(from, now)
    osc.frequency.exponentialRampToValueAtTime(to, now + seconds)
    osc.connect(this.fade(volume, seconds)).connect(this.out)
    osc.start(now)
    osc.stop(now + seconds)
  }

  /** A quick attack, then dying away. */
  private fade(volume: number, seconds: number) {
    const now = this.ctx.currentTime, gain = new GainNode(this.ctx, { gain: 0 })
    gain.gain.setValueAtTime(0, now)
    gain.gain.linearRampToValueAtTime(volume, now + 0.004)
    gain.gain.exponentialRampToValueAtTime(0.0005, now + seconds)
    return gain
  }
}

/** One full cycle of a flat six: six firings, stronger in threes as each side's exhaust adds up, none quite alike. */
function exhaustNote(ctx: BaseAudioContext, variant: number) {
  const size = 97, real = new Float32Array(size), imag = new Float32Array(size)
  for (let n = 1; n < size; n++) {
    const strength = n % 6 === 0 ? (6 / n) ** 0.8 : n % 3 === 0 ? 0.6 * (3 / n) ** 0.7 : 0.1 / n ** 0.35
    const phase = n * n * 1.7 + variant * n * 2.3
    real[n] = strength * Math.cos(phase)
    imag[n] = strength * Math.sin(phase)
  }
  return new PeriodicWave(ctx, { real, imag })
}

/** Runs the audio on the page: waits for the browser to allow it, and stays quiet when muted or in the background. */
export class Sound {
  muted = localStorage.getItem('muted') === '1'
  private ctx?: AudioContext
  private voice?: CarVoice

  constructor() {
    // Browsers only allow sound after a tap or key press, and iPhones can stop it again after a call.
    for (const type of ['pointerup', 'touchend', 'click', 'keydown']) addEventListener(type, () => this.sync(true), true)
    document.addEventListener('visibilitychange', () => this.sync(false))
  }

  toggle() {
    this.muted = !this.muted
    localStorage.setItem('muted', this.muted ? '1' : '0')
    this.sync(true)
  }

  private sync(allowed: boolean) {
    const wanted = !this.muted && !document.hidden
    if (!this.ctx) {
      if (!wanted || !allowed) return
      this.ctx = new AudioContext({ latencyHint: 'interactive' })
      this.voice = new CarVoice(this.ctx)
    }
    if (wanted !== (this.ctx.state === 'running')) (wanted ? this.ctx.resume() : this.ctx.suspend()).catch(() => {})
  }

  /** The voice, but only while it can be heard: sounds started on a paused context would all play at once later. */
  get live() { return this.ctx?.state === 'running' ? this.voice : undefined }
}
