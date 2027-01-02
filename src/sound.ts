import { ENGINE_LOOPS, ENGINE_RATE, loopLength } from './engineLoops.ts'

// The engine is recordings of real 911s, sped up or slowed down slightly to match the revs. The rest is synthesised.

const IDLE_RPM = 950
const MAX_RPM = 7000
/** Speed in m/s at which each gear reaches the red line: four long gears, like the real car. The car drives the same in all of them: gears are only heard. */
const GEARS = [19, 33, 48, 66]
const SHIFT_TIME = 0.2

const clamp = (v: number) => Math.min(1, Math.max(0, v))

/** Turns the car's speed into believable engine revs. */
export class Gearbox {
  gear = 0
  rpm = IDLE_RPM
  /** Seconds left of the current gear change, when the power is briefly cut. */
  shifting = 0
  /** Turbo pressure, 0 to 1. It lags behind the throttle and needs revs to build. */
  boost = 0

  update(dt: number, speed: number, throttle: number) {
    const before = this.gear
    while (this.gear < GEARS.length - 1 && speed > GEARS[this.gear] * 0.95) this.gear++
    // Change down well below the speed for changing up, so it never hunts between two gears.
    while (this.gear > 0 && speed < GEARS[this.gear - 1] * 0.72) this.gear--
    this.shifting = this.gear === before ? Math.max(0, this.shifting - dt) : SHIFT_TIME
    // The clutch slips when pulling away, which also lets drivers rev on the grid.
    const free = 2600 + 2000 * (1 - clamp(speed / 8))
    const target = Math.min(MAX_RPM, Math.max(IDLE_RPM + (free - IDLE_RPM) * throttle, (speed / GEARS[this.gear]) * MAX_RPM))
    // The engine is heavy, so its revs take time to rise and fall. The wheels can force it along faster.
    const moving = speed > 1, most = dt * (target > this.rpm ? (moving ? 12000 : 5500) : moving ? 14000 : 3200)
    const change = (target - this.rpm) * (1 - Math.exp(-14 * dt))
    this.rpm += Math.min(most, Math.max(-most, change))

    const pressure = throttle * clamp((this.rpm - 2000) / 2500)
    this.boost += (pressure - this.boost) * (1 - Math.exp((pressure > this.boost ? -2.2 : -7) * dt))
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

/** The car's sounds, built on any audio context so they can also be rendered offline. */
export class CarVoice {
  private readonly gearbox = new Gearbox()
  private readonly ctx: BaseAudioContext
  private readonly out: DynamicsCompressorNode
  private readonly noise: AudioBuffer
  private readonly drive: GainNode
  private readonly engine: GainNode
  private readonly muffler: BiquadFilterNode
  private readonly bite: BiquadFilterNode
  private loops: { rpm: number; sources: AudioBufferSourceNode[]; gain: GainNode }[] = []
  private readonly turbo: { filter: BiquadFilterNode; gain: GainNode }
  private readonly squeal: { filter: BiquadFilterNode; gain: GainNode }[]
  private readonly wind: { filter: BiquadFilterNode; gain: GainNode }
  private readonly gravel: { filter: BiquadFilterNode; gain: GainNode }
  private readonly scrape: { filter: BiquadFilterNode; gain: GainNode }
  private lastCrash = -1

  constructor(ctx: BaseAudioContext) {
    this.ctx = ctx
    // Catches the peaks when a crash lands on top of a screaming engine. The engine alone stays below it, as being
    // squashed would make it sound rough.
    this.out = new DynamicsCompressorNode(ctx, { threshold: -7, knee: 4, ratio: 12, attack: 0.002, release: 0.2 })
    this.out.connect(ctx.destination)

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate)
    const data = this.noise.getChannelData(0)
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1

    // Off the throttle the exhaust is softer and duller. With the power on it opens up.
    this.engine = new GainNode(ctx, { gain: 0 })
    this.muffler = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 1500, Q: 0.5 })
    this.bite = new BiquadFilterNode(ctx, { type: 'peaking', frequency: 1000, Q: 0.45, gain: 0 })
    // The microphone sat right behind the exhaust, which exaggerates the bass. Phones and laptops can't play that anyway.
    const distance = new BiquadFilterNode(ctx, { type: 'lowshelf', frequency: 190, gain: -6 })
    // Pushing the clean recording a little hard adds the rasp of full throttle without adding any hiss.
    this.drive = new GainNode(ctx, { gain: 1 })
    const rasp = new WaveShaperNode(ctx, { curve: Float32Array.from({ length: 2049 }, (_, i) => { const x = (i / 1024 - 1) * 2; return (Math.tanh(x + 0.25) - Math.tanh(0.25)) / 2 }), oversample: '4x' })
    const noOffset = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 30 })
    this.drive.connect(rasp).connect(noOffset).connect(this.muffler)
    this.muffler.connect(distance).connect(this.bite).connect(this.engine).connect(this.out)

    this.turbo = this.hiss('bandpass', 5000, 5)
    this.wind = this.hiss('lowpass', 400, 0.3)
    this.gravel = this.hiss('lowpass', 260, 0.7)
    this.scrape = this.hiss('bandpass', 1700, 1.2)
    // Rubber sings at a few close pitches at once.
    this.squeal = [1, 1.31, 2.07].map(() => this.hiss('bandpass', 900, 16))
  }

  /** Start the engine, given the contents of assets/engine.pcm. Until then everything else can still be heard. */
  startEngine(recordings: ArrayBuffer) {
    const all = new Int16Array(recordings), start = this.ctx.currentTime + 0.05
    let from = 0
    this.loops = ENGINE_LOOPS.map((loop) => {
      const length = loopLength(loop), buffer = this.ctx.createBuffer(1, length, ENGINE_RATE)
      buffer.getChannelData(0).set(Float32Array.from(all.subarray(from, from + length), (v) => v / 32768))
      from += length
      // The exact revs after rounding to whole samples. Even a tiny error would let the loops slip out of step.
      const rpm = (loop.cycles * 120 * ENGINE_RATE) / length
      const gain = new GainNode(this.ctx, { gain: 0 })
      gain.connect(this.drive)
      // Each side plays a different part of the loop, always the same cylinder at the same moment, for width.
      const sources = [-0.45, 0.45].map((pan, i) => {
        const source = new AudioBufferSourceNode(this.ctx, { buffer, loop: true, playbackRate: this.gearbox.rpm / rpm })
        source.connect(new StereoPannerNode(this.ctx, { pan })).connect(gain)
        source.start(start, (i * 9 * 120) / rpm)
        return source
      })
      return { rpm, sources, gain }
    })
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
    const { rpm, boost } = gearbox, revs = rpm / MAX_RPM
    const load = throttle * (gearbox.shifting > 0 ? 0.1 : 1)

    this.loops.forEach((loop, i) => {
      // All loops change speed together, so they stay in step and can be blended without cancelling out.
      for (const { playbackRate } of loop.sources) this.ease(playbackRate, rpm / loop.rpm, 0.02)
      const below = this.loops[i - 1]?.rpm, above = this.loops[i + 1]?.rpm
      const share = rpm < loop.rpm
        ? below ? clamp(Math.log(rpm / below) / Math.log(loop.rpm / below)) : 1
        : above ? clamp(Math.log(above / rpm) / Math.log(above / loop.rpm)) : 1
      this.ease(loop.gain.gain, share ** 0.7, 0.02)
    })
    this.ease(this.muffler.frequency, 900 + 1200 * revs + load * (3000 + 5000 * revs), 0.05)
    const push = 1 + load * (0.8 + 0.7 * boost)
    this.ease(this.drive.gain, push, 0.05)
    this.ease(this.bite.gain, 3 + load * (3 + 3 * boost), 0.05)
    this.ease(this.engine.gain, (0.42 + 0.16 * revs + load * (0.28 + 0.26 * revs + 0.12 * boost)) / push, 0.04)
    // The turbo's faint breathy whistle, which climbs as it spins up.
    this.ease(this.turbo.filter.frequency, 2800 + 4200 * boost, 0.05)
    this.ease(this.turbo.gain.gain, 0.01 * boost * boost, 0.05)

    this.ease(this.wind.filter.frequency, 250 + 900 * fast)
    this.ease(this.wind.gain.gain, 0.07 * fast * fast)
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
    const looping = [this.engine, ...[this.turbo, this.wind, this.gravel, this.scrape, ...this.squeal].map((s) => s.gain)]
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

/** Runs the audio on the page: waits for the browser to allow it, and stays quiet when muted or in the background. */
export class Sound {
  muted = localStorage.getItem('muted') === '1'
  private ctx?: AudioContext
  private voice?: CarVoice
  private recordings?: ArrayBuffer

  /** `engineUrl` is where to find assets/engine.pcm. */
  constructor(engineUrl: string) {
    this.load(engineUrl).catch((error) => console.warn('No engine sound:', error))
    // Browsers only allow sound after a tap or key press, and iPhones can stop it again after a call.
    for (const type of ['pointerup', 'touchend', 'click', 'keydown']) addEventListener(type, () => this.sync(true), true)
    document.addEventListener('visibilitychange', () => this.sync(false))
  }

  private async load(url: string) {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${response.status} for ${url}`)
    this.recordings = await response.arrayBuffer()
    this.voice?.startEngine(this.recordings)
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
      if (this.recordings) this.voice.startEngine(this.recordings)
    }
    if (wanted !== (this.ctx.state === 'running')) (wanted ? this.ctx.resume() : this.ctx.suspend()).catch(() => {})
  }

  /** The voice, but only while it can be heard: sounds started on a paused context would all play at once later. */
  get live() { return this.ctx?.state === 'running' ? this.voice : undefined }
}
