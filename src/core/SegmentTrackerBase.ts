import { Representation, SegmentTemplate } from './types';

export interface SegReq {
  url: string;
  type: 'audio' | 'video';
}

export abstract class SegmentTrackerBase {
  constructor(
    protected videoRep: Representation,
    protected audioRep: Representation,
    protected baseUrl: string
  ) {}

  abstract getInitSegments(): SegReq[];
  abstract getNextSegments(count?: number): SegReq[];

  protected build(rep: Representation, num: number): string {
    return this.baseUrl + rep.segmentTemplate.media.replace('$Number$', num.toString());
  }

  forceLowest() {}
}
