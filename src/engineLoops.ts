/**
 * The steady engine recordings in assets/engine.pcm, stored one after another as 16-bit samples.
 * Made from real Porsche 911s by tools/buildEngine.ts, which lists the recordings and their licences.
 */
export interface EngineLoop {
  rpm: number
  /** Engine cycles in the loop. A cycle is two turns of the crank, in which each of the six cylinders fires once. */
  cycles: number
}

export const ENGINE_RATE = 32000
// Every length is different, so the loops never line up into a pattern the ear could catch.
export const ENGINE_LOOPS: EngineLoop[] = [
  { rpm: 1150, cycles: 18 },
  { rpm: 1650, cycles: 22 },
  { rpm: 2250, cycles: 28 },
  { rpm: 3000, cycles: 34 },
  { rpm: 3900, cycles: 42 },
  { rpm: 5000, cycles: 52 },
]

/** Length in samples. */
export const loopLength = ({ rpm, cycles }: EngineLoop) => Math.round((cycles * 120 * ENGINE_RATE) / rpm)
