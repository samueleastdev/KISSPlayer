export class ThroughputEstimator {
  private estimate = 0;
  private readonly alpha = 0.75;

  report(bytes: number, seconds: number) {
    if (seconds <= 0) return;

    const bandwidth = bytes / seconds;

    if (this.estimate === 0) {
      this.estimate = bandwidth;
    } else {
      this.estimate = this.alpha * bandwidth + (1 - this.alpha) * this.estimate;
    }
  }

  getEstimate(): number {
    return this.estimate;
  }
}
