import { IBufferManager } from './types';
import { EventEmitter } from '../core/EventEmitter';
import { Logger } from '../utils/Logger';

export class BufferManager implements IBufferManager {
  private videoSB!: SourceBuffer;
  private audioSB!: SourceBuffer;

  private events = new EventEmitter();
  private log = new Logger('Buffer', 'lightgreen');

  constructor(private video: HTMLVideoElement) {}

  on(event: string, fn: Function) {
    this.events.on(event, fn);
  }

  init(ms: MediaSource, vcodec: string, acodec: string) {
    this.videoSB = ms.addSourceBuffer(`video/mp4; codecs="${vcodec}"`);
    this.audioSB = ms.addSourceBuffer(`audio/mp4; codecs="${acodec}"`);

    this.log.info('SourceBuffers created');
  }

  private wait(sb: SourceBuffer): Promise<void> {
    return new Promise((resolve) => {
      if (!sb.updating) return resolve();
      sb.addEventListener('updateend', () => resolve(), { once: true });
    });
  }

  private emitBufferUpdate(type: 'video' | 'audio') {
    const buf = type === 'video' ? this.videoSB : this.audioSB;

    const ranges = [];
    for (let i = 0; i < buf.buffered.length; i++) {
      ranges.push({
        start: buf.buffered.start(i),
        end: buf.buffered.end(i),
      });
    }

    this.events.emit('buffer:update', {
      type,
      bufferedRanges: ranges,
    });
  }

  async append(data: ArrayBuffer, type: 'audio' | 'video'): Promise<void> {
    const sb = type === 'video' ? this.videoSB : this.audioSB;

    this.events.emit('buffer:append:start', {
      type,
      sizeBytes: data.byteLength,
    });

    await this.wait(sb);

    try {
      sb.appendBuffer(data);
    } catch (err) {
      this.log.error('appendBuffer failed', err);
      this.events.emit('buffer:error', { type, error: err });
      return;
    }

    await this.wait(sb);

    this.events.emit('buffer:append:end', {
      type,
      sizeBytes: data.byteLength,
    });

    this.emitBufferUpdate(type);
  }

  async clearAll() {
    const clear = async (sb: SourceBuffer, type: 'audio' | 'video') => {
      if (!sb.buffered || sb.buffered.length === 0) return;

      await this.wait(sb);

      this.events.emit('buffer:clear:start', { type });

      return new Promise<void>((resolve) => {
        if (!sb.buffered || sb.buffered.length === 0) return resolve();

        const start = sb.buffered.start(0);
        const end = sb.buffered.end(0);

        const onClear = () => {
          sb.removeEventListener('updateend', onClear);
          this.events.emit('buffer:clear:end', { type });
          resolve();
        };

        sb.addEventListener('updateend', onClear, { once: true });

        try {
          sb.remove(start, end);
        } catch (err) {
          this.log.warn('remove() failed, retrying...', err);
          this.events.emit('buffer:error', { type, error: err });

          setTimeout(async () => {
            await this.wait(sb);
            try {
              sb.remove(start, end);
            } catch (err2) {
              this.log.error('remove() failed again', err2);
              this.events.emit('buffer:error', { type, error: err2 });
            }
          }, 20);

          resolve();
        }
      });
    };

    await clear(this.videoSB, 'video');
    await clear(this.audioSB, 'audio');
  }
}
