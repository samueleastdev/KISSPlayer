export class MediaSourceController {
    private ms: MediaSource | null = null;
    private url: string | null = null;

    constructor(private video: HTMLVideoElement) {}

    create(onOpen: (ms: MediaSource) => void) {
        this.ms = new MediaSource();
        this.url = URL.createObjectURL(this.ms);
        this.video.src = this.url;

        this.ms.addEventListener('sourceopen', () => onOpen(this.ms!), { once: true });
    }

    async destroy() {
        if (!this.ms) return;

        try {
            if (this.ms.readyState === 'open') {
                this.ms.endOfStream();
            }
        } catch {}

        try {
            for (const sb of Array.from(this.ms.sourceBuffers)) {
                this.ms.removeSourceBuffer(sb);
            }
        } catch {}

        this.video.pause();
        this.video.removeAttribute('src');
        this.video.load();

        if (this.url) {
            URL.revokeObjectURL(this.url);
        }

        this.ms = null;
        this.url = null;
    }
}
