import { ManifestParser } from './core/ManifestParser';
import { AdaptationSetManager } from './core/AdaptationSetManager';
import { VodSegmentTracker } from './core/VodSegmentTracker';
import { LiveSegmentTracker } from './core/LiveSegmentTracker';
import { MediaSourceController } from './core/MediaSourceController';
import { BufferManager } from './buffer/BufferManager';
import { AbrEngine } from './core/AbrEngine';

import { KissPlayerOptions } from './core/KissPlayerOptions';
import { Logger } from './utils/Logger';
import { EventEmitter } from './core/EventEmitter';
import { BufferMonitor } from './core/BufferMonitor';
import { SegmentLoader } from './core/SegmentLoader';
import { Representation } from './core/types';
import { PlayerStateManager } from './core/PlayerStateManager';
import { DRMController } from './core/DRMController';
import { RepresentationSwitchController } from './core/RepresentationSwitchController';
import { FastSeekController } from './experimental/FastSeekController';
import { ErrorCategory, KissPlayerError } from './core/KissPlayerError';

export class KissPlayer extends EventEmitter {
    private parser = new ManifestParser();
    private sets = new AdaptationSetManager();
    private state = new PlayerStateManager(this.video);
    private log = new Logger('Player', 'green');

    private mse: MediaSourceController;
    private tracker: VodSegmentTracker | LiveSegmentTracker | null = null;
    private bufferManager: BufferManager;
    private drm: DRMController | null = null;

    private abr!: AbrEngine;
    private bufferMonitor: BufferMonitor | null = null;
    private segmentLoader: SegmentLoader | null = null;
    private switcher: RepresentationSwitchController | null = null;

    private videoReps: Representation[] = [];
    private audioRep!: Representation;
    private currentVideoRep!: Representation;

    private baseUrl = '';
    private manifestUrl = '';
    private manifest;
    private isLive = false;

    private refreshTimer: any = null;
    private minimumUpdatePeriod: number | null = null;

    private fastSeek!: FastSeekController;

    constructor(
        private video: HTMLVideoElement,
        private options: KissPlayerOptions = {}
    ) {
        super();

        if (options.logLevel) Logger.setGlobalLevel(options.logLevel);

        this.mse = new MediaSourceController(video);
        this.bufferManager = new BufferManager(video);
        this.attachVideoEvents();
    }

    // -------------------------------------------------------------
    // Video DOM Events
    // -------------------------------------------------------------
    private attachVideoEvents() {
        const events = [
            'play',
            'pause',
            'seeking',
            'seeked',
            'waiting',
            'canplay',
            'canplaythrough',
            'loadedmetadata',
            'loadeddata',
            'timeupdate',
            'ended',
            'error',
        ];

        events.forEach((event) => {
            this.video.addEventListener(event, (e) => this.emit(event, e));
        });
    }

    // -------------------------------------------------------------
    // Unload
    // -------------------------------------------------------------
    async unload() {
        this.log.warn('UNLOAD');

        if (this.refreshTimer) clearTimeout(this.refreshTimer);
        this.refreshTimer = null;

        if (this.segmentLoader) {
            this.segmentLoader.stop();
            this.segmentLoader = null;
        }

        if (this.bufferMonitor) {
            this.bufferMonitor.stop();
            this.bufferMonitor = null;
        }

        this.state.stop();

        if (this.mse) this.mse.destroy();

        if (this.bufferManager) await this.bufferManager.reset();

        this.tracker = null;
        this.switcher = null;

        this.video.src = '';
    }

