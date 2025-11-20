import { MPD, Representation, AdaptationSet } from './types';

export class AdaptationSetManager {
  private videoSet: AdaptationSet | null = null;
  private audioSet: AdaptationSet | null = null;

  constructor(private mpd: MPD) {
    const sets = this.mpd.periods[0].adaptationSets;

    this.videoSet =
      sets.find((s) => s.mimeType.includes('video')) ||
      sets.find((s) => s.contentType === 'video') ||
      null;

    this.audioSet =
      sets.find((s) => s.mimeType.includes('audio')) ||
      sets.find((s) => s.contentType === 'audio') ||
      null;

    if (!this.videoSet) throw new Error('No video adaptation set found');
    if (!this.audioSet) throw new Error('No audio adaptation set found');
  }

  getVideo(): Representation {
    return this.videoSet!.representations[0];
  }

  getAudio(): Representation {
    return this.audioSet!.representations[0];
  }

  getAllVideoReps(): Representation[] {
    return this.videoSet!.representations.slice();
  }

  selectLowestBitrateVideo(): Representation {
    const reps = this.videoSet!.representations;
    return reps.reduce((a, b) => (a.bandwidth < b.bandwidth ? a : b));
  }

  selectHighestBitrateVideo(): Representation {
    const reps = this.videoSet!.representations;
    return reps.reduce((a, b) => (a.bandwidth > b.bandwidth ? a : b));
  }
}
