export interface SegmentTimelineEntry {
    t?: number; // raw timeline may omit this
    d: number; // duration
    r?: number; // repeat count
}

export interface SegmentTemplate {
    timescale: number;
    duration?: number;
    startNumber: number;
    initialization: string;
    media: string;
    timeline: SegmentTimelineEntry[];
}

export interface Representation {
    id: string;
    bandwidth: number;
    codecs: string;
    width?: number;
    height?: number;
    mimeType: string;
    pssh?: string | null;

    // From <BaseURL> inside Period or inside AdaptationSet
    baseUrl: string;

    segmentTemplate: SegmentTemplate;
}

export interface AdaptationSet {
    contentType: string;
    mimeType: string;
    lang?: string | null;
    pssh?: string | null;

    // BaseURL can exist here too depending on MPD
    baseUrl?: string;

    representations: Representation[];
}

export interface Period {
    id?: string | null;
    start?: number; // seconds (parsed PT0S etc)
    duration?: number; // optional if present
    baseUrl?: string;
    adaptationSets: AdaptationSet[];
}

export interface MPD {
    type: string;
    minimumUpdatePeriod: number | null;
    availabilityStartTime: string | null;
    publishTime: string | null;

    suggestedPresentationDelay?: number | null;
    timeShiftBufferDepth?: number | null;

    periods: Period[];
}

export interface SegReq {
    url: string;
    type: 'audio' | 'video';
    timestamp?: number;
}

export interface SegInfo {
    number: number;
    url: string;
    start: number;
    end: number;
    duration: number;
}
