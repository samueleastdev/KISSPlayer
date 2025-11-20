import { SegmentTracker, IBufferManager } from '../types';
import { SegmentRequest } from '../../core/types';
import { Logger } from '../../utils/Logger';
import { fetchWithTiming } from '../../utils/fetchWithTiming';
import { AbrController } from '../../core/AbrController';

export class LowBufferStrategy {
  private interval: ReturnType<typeof setInterval> | null = null;
  private initialSegments = 4;
  private topUpSegments = 2;
  private minBufferSeconds = 8;

  private log = new Logger('BufferStrategy', 'lightgreen');

  constructor(
    private tracker: SegmentTracker,
    private bufferManager: IBufferManager,
    private video: HTMLVideoElement,
    private abr: AbrController
  ) {}

  start() {
    this.log.info('Starting strategy');
    this.loadInitialSegments();

    this.interval = setInterval(async () => {
      const buffer = this.getBufferSeconds();
      this.log.info('Buffer seconds', buffer);

      if (buffer < this.minBufferSeconds) {
        this.log.info('Buffer low, topping up');
        await this.topUp();
      }
    }, 500);
  }

  stop() {
    if (this.interval !== null) {
      clearInterval(this.interval);
      this.interval = null;
      this.log.info('Stopped strategy');
    }
  }

  private async loadInitialSegments() {
    this.log.info('Loading initial segments:', this.initialSegments);
    const segs = this.tracker.getNextSegments(this.initialSegments);
    await this.appendList(segs);
  }

  private async topUp() {
    this.log.info('Fetching top up segments:', this.topUpSegments);
    const segs = this.tracker.getNextSegments(this.topUpSegments);
    await this.appendList(segs);
  }

  private async appendList(segs: SegmentRequest[]) {
    for (const seg of segs) {
      const { data, bytes, seconds } = await fetchWithTiming(seg.url);

      this.abr.reportDownload(bytes, seconds);

      await this.bufferManager.append(data, seg.type);
    }
  }

  private getBufferSeconds(): number {
    if (this.video.buffered.length === 0) return 0;
    return this.video.buffered.end(0) - this.video.currentTime;
  }
}
