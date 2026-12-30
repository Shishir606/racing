const SECTORS = 8

/** Counts laps. Sectors must be visited in order, so reversing over the line doesn't count. */
export class LapCounter {
  /** Lap being driven: 0 before the start line is first crossed. */
  count = 0
  /** Time the current lap began, in ms. */
  startedAt = 0
  best = Infinity
  private next = 0

  reset() {
    this.count = this.startedAt = this.next = 0
    this.best = Infinity
  }

  /** Feed in the car's progress around the lap (0 to 1). Returns true when it starts a new lap. */
  update(progress: number, time: number) {
    if (Math.floor(progress * SECTORS) % SECTORS !== this.next) return false
    const crossed = this.next === 0
    this.next = (this.next + 1) % SECTORS
    if (!crossed) return false
    if (this.count > 0) this.best = Math.min(this.best, time - this.startedAt)
    this.count++
    this.startedAt = time
    return true
  }

  /** Laps driven since the start line, negative on the grid behind it. */
  distance(progress: number) {
    const middle = (((this.next + SECTORS - 1) % SECTORS) + 0.5) / SECTORS
    const offset = progress - middle
    return this.count - 1 + middle + offset - Math.round(offset)
  }
}
