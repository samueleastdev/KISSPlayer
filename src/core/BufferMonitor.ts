import { EventEmitter } from './EventEmitter';
import { Logger } from '../utils/Logger';

export class BufferMonitor extends EventEmitter {
    private video: HTMLVideoElement;

    private lastAhead = 0;
    private stalledCheck: ReturnType<typeof setInterval> | null = null;
    private suspended = false;

    private log = new Logger('BufferMonitor', 'red');

    constructor(video: HTMLVideoElement) {
        super();
        this.video = video;
    }

    start() {
        this.log.info('Starting BufferMonitor');
        this.suspended = false;

        this.video.addEventListener('timeupdate', this.handleUpdate);
        this.video.addEventListener('progress', this.handleUpdate);

        this.stalledCheck = setInterval(() => {
            if (this.suspended) return;

            if (this.video.paused && !this.video.ended) {
                this.log.warn('STALL detected');
                this.emit('stall');
            }
        }, 500);
    }

    stop() {
        this.log.info('Stopping BufferMonitor');

        this.suspended = true;

        this.video.removeEventListener('timeupdate', this.handleUpdate);
        this.video.removeEventListener('progress', this.handleUpdate);

        if (this.stalledCheck) {
            clearInterval(this.stalledCheck);
            this.stalledCheck = null;
        }
    }

    private handleUpdate = () => {
        if (this.suspended) return;

        const ahead = this.getBufferAhead();

        if (ahead !== this.lastAhead) {
            this.lastAhead = ahead;

            this.log.info('Buffer ahead:', ahead.toFixed(2));
            this.emit('buffer-update', ahead);

            if (ahead < 2) {
                this.log.warn('*** BUFFER LOW ***', ahead.toFixed(2));
                this.emit('low-buffer', ahead);
            }
        }
    };

    getBufferAhead(): number {
        const { buffered, currentTime } = this.video;

        for (let i = 0; i < buffered.length; i++) {
            const start = buffered.start(i);
            const end = buffered.end(i);

            if (currentTime >= start && currentTime <= end) {
                return end - currentTime;
            }
        }

        return 0;
    }

    public getBufferLevel(): { start: number; end: number; ahead: number } {
        const { buffered, currentTime } = this.video;

        for (let i = 0; i < buffered.length; i++) {
            const start = buffered.start(i);
            const end = buffered.end(i);

            if (currentTime >= start && currentTime <= end) {
                return {
                    start,
                    end,
                    ahead: end - currentTime,
                };
            }
        }

        return {
            start: 0,
            end: 0,
            ahead: 0,
        };
    }
}
