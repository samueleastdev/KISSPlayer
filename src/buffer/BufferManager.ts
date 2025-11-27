import { IBufferManager } from './types';
import { EventEmitter } from '../core/EventEmitter';
import { Logger } from '../utils/Logger';

export class BufferManager implements IBufferManager {
    private videoSB!: SourceBuffer;
    private audioSB!: SourceBuffer;

    private videoMime!: string;
    private audioMime!: string;
    private mediaSource!: MediaSource;

    private events = new EventEmitter();
    private log = new Logger('Buffer', 'lightgreen');

    private queue = Promise.resolve();
    private switchingCodec = false;

    constructor(private video: HTMLVideoElement) {}

    on(event: string, fn: Function) {
        this.events.on(event, fn);
    }

    init(ms: MediaSource, vcodec: string, acodec: string) {
        this.mediaSource = ms;

        this.videoMime = `video/mp4; codecs="${vcodec}"`;
        this.audioMime = `audio/mp4; codecs="${acodec}"`;

        this.log.info('Creating SourceBuffers', {
            videoMime: this.videoMime,
            audioMime: this.audioMime,
        });

        this.videoSB = ms.addSourceBuffer(this.videoMime);
        this.audioSB = ms.addSourceBuffer(this.audioMime);

        this.log.info('SourceBuffers created');
    }

    private wait(sb: SourceBuffer): Promise<void> {
        return new Promise((resolve) => {
            if (!sb.updating) return resolve();

            const name = sb === this.videoSB ? 'video' : 'audio';
            this.log.info(`[wait] waiting for ${name} SB update...`);

            sb.addEventListener(
                'updateend',
                () => {
                    this.log.info(`[wait] ${name} SB updateend`);
                    resolve();
                },
                { once: true }
            );
        });
    }

    append(data: ArrayBuffer, type: 'video' | 'audio'): Promise<void> {
        const sb = type === 'video' ? this.videoSB : this.audioSB;

        this.log.info(`append() queued for ${type}, size=${data.byteLength}`);

        this.queue = this.queue.then(async () => {
            this.log.info(`append() starting for ${type}`);

            // Log current buffered ranges
            this.debugBufferedRanges();

            await this.wait(this.videoSB);
            await this.wait(this.audioSB);

            if (this.switchingCodec) {
                this.log.warn('Codec switching in progress, delaying append...');
                await new Promise((r) => setTimeout(r, 10));
            }

            await this.wait(sb);

            try {
                sb.appendBuffer(data);
                this.log.info(`appendBuffer(${type}) success`);
            } catch (err) {
                this.log.error(`appendBuffer(${type}) failed`, err);
            }

            await this.wait(sb);

            this.log.info(`append() completed for ${type}`);
            this.debugBufferedRanges();
        });

        return this.queue;
    }

    async clearMedia() {
        this.log.warn('clearMedia() called');
        await this.clearType(this.videoSB);
        await this.clearType(this.audioSB);
    }

    private async clearType(sb: SourceBuffer) {
        const name = sb === this.videoSB ? 'video' : 'audio';

        this.queue = this.queue.then(async () => {
            if (!sb.buffered.length) {
                this.log.info(`clearType(${name}) no buffered data`);
                return;
            }

            const start = sb.buffered.start(0);
            const end = sb.buffered.end(0);

            this.log.warn(`clearType(${name}) removing ${start} -> ${end}`);

            await this.wait(sb);
            sb.remove(start, end);
            await this.wait(sb);

            this.log.info(`clearType(${name}) completed`);
        });

        return this.queue;
    }

    async seamlessSwitch(newVideoCodec: string, newAudioCodec: string) {
        this.switchingCodec = true;

        this.log.warn(
            `Seamless codec switch scheduled: video=${newVideoCodec}, audio=${newAudioCodec}`
        );

        this.videoMime = `video/mp4; codecs="${newVideoCodec}"`;
        this.audioMime = `audio/mp4; codecs="${newAudioCodec}"`;

        setTimeout(() => {
            this.switchingCodec = false;
            this.log.info('Codec switching cleared');
        }, 50);
    }

    public async flushAll(): Promise<void> {
        this.log.warn('flushAll() called');

        this.queue = this.queue.then(async () => {
            await this.flushType(this.videoSB, 'video');
            await this.flushType(this.audioSB, 'audio');
        });

        return this.queue;
    }

    private async flushType(sb: SourceBuffer, label: string): Promise<void> {
        if (!sb.buffered.length) {
            this.log.info(`flushType(${label}) no buffered ranges`);
            return;
        }

        const start = sb.buffered.start(0);
        const end = sb.buffered.end(0);

        this.log.warn(`flushType(${label}) removing ${start} → ${end}`);

        await this.wait(sb);

        try {
            sb.remove(start, end);
        } catch (err) {
            this.log.error(`flushType(${label}) remove threw`, err);
            return;
        }

        await this.wait(sb);

        this.log.info(`flushType(${label}) done`);
        this.debugBufferedRanges();
    }

    public async reset() {
        this.log.warn('BufferManager.reset() called');

        this.queue = Promise.resolve();
        this.switchingCodec = false;

        this.videoSB = undefined as any;
        this.audioSB = undefined as any;
        this.mediaSource = undefined as any;

        this.videoMime = '';
        this.audioMime = '';

        this.events = new EventEmitter();

        this.log.info('BufferManager reset complete');
    }

    // ---------------------------------------------------------
    // EXTRA DEBUGGING HELPERS
    // ---------------------------------------------------------
    private debugBufferedRanges() {
        this.debugRange('video', this.videoSB);
        this.debugRange('audio', this.audioSB);
    }

    private debugRange(label: string, sb: SourceBuffer) {
        if (!sb?.buffered?.length) {
            this.log.info(`${label} SB: no buffered ranges`);
            return;
        }

        const start = sb.buffered.start(0);
        const end = sb.buffered.end(0);

        this.log.info(`${label} SB buffered: ${start} → ${end} (${(end - start).toFixed(2)}s)`);
    }
}
