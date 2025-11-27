import { IAbrTracker } from './TrackerInterfaces';
import { Representation, SegmentTimelineEntry, SegReq } from './types';
import { Logger } from '../utils/Logger';

export class LiveSegmentTracker implements IAbrTracker {
    private videoRep: Representation;
    private audioRep: Representation;

    private videoBase: string;
    private audioBase: string;

    private timeline: SegmentTimelineEntry[];
    private timescale: number;
    private startNumber: number;

    private expanded: { number: number; t: number; d: number }[] = [];
    private segmentCount = 0;

    private allVideoReps: Representation[];

    private currentSeg = 0;

    private timeMap = new Map<number, { t: number; d: number }>();

    private log = new Logger('LiveTracker', 'yellow');

    constructor(video: Representation, audio: Representation, allVideos: Representation[]) {
        this.videoRep = video;
        this.audioRep = audio;
        this.allVideoReps = allVideos;

        this.videoBase = video.baseUrl!;
        this.audioBase = audio.baseUrl!;

        this.timeline = video.segmentTemplate.timeline || [];
        this.timescale = video.segmentTemplate.timescale || 1;
        this.startNumber = video.segmentTemplate.startNumber || 1;

        this.expandTimeline();
        this.buildTimeMap();
        this.jumpToLiveEdge();
    }

    // -------------------------------------------------------------
    // Timeline expansion
    // -------------------------------------------------------------
    private expandTimeline() {
        this.expanded = [];
        let segNo = this.startNumber;
        let t = 0;

        for (const entry of this.timeline) {
            const repeat = entry.r ?? 0;

            for (let i = 0; i <= repeat; i++) {
                this.expanded.push({ number: segNo, t, d: entry.d });
                t += entry.d;
                segNo++;
            }
        }

        this.segmentCount = this.expanded.length;
        this.log.info('Expanded timeline count =', this.segmentCount);
    }

    private buildTimeMap() {
        this.timeMap.clear();
        for (const e of this.expanded) {
            this.timeMap.set(e.number, { t: e.t, d: e.d });
        }
    }

    private getLiveEdge(): number {
        return this.startNumber + this.segmentCount - 1;
    }

    private jumpToLiveEdge() {
        const liveEdge = this.getLiveEdge();
        this.currentSeg = Math.max(this.startNumber, liveEdge - 2);
        this.log.info('Initial live segment =', this.currentSeg);
    }

    // -------------------------------------------------------------
    // Tracker API
    // -------------------------------------------------------------
    public getStartTime(): number {
        const entry = this.timeMap.get(this.currentSeg);
        if (!entry) return 0;
        return entry.t / this.timescale;
    }

    public getInitSegments(): SegReq[] {
        return [
            {
                url:
                    this.videoBase +
                    this.videoRep.segmentTemplate.initialization.replace(
                        '$RepresentationID$',
                        this.videoRep.id
                    ),
                type: 'video',
            },
            {
                url:
                    this.audioBase +
                    this.audioRep.segmentTemplate.initialization.replace(
                        '$RepresentationID$',
                        this.audioRep.id
                    ),
                type: 'audio',
            },
        ];
    }

    public getNextSegments(): SegReq[] {
        const segNo = this.currentSeg;

        if (segNo > this.getLiveEdge()) {
            this.log.info('Reached live edge, waiting for refresh...');
            return [];
        }

        const vUrl =
            this.videoBase +
            this.videoRep.segmentTemplate.media
                .replace('$RepresentationID$', this.videoRep.id)
                .replace('$Number$', String(segNo));

        const aUrl =
            this.audioBase +
            this.audioRep.segmentTemplate.media
                .replace('$RepresentationID$', this.audioRep.id)
                .replace('$Number$', String(segNo));

        this.log.info('Deliver live segment', segNo);

        this.currentSeg++;

        return [
            { url: vUrl, type: 'video' },
            { url: aUrl, type: 'audio' },
        ];
    }

    public getNextNSegments(n: number): SegReq[] {
        const list: SegReq[] = [];
        for (let i = 0; i < n; i++) {
            const segs = this.getNextSegments();
            if (segs.length === 0) break;
            list.push(...segs);
        }
        return list;
    }

    // -------------------------------------------------------------
    // ABR helpers
    // -------------------------------------------------------------
    public getVideoRepresentations(): Representation[] {
        return this.allVideoReps;
    }

    public getCurrentRep(): Representation {
        return this.videoRep;
    }

    public switchTo(rep: Representation) {
        this.log.warn(`Switching video rep to ${rep.id}`);
        this.videoRep = rep;
        this.videoBase = rep.baseUrl!;
    }

    public getPendingPair(): SegReq[] {
        return [];
    }

    public updateSegmentPositionsFromTime(): void {
        // No-op for live
    }

    public getAudioCodec() {
        return this.audioRep.codecs;
    }

    public getVideoCodec() {
        return this.videoRep.codecs;
    }

    // -------------------------------------------------------------
    // MPD Refresh Support
    // -------------------------------------------------------------
    public refreshWithNewRepresentation(rep: Representation) {
        this.log.info('[refresh] Updating representation & timeline...');

        this.videoRep = rep;
        this.videoBase = rep.baseUrl!;
        this.timeline = rep.segmentTemplate.timeline || [];
        this.timescale = rep.segmentTemplate.timescale || 1;
        this.startNumber = rep.segmentTemplate.startNumber || 1;

        this.expandTimeline();
        this.buildTimeMap();

        const liveEdge = this.getLiveEdge();
        if (this.currentSeg > liveEdge) {
            this.currentSeg = liveEdge - 2;
            if (this.currentSeg < this.startNumber) {
                this.currentSeg = this.startNumber;
            }
        }

        this.log.info(
            `[refresh] Now tracking segments ${this.startNumber} → ${liveEdge}, current=${this.currentSeg}`
        );
    }
}
