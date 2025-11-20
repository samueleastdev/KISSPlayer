import { SegmentTracker, IBufferManager } from '../types';
import { SegmentRequest } from '../../core/types';
import { AbrController } from '../../core/AbrController';
import { fetchWithTiming } from '../../utils/fetchWithTiming';
import { Logger } from '../../utils/Logger';

export class SimpleIntervalStrategy {
  private interval: ReturnType<typeof setInterval> | null = null;

  private log = new Logger('BufferStrategy', 'lightblue');

  constructor(
    private tracker: SegmentTracker,
    private bufferManager: IBufferManager,
    private video: HTMLVideoElement,
    private abr: AbrController
  ) {}

  start() {
    this.log.info('Starting simple interval strategy');

    this.interval = setInterval(async () => {
      const segs: SegmentRequest[] = this.tracker.getNextSegments(4);
      if (!segs || segs.length === 0) return;

      for (const seg of segs) {
        const { data, bytes, seconds } = await fetchWithTiming(seg.url);
        this.abr.reportDownload(bytes, seconds);
        await this.bufferManager.append(data, seg.type);
      }
    }, 500);
  }

  stop() {
    if (this.interval !== null) {
      clearInterval(this.interval);
      this.interval = null;
      this.log.info('Stopped simple interval strategy');
    }
  }
}
