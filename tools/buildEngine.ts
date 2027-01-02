/**
 * Turns recordings of real Porsche 911s into the engine loops the game plays:
 *
 *   node tools/buildEngine.ts path/to/folder
 *
 * The folder needs these three, as WAV files (on a Mac: afconvert -f WAVE -d LEF32 in.ogg out.wav):
 * - porsche001.wav and porsche002.wav, a 1989 911 Turbo recorded behind its exhaust, by djbono, Sampling Plus 1.0:
 *   https://freesound.org/people/djbono/sounds/18773/ and https://freesound.org/people/djbono/sounds/18774/
 * - porsche_mp3.wav, a 911 idling, by mmplisskin, CC0: https://freesound.org/people/mmplisskin/sounds/90404/
 *
 * In the recordings the revs never hold still. So this works out where every turn of the engine falls, evens out the
 * speed, averages many turns at the same revs to remove the noise, and makes a loop that holds steady.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ENGINE_LOOPS, ENGINE_RATE, loopLength } from '../src/engineLoops.ts'

const folder = process.argv[2]
if (!folder) throw new Error('Usage: node tools/buildEngine.ts path/to/folder')
const OUT = join(import.meta.dirname, '../src/assets/engine.pcm')

/** Samples per engine cycle (two turns of the crank, in which each cylinder fires once) once the speed is evened out. */
const PER_CYCLE = 4096

/** Roughly how the revs move in each recording, as [seconds, rpm]. The exact position is then found from the sound. */
const TAKES = {
  porsche002: [[0, 1400], [0.07, 1476], [0.17, 1631], [0.32, 1801], [0.52, 2050], [0.72, 2333], [0.87, 2477], [1.02, 2791], [1.22, 3240], [1.42, 3579], [1.62, 3954], [1.82, 4455], [1.97, 4873], [2.12, 5224], [2.25, 5390], [2.42, 5250]],
  porsche001: [[0, 1180], [0.17, 1310], [0.32, 1552], [0.52, 1893], [0.72, 2176], [0.92, 2428], [1.12, 2656], [1.32, 2847], [1.52, 3022], [1.72, 3273], [1.92, 3544], [2.12, 3800], [2.32, 4156], [2.52, 4545], [2.72, 4921], [2.91, 5000]],
  porsche_mp3: [[2.6, 1180], [2.72, 1150], [2.97, 1215], [3.22, 1186], [3.47, 1151], [3.67, 1120], [3.82, 1129], [3.97, 1222]],
} satisfies Record<string, number[][]>
type Take = keyof typeof TAKES

interface Even { /** The sound with every engine cycle stretched to PER_CYCLE samples. */ data: Float32Array; /** Revs in each cycle. */ rpm: number[] }

function readWav(path: string) {
  const file = readFileSync(path)
  let channels = 0, rate = 0, bits = 0
  for (let at = 12; at < file.length;) {
    const id = file.toString('latin1', at, at + 4), size = file.readUInt32LE(at + 4), body = at + 8
    if (id === 'fmt ') { channels = file.readUInt16LE(body + 2); rate = file.readUInt32LE(body + 4); bits = file.readUInt16LE(body + 14) }
    if (id === 'data') {
      const width = bits / 8, out = new Float32Array(Math.floor(size / width / channels))
      for (let i = 0; i < out.length * channels; i++) {
        const p = body + i * width
        out[Math.floor(i / channels)] += (bits === 32 ? file.readFloatLE(p) : file.readInt16LE(p) / 32768) / channels
      }
      return { data: out, rate }
    }
    at = body + size + (size & 1)
  }
  throw new Error(`${path} has no sound in it`)
}

/** Smooth interpolation between samples (Catmull-Rom). */
function at(data: Float32Array, x: number) {
  const i = Math.floor(x), t = x - i
  const a = data[i - 1] ?? 0, b = data[i] ?? 0, c = data[i + 1] ?? 0, d = data[i + 2] ?? 0
  return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))
}

