import { BufferManager } from '../buffer/BufferManager';
import { VodSegmentTracker } from './VodSegmentTracker';
import { LiveSegmentTracker } from './LiveSegmentTracker';
import { Representation } from './types';
import { Logger } from '../utils/Logger';

export class RepresentationSwitchController {
    private log = new Logger('Switch', 'orange');

    constructor(
        private video: HTMLVideoElement,
        private tracker: VodSegmentTracker | LiveSegmentTracker,
        private bufferManager: BufferManager
    ) {}

    public async switchTo(nextRep: Representation) {
        this.log.info('Switching to representation', nextRep);

        this.tracker.switchTo(nextRep);

        this.tracker.updateSegmentPositionsFromTime(this.video.currentTime);

        await this.performSwitch(nextRep);
    }

    private async performSwitch(rep: Representation) {
        this.log.info('Perform seamless switch. Codec:', rep.codecs);

        const newVideoCodec = rep.codecs;
        const newAudioCodec = this.tracker.getAudioCodec();

        await this.bufferManager.seamlessSwitch(newVideoCodec, newAudioCodec);

        await this.reloadInitSegments();
        await this.reloadStartupSegments();
    }

    private async reloadInitSegments() {
        const initSegs = this.tracker.getInitSegments();

        this.log.info('Loading init segments:', initSegs.length);

        for (const seg of initSegs) {
            this.log.info('Fetching init:', seg.url);

            const data = await fetch(seg.url).then((r) => r.arrayBuffer());
            await this.bufferManager.append(data, seg.type);
        }
    }

    private async reloadStartupSegments() {
        const segs = this.tracker.getNextSegments(3);

        this.log.info('Loading startup segments:', segs.length);

        for (const seg of segs) {
            this.log.info('Fetching segment:', seg.url);

            const data = await fetch(seg.url).then((r) => r.arrayBuffer());
            await this.bufferManager.append(data, seg.type);
        }
    }
}
