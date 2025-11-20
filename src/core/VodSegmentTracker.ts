import { IAbrTracker } from './TrackerInterfaces';
import { Representation } from './types';

export interface SegReq {
  url: string;
  type: 'audio' | 'video';
}

export class VodSegmentTracker implements IAbrTracker {
  private videoRep: Representation;
  private audioRep: Representation;
  private baseUrl: string;

  private videoList: { number: number; url: string; start: number; end: number }[] = [];
  private audioList: { number: number; url: string; start: number; end: number }[] = [];

  private allVideoReps: Representation[];

  private videoPos = 0;
  private audioPos = 0;

  constructor(
    video: Representation,
    audio: Representation,
    baseUrl: string,
    allVideos?: Representation[]
  ) {
    this.videoRep = video;
    this.audioRep = audio;
    this.baseUrl = baseUrl;
    this.allVideoReps = allVideos || [video];

    this.videoList = this.expand(video);
    this.audioList = this.expand(audio);
  }

  private expand(rep: Representation) {
    const tmpl = rep.segmentTemplate;
    const timeline = tmpl.timeline || [];

    // timescale is correct on template
    const timescale = Number(tmpl.timescale);

    console.log('[VOD] expand(): timescale=', timescale);

    const out: { number: number; url: string; start: number; end: number }[] = [];

    let number = tmpl.startNumber;
    let currentTime = 0;

    for (const entry of timeline) {
      const repeat = (entry.r ?? 0) + 1;
      const entryStart = entry.t !== undefined ? Number(entry.t) / timescale : currentTime;

      const segDuration = Number(entry.d) / timescale;

      currentTime = entryStart;

      for (let i = 0; i < repeat; i++) {
        const start = currentTime;
        const end = start + segDuration;

        const url = this.baseUrl + tmpl.media.replace('$Number$', String(number));

        out.push({ number, url, start, end });

        currentTime = end;
        number++;
      }
    }

    return out;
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

  getNextSegments(count = 4): SegReq[] {
    const out: SegReq[] = [];

    for (let i = 0; i < count; i++) {
      if (this.videoPos >= this.videoList.length) break;
      if (this.audioPos >= this.audioList.length) break;

      out.push({ type: 'video', url: this.videoList[this.videoPos].url });
      out.push({ type: 'audio', url: this.audioList[this.audioPos].url });

      this.videoPos++;
      this.audioPos++;
    }

    return out;
  }

  getVideoRepresentations() {
    return this.allVideoReps;
  }

  getCurrentRep() {
    return this.videoRep;
  }

  resetTo(time: number) {
    const epsilon = 0.001;

    let index = this.videoList.findIndex(
      (s) => time + epsilon >= s.start && time < s.end + epsilon
    );

    if (index === -1) {
      console.warn('[VOD] Could not find segment for time', time, 'using last segment');
      index = this.videoList.length - 1;
    }

    this.videoPos = index;
    this.audioPos = index;

    console.log('[VOD] Reset to time:', time, 'segment index:', index);
  }

  switchTo(rep: Representation) {
    this.videoRep = rep;
    this.videoList = this.expand(rep);
  }

  forceLowest() {}
}