function evenOut(take: Take): Even {
  const { data, rate } = readWav(join(folder, `${take}.wav`)), points = TAKES[take]
  const from = Math.round(points[0][0] * rate), to = Math.min(data.length, Math.round(points.at(-1)![0] * rate))
  // Engine cycles completed by each moment, first going by the rough revs alone.
  const turned = new Float64Array(to - from)
  for (let i = 1, p = 0; i < turned.length; i++) {
    const t = (from + i) / rate
    while (p < points.length - 2 && t > points[p + 1][0]) p++
    const [[t0, r0], [t1, r1]] = [points[p], points[p + 1]]
    turned[i] = turned[i - 1] + (r0 + ((r1 - r0) * (t - t0)) / (t1 - t0)) / 120 / rate
  }
  // Then follow the drift of a strong harmonic against that guess: half the firing rate, or the firing rate at idle.
  const order = take === 'porsche_mp3' ? 6 : 3
  for (let pass = 0; pass < 3; pass++) {
    const re = new Float64Array(turned.length + 1), im = new Float64Array(turned.length + 1)
    for (let i = 0; i < turned.length; i++) {
      const angle = 2 * Math.PI * order * turned[i]
      re[i + 1] = re[i] + data[from + i] * Math.cos(angle)
      im[i + 1] = im[i] - data[from + i] * Math.sin(angle)
    }
    const drift = new Float64Array(turned.length)
    let last = 0
    for (let i = 0, a = 0, b = 0; i < turned.length; i++) {
      // Whole cycles on both sides, so the other harmonics cancel out.
      const half = pass === 0 ? 1 : 1.5, middle = Math.min(Math.max(turned[i], half), turned.at(-1)! - half)
      while (turned[a] < middle - half) a++
      while (b < turned.length - 1 && turned[b] < middle + half) b++
      const now = Math.atan2(im[b] - im[a], re[b] - re[a]) / (2 * Math.PI)
      last = i ? last + (now - last - Math.round(now - last)) : now
      drift[i] = last / order
    }
    for (let i = 0; i < turned.length; i++) turned[i] += drift[i]
  }
  const first = Math.ceil(turned[0]), cycles = Math.floor(turned.at(-1)!) - first
  const even = new Float32Array(cycles * PER_CYCLE), starts: number[] = []
  for (let n = 0, i = 0; n < even.length; n++) {
    const want = first + n / PER_CYCLE
    while (turned[i + 1] < want) i++
    const where = from + i + (want - turned[i]) / (turned[i + 1] - turned[i])
    if (n % PER_CYCLE === 0) starts.push(where)
    even[n] = at(data, where)
  }
  starts.push(from + turned.length - 1)
  return { data: even, rpm: Array.from({ length: cycles - 1 }, (_, c) => (120 * rate) / (starts[c + 1] - starts[c])) }
}

/** The typical cycle over a range of revs, which shows how the cylinders differ. */
function typical({ data, rpm }: Even, low: number, high: number) {
  const sum = new Float32Array(PER_CYCLE)
  rpm.forEach((r, c) => { if (r > low && r < high) for (let i = 0; i < PER_CYCLE; i++) sum[i] += data[c * PER_CYCLE + i] })
  return sum
}

/** Move `take` so its cylinders fire in step with `reference`, and return how well they match, from -1 to 1. */
function align(take: Even, reference: Even, low: number, high: number) {
  const a = typical(reference, low, high), b = typical(take, low, high), size = (x: Float32Array) => Math.hypot(...x)
  let best = -Infinity, shift = 0
  for (let s = 0; s < PER_CYCLE; s += 8) {
    let match = 0
    for (let i = 0; i < PER_CYCLE; i += 2) match += a[i] * b[(i + s) % PER_CYCLE]
    if (match > best) { best = match; shift = s }
  }
  take.data = take.data.subarray(shift)
  take.rpm = take.rpm.slice(0, -1)
  return (2 * best) / (size(a) * size(b))
}

const rms = (x: Float32Array) => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length)

// The same shuffle every time, so the result only changes when the recipe does.
let seed = 930
const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647 }

const turbo = evenOut('porsche002'), turbo2 = evenOut('porsche001'), idle = evenOut('porsche_mp3')
console.log('second take matches the first:', align(turbo2, turbo, 2200, 4200).toFixed(2))
console.log('idle matches the turbo:', align(idle, turbo, 0, 1750).toFixed(2))

/** Hiss, rattle and street noise left in, compared with the recordings. None at all sounds like a synthesiser. */
const NOISE = 0.2
/** Harmonics of the engine cycle to look for. The sixth is the firing rate. */
const HARMONICS = 160
const COS = Float64Array.from({ length: PER_CYCLE }, (_, i) => Math.cos((2 * Math.PI * i) / PER_CYCLE))

