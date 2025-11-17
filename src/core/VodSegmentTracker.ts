import { Representation } from './types';

export interface SegReq {
  url: string;
  type: 'audio' | 'video';
}

export class VodSegmentTracker {
  private videoRep: Representation;
  private audioRep: Representation;
  private baseUrl: string;

  private videoList: { number: number; url: string }[] = [];
  private audioList: { number: number; url: string }[] = [];

  private videoPos = 0;
  private audioPos = 0;

  constructor(video: Representation, audio: Representation, baseUrl: string) {
    this.videoRep = video;
    this.audioRep = audio;
    this.baseUrl = baseUrl;

    this.videoList = this.expand(video);
    this.audioList = this.expand(audio);

    console.log('[VOD] Total video segments:', this.videoList.length);
    console.log('[VOD] Total audio segments:', this.audioList.length);
  }

  private expand(rep: Representation) {
    const tmpl = rep.segmentTemplate;
    const timeline = tmpl.timeline || [];

    const out: { number: number; url: string }[] = [];
    let number = tmpl.startNumber;

    for (const entry of timeline) {
      const repeatCount = (entry.r ?? 0) + 1;

      for (let i = 0; i < repeatCount; i++) {
        out.push({
          number,
          url: this.baseUrl + tmpl.media.replace('$Number$', String(number)),
        });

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

  forceLowest() {}
}
