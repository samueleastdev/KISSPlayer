import { SegmentTrackerBase, SegReq } from './SegmentTrackerBase';

export class LiveSegmentTracker extends SegmentTrackerBase {
  private getLiveNumber(): number {
    const segDur = this.videoRep.segmentTemplate.duration / this.videoRep.segmentTemplate.timescale;

    return this.videoRep.segmentTemplate.startNumber + Math.floor(12 / segDur);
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
    const live = this.getLiveNumber();
    return [
      {
        url: this.build(this.videoRep, live),
        type: 'video',
      },
      {
        url: this.build(this.audioRep, live),
        type: 'audio',
      },
    ];
  }
}
