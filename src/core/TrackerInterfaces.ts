import { Representation } from './types';
import { SegReq } from './VodSegmentTracker';

export interface IBaseTracker {
  getInitSegments(): SegReq[];
  getNextSegments(count?: number): SegReq[];
  resetTo(time: number): void;
}

export interface IAbrTracker extends IBaseTracker {
  switchTo(rep: Representation): void;
  getVideoRepresentations(): Representation[];
  getCurrentRep(): Representation;
}
