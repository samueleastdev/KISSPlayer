import { ManifestParser } from './core/ManifestParser';
import { AdaptationSetManager } from './core/AdaptationSetManager';
import { VodSegmentTracker } from './core/VodSegmentTracker';
import { LiveSegmentTracker } from './core/LiveSegmentTracker';
import { MediaSourceController } from './core/MediaSourceController';
import { BufferManager } from './buffer/BufferManager';
import { AbrController } from './core/AbrController';

import { KissPlayerOptions } from './core/KissPlayerOptions';
import { BufferStrategies } from './buffer/strategies';
import { SegmentTracker } from './buffer/types';
import { Logger } from './utils/Logger';

export class KissPlayer {
  private parser = new ManifestParser();
  private tracker: VodSegmentTracker | LiveSegmentTracker | null = null;
  private bufferManager: BufferManager;
  private mse: MediaSourceController;
  private abr: AbrController;
  private bufferStrategy: any = null;

  private baseUrl = '';
  private isLive = false;

  private videoReps: any[] = [];
  private currentVideoRep: any = null;

  constructor(
    private video: HTMLVideoElement,
    private options: KissPlayerOptions = {}
  ) {
    if (options.logLevel) {
      Logger.setGlobalLevel(options.logLevel);
    }

    this.mse = new MediaSourceController(video);
    this.bufferManager = new BufferManager(video);
    this.abr = new AbrController();

    this.video.addEventListener('seeking', () => this.onSeek());
  }

  async load(manifestUrl: string) {
    console.log('[INFO] Load', manifestUrl);

    const mpd = await this.parser.fetch(manifestUrl);
    this.baseUrl = manifestUrl.substring(0, manifestUrl.lastIndexOf('/') + 1);
    this.isLive = mpd.type === 'dynamic';

    const sets = new AdaptationSetManager(mpd);

    const audio = sets.getAudio();
    const videoReps = sets.getAllVideoReps();

    this.videoReps = videoReps;

    const lowestVideo = sets.selectLowestBitrateVideo();
    this.currentVideoRep = lowestVideo;

    this.tracker = this.isLive
      ? new LiveSegmentTracker(lowestVideo, audio, this.baseUrl)
      : new VodSegmentTracker(lowestVideo, audio, this.baseUrl);

    this.mse.create(async (mediaSource) => {
      this.bufferManager.init(mediaSource, lowestVideo.codecs, audio.codecs);

      await this.loadInit();
      await this.loadStartupSegments();

      this.video.play();

      this.startBufferStrategy();
      this.startAbrMonitor();
    });
  }

  private startBufferStrategy() {
    const name = this.isLive
      ? this.options.bufferStrategy?.live || 'interval'
      : this.options.bufferStrategy?.vod || 'interval';

    const strategyKey = name as keyof typeof BufferStrategies;
    const StrategyClass = BufferStrategies[strategyKey];

    this.bufferStrategy = new StrategyClass(
      this.tracker as SegmentTracker,
      this.bufferManager,
      this.video,
      this.abr
    );

    this.bufferStrategy.start();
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

  private startAbrMonitor() {
    setInterval(() => {
      if (!this.tracker) return;

      const reps = this.videoReps;
      const current = this.currentVideoRep;

      const { rep, reason } = this.abr.chooseRepresentation(reps, current);

      if (rep.id !== current.id) {
        console.log('[ABR] switching:', reason, rep.bandwidth);

        this.tracker.switchTo(rep);
        this.currentVideoRep = rep;
      }
    }, 1000);
  }

  private async onSeek() {
    if (!this.tracker) return;

    if (this.bufferStrategy?.stop) {
      this.bufferStrategy.stop();
    }

    await this.bufferManager.clearAll();

    const t = this.video.currentTime;
    console.log('[Player] Seek time:', t);

    if ((this.tracker as any).resetTo) {
      (this.tracker as any).resetTo(t);
    }

    if (this.bufferStrategy?.start) {
      this.bufferStrategy.start();
    }
  }
}

(window as any).KissPlayer = { KissPlayer };
