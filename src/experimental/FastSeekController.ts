import { Logger } from '../utils/Logger';
import { Representation } from '../core/types';
import { VodSegmentTracker } from '../core/VodSegmentTracker';
import { LiveSegmentTracker } from '../core/LiveSegmentTracker';
import { BufferManager } from '../buffer/BufferManager';
import { PlayerStateManager } from '../core/PlayerStateManager';

export class FastSeekController {
  private log = new Logger('FastSeek', 'magenta');

  private lastFastSeek = 0;
  private FAST_SEEK_COOLDOWN = 120;

  private onSeekingBound: any = null;

  constructor(
    private video: HTMLVideoElement,
    private tracker: VodSegmentTracker | LiveSegmentTracker,
    private bufferManager: BufferManager,
    private state: PlayerStateManager,
    private videoReps: Representation[]
  ) {
    // Build one bound method so we can remove it later
    this.onSeekingBound = this.onSeeking.bind(this);

    // Attach event listeners automatically
    this.video.addEventListener('seeking', this.onSeekingBound);
  }

  /**
   * Remove all events when cleaning up.
   */
  public destroy() {
    this.video.removeEventListener('seeking', this.onSeekingBound);
  }

  /**
   * Internal handler for the video seeking event.
   */
  private async onSeeking() {
    const target = this.video.currentTime;
    this.log.info('[FAST SEEK] User scrubbing target=', target);
    await this.onUserSeek(target);
  }

  /**
   * Public entry: user scrubs.
   */
  public async onUserSeek(targetTime: number) {
    const now = performance.now();
    if (now - this.lastFastSeek < this.FAST_SEEK_COOLDOWN) {
      return;
    }

    this.lastFastSeek = now;
    await this.fastSeek(targetTime);
  }

  /**
   * Full fast seek pipeline.
   */
  private async fastSeek(time: number) {
    this.log.info('[FAST SEEK] Activated', time);

    // Stop loading and ABR
    this.state.stop();

    // Switch to lowest rep for fastest fetch
    const lowest = this.videoReps[0];
    this.tracker.switchTo(lowest);

    // Move tracker to target time
    this.tracker.updateSegmentPositionsFromTime(time);

    // Clear MSE buffers
    await this.bufferManager.clearMedia();

    // Reload init segments
    for (const seg of this.tracker.getInitSegments()) {
      const data = await fetch(seg.url).then((r) => r.arrayBuffer());
      await this.bufferManager.append(data, seg.type);
    }

    // Load next audio + video pair
    const pending = this.tracker.getPendingPair();
    if (pending.length === 0) {
      this.log.warn('[FAST SEEK] No segment found at', time);
      return;
    }

    for (const seg of pending) {
      const data = await fetch(seg.url).then((r) => r.arrayBuffer());
      await this.bufferManager.append(data, seg.type);
    }

    // Finally move playhead
    this.video.currentTime = time;

    this.log.info('[FAST SEEK] Completed', time);
  }
}
