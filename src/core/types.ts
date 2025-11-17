export interface SegmentTimelineEntry {
  t: number;
  d: number;
  r?: number;
}

export interface SegmentTemplate {
  timescale: number;
  duration: number;
  startNumber: number;
  initialization: string;
  media: string;
  timeline: SegmentTimelineEntry[];
}

export interface Representation {
  id: string;
  bandwidth: number;
  codecs: string;
  width: number;
  height: number;
  mimeType: string;
  segmentTemplate: SegmentTemplate;
}

export interface AdaptationSet {
  contentType?: string;
  mimeType: string;
  lang: string | null;
  representations: Representation[];
}

export interface Period {
  adaptationSets: AdaptationSet[];
}

export interface MPD {
  type: string;
  periods: Period[];
}

export interface SegmentRequest {
  url: string;
  type: 'video' | 'audio';
}
