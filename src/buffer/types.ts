import { SegReq } from '../core/types';

export interface SegmentTracker {
    getInitSegments(): SegReq[];
    getNextSegments(count?: number): SegReq[];
    updateSegmentPositionsFromTime?(time: number): void;
}

export interface IBufferManager {
    append(data: ArrayBuffer, type: 'audio' | 'video'): Promise<void>;
}
