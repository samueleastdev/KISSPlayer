import { SegmentRequest } from '../core/types';

export interface SegmentTracker {
  getInitSegments(): SegmentRequest[];
  getNextSegments(count?: number): SegmentRequest[];
  resetTo?(time: number): void;
  forceLowest?(): void;
}

export interface IBufferManager {
  append(data: ArrayBuffer, type: 'audio' | 'video'): Promise<void>;
  clearAll(): Promise<void>;
}