    // -------------------------------------------------------------
    // Main LOAD
    // -------------------------------------------------------------
    async load(manifestUrl: string) {
        await this.unload();

        this.log.info('Load', manifestUrl);

        const mpd = await this.parser.fetch(manifestUrl);
        console.log('PARSED MANIFEST: ', mpd);
        this.manifest = mpd;
        this.manifestUrl = manifestUrl;
        this.emit('manifest-loaded', mpd);

        this.minimumUpdatePeriod = mpd.minimumUpdatePeriod;
        this.baseUrl = manifestUrl.substring(0, manifestUrl.lastIndexOf('/') + 1);
        this.isLive = mpd.type === 'dynamic';

        this.sets.load(mpd);
        this.emit('adaption-sets', this.sets);

        this.audioRep = this.sets.getAudioRep();
        this.videoReps = this.sets.getVideoReps();
        this.currentVideoRep = this.videoReps[0];

        this.log.table(this.videoReps, 'Video Reps');
        this.log.table([this.audioRep], 'Audio Reps');

        this.tracker = this.isLive
            ? new LiveSegmentTracker(this.currentVideoRep, this.audioRep, this.videoReps)
            : new VodSegmentTracker(
                  this.currentVideoRep,
                  this.audioRep,
                  this.baseUrl,
                  this.videoReps
              );

        if (this.options.drm?.widevine) {
            this.drm = new DRMController(
                this.video,
                this.options.drm.widevine.licenseServer,
                this.options.drm.widevine.headers || {},
                this.videoReps
            );
        }

        this.abr = new AbrEngine(this.videoReps);
        this.switcher = new RepresentationSwitchController(
            this.video,
            this.tracker,
            this.bufferManager
        );

        // MSE ready
        this.mse.create(async (mediaSource) => {
            this.emit('mse-ready');

            if (!this.currentVideoRep || !this.audioRep) {
                this.emit('error', {
                    category: ErrorCategory.MSE,
                    message: 'No video or audio codec',
                    fatal: true,
                });
                return;
            }

            this.bufferManager.init(mediaSource, this.currentVideoRep.codecs, this.audioRep.codecs);

            await this.loadInit();

            // LIVE STARTUP WARMUP
            if (this.isLive && this.tracker instanceof LiveSegmentTracker) {
                const warmCount = 60; // fetch enough segments to build buffer
                const segs = this.tracker.getNextNSegments(warmCount);

                console.log('segs', segs);

                this.log.info(`[LIVE] Warmup: fetching ${segs.length} segments`);

                for (const seg of segs) {
                    const data = await fetch(seg.url).then((r) => r.arrayBuffer());
                    await this.bufferManager.append(data, seg.type);
                }

                const start = this.video.buffered.start(0);
                const end = this.video.buffered.end(0);

                const delay = this.manifest.presentationDelay || 10;

                // must stay inside appended buffer
                const target = Math.max(start, end - delay);

                this.video.currentTime = target;

                this.log.info(`[LIVE] bufferStart=${start}, bufferEnd=${end}, target=${target}`);
            } else {
                await this.loadStartupSegments();
            }

            this.video.play();

            this.bufferMonitor = new BufferMonitor(this.video);

            this.segmentLoader = new SegmentLoader({
                bufferMonitor: this.bufferMonitor,
                abrEngine: this.abr,
                mse: this.bufferManager,
                tracker: this.tracker!,
            });

            this.segmentLoader.on('switch-rep', (nextRep: Representation) => {
                this.emit('abr-switch', {
                    representations: this.getVideoReps(),
                    oldRepresentation: this.currentVideoRep,
                    newRepresentation: nextRep,
                });
                this.currentVideoRep = nextRep;
                this.switcher!.switchTo(nextRep);
            });

            this.segmentLoader.start();
            this.state.attach(this.segmentLoader, this.bufferMonitor);

            //if (this.isLive) this.scheduleRefresh(manifestUrl);
        });
    }

    // -------------------------------------------------------------
    // Refresh Scheduling
    // -------------------------------------------------------------
    private scheduleRefresh(mup: number) {
        const ms = (mup || 4) * 1000; // default 4 seconds if MPD gives no MUP
        this.log.info('[Player] Scheduling MPD refresh in', ms, 'ms');
        setTimeout(() => this.refreshLoop(), ms);
    }

