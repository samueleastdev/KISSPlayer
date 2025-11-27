import { IAbrTracker } from './TrackerInterfaces';
import { Representation, SegInfo, SegReq } from './types';
import { Logger } from '../utils/Logger';

export class VodSegmentTracker implements IAbrTracker {
    private baseUrl: string;

    private videoRep: Representation;
    private audioRep: Representation;

    private videoList: SegInfo[] = [];
    private audioList: SegInfo[] = [];

    private videoPos = 0;
    private audioPos = 0;

    private allVideoReps: Representation[];

    private log = new Logger('Tracker', 'cyan');

    constructor(
        video: Representation,
        audio: Representation,
        baseUrl: string,
        allVideos: Representation[]
    ) {
        this.videoRep = video;
        this.audioRep = audio;
        this.baseUrl = baseUrl;
        this.allVideoReps = allVideos;

        this.log.info('Constructing VOD tracker');

        this.videoList = this.buildList(video);
        this.audioList = this.buildList(audio);

        this.log.info('Lists built');
        this.log.table(
            { videoCount: this.videoList.length, audioCount: this.audioList.length },
            'Segment counts'
        );
    }

    private buildList(rep: Representation): SegInfo[] {
        this.log.warn('buildList for rep', rep.id);

        const t = rep.segmentTemplate;
        const scale = t.timescale;
        let number = t.startNumber;

        const out: SegInfo[] = [];
        let current = 0;

        for (const e of t.timeline) {
            const repeat = (e.r ?? 0) + 1;
            const startTime = e.t !== undefined ? e.t / scale : current;
            const duration = e.d / scale;

            let segStart = startTime;

            for (let i = 0; i < repeat; i++) {
                const segEnd = segStart + duration;

                const url = this.baseUrl + t.media.replace('$Number$', String(number));

                out.push({
                    number,
                    url,
                    start: segStart,
                    end: segEnd,
                    duration,
                });

                segStart = segEnd;
                number++;
            }

            current = segStart;
        }

        this.log.info('buildList complete', 'count', out.length);

        return out;
    }

    getInitSegments(): SegReq[] {
        return [
            { type: 'video', url: this.baseUrl + this.videoRep.segmentTemplate.initialization },
            { type: 'audio', url: this.baseUrl + this.audioRep.segmentTemplate.initialization },
        ];
    }

    getNextSegments(count = 1): SegReq[] {
        this.log.warn('getNextSegments', 'count', count);
        this.log.info('Positions', 'videoPos', this.videoPos, 'audioPos', this.audioPos);

        if (this.videoPos >= this.videoList.length) {
            this.log.warn('No more video segments');
            return [];
        }
        if (this.audioPos >= this.audioList.length) {
            this.log.warn('No more audio segments');
            return [];
        }

        const out: SegReq[] = [];

        for (let i = 0; i < count; i++) {
            if (this.videoPos >= this.videoList.length) break;
            if (this.audioPos >= this.audioList.length) break;

            const vSeg = this.videoList[this.videoPos];

            this.log.info(
                'Returning segment',
                'videoNumber',
                vSeg.number,
                'videoIndex',
                this.videoPos
            );

            out.push({ url: vSeg.url, type: 'video' });
            out.push({ url: this.audioList[this.audioPos].url, type: 'audio' });

            this.videoPos++;
            this.audioPos++;
        }

        this.log.info('New positions', 'videoPos', this.videoPos, 'audioPos', this.audioPos);

        return out;
    }

    getPendingPair(): SegReq[] {
        if (this.videoPos >= this.videoList.length) return [];
        if (this.audioPos >= this.audioList.length) return [];

        return [
            { type: 'video', url: this.videoList[this.videoPos].url },
            { type: 'audio', url: this.audioList[this.audioPos].url },
        ];
    }

    public getStartTime(): number {
        return;
    }

    public getNextNSegments(count: number): SegReq[] {
        return;
    }

    updateSegmentPositionsFromTime(time: number) {
        this.log.warn('updateSegmentPositionsFromTime', 'time', time);

        const findIndex = (list: SegInfo[]) =>
            list.findIndex((seg) => time >= seg.start && time < seg.end);

        const idxV = findIndex(this.videoList);
        const idxA = findIndex(this.audioList);

        this.log.info(
            'updateSegmentPositionsFromTime match',
            'videoIndex',
            idxV,
            'audioIndex',
            idxA
        );

        this.videoPos = idxV === -1 ? this.videoList.length - 1 : idxV;
        this.audioPos = idxA === -1 ? this.audioList.length - 1 : idxA;

        this.log.warn('New position set', this.videoPos);
    }

    switchTo(rep: Representation) {
        const currentTime = this.videoList[this.videoPos]?.start || 0;

        this.log.warn('switchTo rep', rep.id);
        this.log.info('CurrentTime match', currentTime);
        this.log.info('Old videoPos', this.videoPos);

        this.videoRep = rep;
        this.videoList = this.buildList(rep);

        const idx = this.videoList.findIndex(
            (seg) => currentTime >= seg.start && currentTime < seg.end
        );

        this.videoPos = idx === -1 ? 0 : idx;
        this.audioPos = this.videoPos;

        this.log.warn('switchTo new index', this.videoPos);
    }

    getCurrentRep() {
        return this.videoRep;
    }

    getVideoRepresentations() {
        return this.allVideoReps;
    }

    getAudioCodec() {
        return this.audioRep.codecs;
    }

    getVideoCodec() {
        return this.videoRep.codecs;
    }
}
