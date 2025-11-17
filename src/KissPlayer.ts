import { ManifestParser } from './core/ManifestParser';
import { AdaptationSetManager } from './core/AdaptationSetManager';
import { VodSegmentTracker } from './core/VodSegmentTracker';
import { LiveSegmentTracker } from './core/LiveSegmentTracker';
import { MediaSourceController } from './core/MediaSourceController';
import { BufferManager } from './core/BufferManager';
import { AbrController } from './core/AbrController';

export class KissPlayer {
  private parser = new ManifestParser();
  private tracker: VodSegmentTracker | LiveSegmentTracker | null = null;
  private bufferManager: BufferManager;
  private mse: MediaSourceController;
  private abr: AbrController;
  private baseUrl = '';
  private isLive = false;

  constructor(private video: HTMLVideoElement) {
    this.mse = new MediaSourceController(video);
    this.bufferManager = new BufferManager(video);
    this.abr = new AbrController();
  }

  async load(manifestUrl: string) {
    console.log('[INFO] Load', manifestUrl);

    const mpd = await this.parser.fetch(manifestUrl);
    this.baseUrl = manifestUrl.substring(0, manifestUrl.lastIndexOf('/') + 1);
    this.isLive = mpd.type === 'dynamic';

    const sets = new AdaptationSetManager(mpd);
    const audio = sets.getAudio();
    const video = sets.getVideo();

    const lowestVideo = sets.selectLowestBitrateVideo();

    this.tracker = this.isLive
      ? new LiveSegmentTracker(lowestVideo, audio, this.baseUrl)
      : new VodSegmentTracker(lowestVideo, audio, this.baseUrl);

    this.mse.create(async (mediaSource) => {
      this.bufferManager.init(mediaSource, lowestVideo.codecs, audio.codecs);

      await this.loadInit();
      await this.loadStartupSegments();

      this.video.play();

      if (this.isLive) {
        this.startLivePolling();
      } else {
        this.startVodPolling();
      }
      this.startAbrMonitor();
    });
  }

  private async loadInit() {
    if (!this.tracker) return;

    const initList = this.tracker.getInitSegments();

    for (const seg of initList) {
      const data = await fetch(seg.url).then((r) => r.arrayBuffer());
      await this.bufferManager.append(data, seg.type);
    }
  }

  private async loadStartupSegments() {
    if (!this.tracker) return;

    const segs = this.isLive ? this.tracker.getNextSegments() : this.tracker.getNextSegments(4);

    for (const seg of segs) {
      const data = await fetch(seg.url).then((r) => r.arrayBuffer());
      await this.bufferManager.append(data, seg.type);
    }
  }

  private startVodPolling() {
    setInterval(async () => {
      if (!this.tracker || this.isLive) return;

      const segs = this.tracker.getNextSegments(4);
      if (segs.length === 0) return;

      for (const seg of segs) {
        const data = await fetch(seg.url).then((r) => r.arrayBuffer());
        await this.bufferManager.append(data, seg.type);
      }
    }, 500);
  }

  private startLivePolling() {
    setInterval(async () => {
      if (!this.tracker) return;

      const segs = this.tracker.getNextSegments();

      for (const seg of segs) {
        const data = await fetch(seg.url).then((r) => r.arrayBuffer());
        await this.bufferManager.append(data, seg.type);
      }
    }, 3000);
  }

  private startAbrMonitor() {
    setInterval(async () => {
      const buffer = this.video.buffered.length
        ? this.video.buffered.end(0) - this.video.currentTime
        : 0;

      if (buffer < 3 && this.tracker) {
        console.log('[ABR] Buffer low => switching to lowest bitrate');
        this.tracker.forceLowest();
      }
    }, 1000);
  }
}

(window as any).KissPlayer = KissPlayer;