    // -------------------------------------------------------------
    // Live Manifest Refresh
    // -------------------------------------------------------------
    private async refreshLoop() {
        if (!this.isLive || !this.tracker || !(this.tracker instanceof LiveSegmentTracker)) {
            this.log.warn('[Player] refreshLoop called but not live. Skipping.');
            return;
        }

        this.log.info('[Player] [LIVE] Refreshing MPD');

        // Fetch MPD again
        const mpd = await this.parser.fetch(this.baseUrl + 'manifest.mpd');
        const firstPeriod = mpd.periods[0];

        if (!firstPeriod) {
            this.log.error('[Player] No periods in refreshed MPD');
            return;
        }

        // Update AdaptationSets
        this.sets.load(mpd);

        // new video reps
        const newVideoReps = this.sets.getVideoReps();
        const newAudioRep = this.sets.getAudioRep();

        this.videoReps = newVideoReps;
        this.audioRep = newAudioRep;

        // new timeline
        /*const newVideoAS = this.sets.getVideoAdaptationSet();
        const newRep =
            newVideoAS.representations.find((r) => r.id === this.currentVideoRep.id) ||
            newVideoAS.representations[0];

        const newTimeline = newRep.segmentTemplate.timeline;

        // update tracker
        this.tracker.refreshFromNewTimeline(newTimeline);

        // update ABR
        this.abr.updateRepresentations(newVideoReps);

        // schedule next refresh
        this.scheduleRefresh(mpd.minimumUpdatePeriod || 4);*/
    }

    // -------------------------------------------------------------
    // Init Segments
    // -------------------------------------------------------------
    private async loadInit() {
        if (!this.tracker || !this.sets) return;

        const pssh = this.sets.getWidevinePssh();

        if (pssh && this.drm) {
            const raw = Uint8Array.from(atob(pssh), (c) => c.charCodeAt(0)).buffer;
            await this.drm.initWidevine('cenc', raw);
        }

        const initList = this.tracker.getInitSegments();
        for (const seg of initList) {
            const data = await fetch(seg.url).then((r) => r.arrayBuffer());
            await this.bufferManager.append(data, seg.type);
        }
    }

    // -------------------------------------------------------------
    // Startup Segments (VOD)
    // -------------------------------------------------------------
    private async loadStartupSegments() {
        if (!this.tracker) return;

        const segs = this.tracker.getNextSegments();

        for (const seg of segs) {
            const data = await fetch(seg.url).then((r) => r.arrayBuffer());
            await this.bufferManager.append(data, seg.type);
        }
    }

    // -------------------------------------------------------------
    // Player Controls
    // -------------------------------------------------------------
    public stop() {
        this.state.stop();
    }

    public start() {
        this.state.start();
    }

    public async seekTo(seconds: number) {
        if (!this.tracker || !this.segmentLoader) return;

        this.log.info('[SEEK] requested', seconds);
        this.segmentLoader.stop();
        this.video.pause();
        await this.bufferManager.flushAll();
        this.tracker.updateSegmentPositionsFromTime(seconds);
        this.video.currentTime = seconds;

        const segs = this.tracker.getNextSegments(2);
        for (const seg of segs) {
            const data = await fetch(seg.url).then((r) => r.arrayBuffer());
            await this.bufferManager.append(data, seg.type);
        }

        this.segmentLoader.start();
        this.video.play();
        this.log.info('[SEEK] completed');
    }

    // -------------------------------------------------------------
    // Getters
    // -------------------------------------------------------------
    public isLiveStream() {
        return this.isLive;
    }

    public getVideoReps() {
        return this.videoReps;
    }

    public getCurrentVideoRep() {
        return this.currentVideoRep;
    }

    public getAudioRep() {
        return this.audioRep;
    }

    public getTracker() {
        return this.tracker;
    }

    public getCurrentTime() {
        return this.video.currentTime;
    }

    public getDuration() {
        return this.video.duration;
    }

    public getBufferLevel() {
        if (!this.bufferMonitor) return { start: 0, end: 0, ahead: 0 };
        return this.bufferMonitor.getBufferLevel();
    }
}

(window as any).KissPlayer = { KissPlayer };