const loops = ENGINE_LOOPS.map(({ rpm, cycles }, index) => {
  const takes = index === 0 ? [idle] : [turbo, turbo2]
  const pool = takes.flatMap(({ data, rpm: revs }) => revs.flatMap((r, c) => {
    const start = c * PER_CYCLE, off = Math.abs(r / rpm - 1)
    if (c < 1 || c + 2 > revs.length || off > 0.13) return []
    return [{ data, start, gain: 0.1 / rms(data.subarray(start, start + PER_CYCLE)), // The first take is noisier and overloads the microphone in places, so it only helps out.
      weight: Math.exp(-((off / 0.06) ** 2)) * (data === turbo2.data ? 0.15 : 1) }]
  }))
  const FADE = PER_CYCLE / 2
  /** Add one cycle to a loop, overlapping its neighbours so there is no join to hear. */
  const lay = (loop: Float32Array, { data, start, gain }: (typeof pool)[number], at: number, weight: number) => {
    for (let i = -FADE / 2; i < PER_CYCLE + FADE / 2; i++) {
      const edge = Math.min(1, Math.min(i + FADE / 2, PER_CYCLE + FADE / 2 - i) / FADE)
      loop[(at + i + loop.length) % loop.length] += weight * gain * (0.5 - 0.5 * Math.cos(Math.PI * edge)) * (data[start + i] ?? 0)
    }
  }
  // The engine repeats itself every cycle and noise doesn't. So for each harmonic, average it over many cycles,
  // and keep it only as far as the cycles agree with each other.
  const clean = new Float32Array(PER_CYCLE), total = pool.reduce((sum, p) => sum + p.weight, 0)
  const single = pool.map((cycle) => { const one = new Float32Array(PER_CYCLE); lay(one, cycle, 0, 1); return one })
  const effective = total ** 2 / pool.reduce((sum, p) => sum + p.weight ** 2, 0)
  for (let k = 2; k <= HARMONICS; k++) {
    const parts = single.map((one) => {
      let re = 0, im = 0
      for (let i = 0; i < PER_CYCLE; i++) { const t = (i * k) % PER_CYCLE; re += one[i] * COS[t]; im += one[i] * COS[(t + PER_CYCLE / 4) % PER_CYCLE] }
      return [re * 2 / PER_CYCLE, im * 2 / PER_CYCLE]
    })
    const mean = [0, 1].map((n) => parts.reduce((sum, p, j) => sum + p[n] * pool[j].weight, 0) / total)
    const spread = parts.reduce((sum, p, j) => sum + ((p[0] - mean[0]) ** 2 + (p[1] - mean[1]) ** 2) * pool[j].weight, 0) / total
    const keep = Math.max(0, 1 - (1.5 * spread) / (effective - 1) / (mean[0] ** 2 + mean[1] ** 2))
    for (let i = 0; i < PER_CYCLE; i++) { const t = (i * k) % PER_CYCLE; clean[i] += keep * (mean[0] * COS[t] + mean[1] * COS[(t + PER_CYCLE / 4) % PER_CYCLE]) }
  }

  // Around it, play the real cycles in a shuffled order, mostly turned down to the clean note, for some natural variety.
  const length = cycles * PER_CYCLE, loop = new Float32Array(length)
  let queue: typeof pool = []
  for (let c = 0; c < cycles; c++) {
    if (!queue.length) queue = pool.filter((p) => p.data !== turbo2.data).map((p) => ({ p, k: random() })).sort((x, y) => x.k - y.k).map(({ p }) => p)
    lay(loop, queue.pop()!, c * PER_CYCLE, NOISE)
  }
  for (let i = 0; i < length; i++) loop[i] += (1 - NOISE) * clean[i % PER_CYCLE]

  // Back from evenly turned to evenly timed, at exactly these revs, averaging so no harsh tones fold in.
  const out = new Float32Array(loopLength({ rpm, cycles })), step = length / out.length
  for (let n = 0; n < out.length; n++) {
    let sum = 0, weights = 0
    for (let k = Math.ceil((n - 8) * step); k <= (n + 8) * step; k++) {
      const x = k / step - n, w = (0.5 + 0.5 * Math.cos((Math.PI * x) / 8)) * (x === 0 ? 1 : Math.sin(Math.PI * x * 0.94) / (Math.PI * x * 0.94))
      sum += w * loop[(k + length) % length]
      weights += w
    }
    out[n] = sum / weights
  }
  const level = 0.16 / rms(out)
  let peak = 0
  for (let n = 0; n < out.length; n++) { out[n] *= level; peak = Math.max(peak, Math.abs(out[n])) }
  console.log(`${rpm} rpm: ${pool.length} cycles, ${(out.length / ENGINE_RATE).toFixed(2)} s, peak ${peak.toFixed(2)}`)
  return out
})

const pcm = Int16Array.from(loops.flatMap((loop) => [...loop]), (v) => Math.round(Math.max(-1, Math.min(1, v)) * 32767))
writeFileSync(OUT, new Uint8Array(pcm.buffer))
console.log(`${OUT}: ${Math.round(pcm.byteLength / 1024)} KB`)
