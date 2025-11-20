import { IAbrTracker } from './TrackerInterfaces';
import { Representation, SegmentTimelineEntry } from './types';
import { SegReq } from './VodSegmentTracker';

export class LiveSegmentTracker implements IAbrTracker {
  private videoRep: Representation;
  private audioRep: Representation;
  private baseUrl: string;

  private timeline: SegmentTimelineEntry[];
  private timescale: number;
  private startNumber: number;

  private segmentDurationSec = 0;
  private segmentsAvailable = 0;

  constructor(video: Representation, audio: Representation, baseUrl: string) {
    this.videoRep = video;
    this.audioRep = audio;
    this.baseUrl = baseUrl;

    const tmpl = video.segmentTemplate;

    this.timeline = tmpl.timeline;
    this.timescale = tmpl.timescale;
    this.startNumber = tmpl.startNumber;

    this.segmentDurationSec = tmpl.timeline[0].d / tmpl.timescale;
    this.segmentsAvailable = this.computeTotalSegments();

    console.log('[LIVE] Segment duration:', this.segmentDurationSec);
    console.log('[LIVE] Timeline segments:', this.segmentsAvailable);
  }

  private computeTotalSegments(): number {
    let total = 0;

    for (const entry of this.timeline) {
      const repeat = (entry.r ?? 0) + 1;
      total += repeat;
    }

    return total;
  }

  private getLiveSegmentNumber(): number {
    const nowMs = performance.now();
    const behindSegments = 3;

    const liveEdgeNumber = this.startNumber + this.segmentsAvailable - 1;

    const safeNumber = Math.max(this.startNumber, liveEdgeNumber - behindSegments);

    return safeNumber;
  }

  private build(rep: Representation, number: number) {
    return this.baseUrl + rep.segmentTemplate.media.replace('$Number$', String(number));
  }

  getInitSegments(): SegReq[] {
    return [
      {
        url: this.baseUrl + this.videoRep.segmentTemplate.initialization,
        type: 'video',
      },
      {
        url: this.baseUrl + this.audioRep.segmentTemplate.initialization,
        type: 'audio',
      },
    ];
  }

  getNextSegments(): SegReq[] {
    const number = this.getLiveSegmentNumber();

    console.log('[LIVE] streaming segment', number);

    return [
      { url: this.build(this.videoRep, number), type: 'video' },
      { url: this.build(this.audioRep, number), type: 'audio' },
    ];
  }

  getVideoRepresentations() {
    return [this.videoRep];
  }

  getCurrentRep() {
    return this.videoRep;
  }

  resetTo(_time: number) {
    console.log('[LIVE] Reset ignored. Live content cannot seek.');
  }

  switchTo(rep: Representation) {
    console.log('[LIVE] Switched video rep to', rep.bandwidth);
    this.videoRep = rep;
  }

  forceLowest() {
    console.log('[LIVE] forceLowest ignored for now');
  }
}
