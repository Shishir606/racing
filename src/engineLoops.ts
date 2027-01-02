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
  { rpm: 1150, cycles: 11 },
  { rpm: 1700, cycles: 16 },
  { rpm: 2050, cycles: 19 },
  { rpm: 2450, cycles: 22 },
  { rpm: 2950, cycles: 27 },
  { rpm: 3550, cycles: 32 },
  { rpm: 4250, cycles: 39 },
  { rpm: 5050, cycles: 46 },
]

/** Length in samples. */
export const loopLength = ({ rpm, cycles }: EngineLoop) => Math.round((cycles * 120 * ENGINE_RATE) / rpm)
