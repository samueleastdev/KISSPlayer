export class MediaSourceController {
  constructor(private video: HTMLVideoElement) {}

  create(onOpen: (ms: MediaSource) => void) {
    const ms = new MediaSource();
    this.video.src = URL.createObjectURL(ms);

    ms.addEventListener('sourceopen', () => onOpen(ms), { once: true });
  }
}
