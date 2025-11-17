export class BufferManager {
  private videoSB!: SourceBuffer;
  private audioSB!: SourceBuffer;

  constructor(private video: HTMLVideoElement) {}

  init(ms: MediaSource, vcodec: string, acodec: string) {
    this.videoSB = ms.addSourceBuffer(`video/mp4; codecs="${vcodec}"`);
    this.audioSB = ms.addSourceBuffer(`audio/mp4; codecs="${acodec}"`);
  }

  private wait(sb: SourceBuffer) {
    return new Promise<void>((resolve) => {
      if (!sb.updating) return resolve();
      sb.addEventListener('updateend', () => resolve(), { once: true });
    });
  }

  async append(data: ArrayBuffer, type: 'audio' | 'video') {
    const sb = type === 'video' ? this.videoSB : this.audioSB;

    await this.wait(sb);
    sb.appendBuffer(data);
    await this.wait(sb);
  }
}
