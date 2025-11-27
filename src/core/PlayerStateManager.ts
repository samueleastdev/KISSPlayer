import { Logger } from '../utils/Logger';

export class PlayerStateManager {
    private log = new Logger('State', 'purple');

    private loader: any = null;
    private bufferMonitor: any = null;
    private video: HTMLVideoElement;

    private stopped = false;

    constructor(video: HTMLVideoElement) {
        this.video = video;
    }

    attach(loader: any, bufferMonitor: any) {
        this.loader = loader;
        this.bufferMonitor = bufferMonitor;
    }

    stop() {
        if (this.stopped) return;
        this.stopped = true;

        this.log.warn('STOP requested. Halting all activity.');

        if (this.loader && this.loader.stop) {
            this.log.info('Stopping SegmentLoader');
            this.loader.stop();
        }

        if (this.bufferMonitor && this.bufferMonitor.stop) {
            this.log.info('Stopping BufferMonitor');
            this.bufferMonitor.stop();
        }

        this.log.info('Pausing video element');
        this.video.pause();
    }

    start() {
        if (!this.stopped) return;
        this.stopped = false;

        this.log.warn('START requested. Resuming all activity.');

        if (this.bufferMonitor && this.bufferMonitor.start) {
            this.log.info('Starting BufferMonitor');
            this.bufferMonitor.start();
        }

        if (this.loader && this.loader.start) {
            this.log.info('Starting SegmentLoader');
            this.loader.start();
        }

        this.log.info('Resuming playback');
        this.video.play();
    }

    isStopped() {
        return this.stopped;
    }
}
