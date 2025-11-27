import { Representation, SegReq } from './types';

export interface IBaseTracker {
    getInitSegments(): SegReq[];
    getNextSegments(count?: number): SegReq[];
    updateSegmentPositionsFromTime(time: number): void;
}

export interface IAbrTracker {
    getInitSegments(): { url: string; type: 'audio' | 'video' }[];
    getNextSegments(count?: number): { url: string; type: 'audio' | 'video' }[];
    getPendingPair(): any;
    getVideoRepresentations(): Representation[];
    getCurrentRep(): Representation;
    switchTo(rep: Representation): void;
    updateSegmentPositionsFromTime(time: number): void;
}
