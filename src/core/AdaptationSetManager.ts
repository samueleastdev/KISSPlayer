import { MPD, Representation, AdaptationSet } from './types';
export class AdaptationSetManager {
  constructor(private mpd: MPD) {}

  getVideo(): Representation {
    const sets = this.mpd.periods[0].adaptationSets;

    const set =
      sets.find((s) => s.mimeType.includes('video')) || sets.find((s) => s.contentType === 'video');

    if (!set) throw new Error('No video adaptation set found');
    return set.representations[0];
  }

  getAudio(): Representation {
    const sets = this.mpd.periods[0].adaptationSets;

    const set =
      sets.find((s) => s.mimeType.includes('audio')) || sets.find((s) => s.contentType === 'audio');

    if (!set) throw new Error('No audio adaptation set found');
    return set.representations[0];
  }

  selectLowestBitrateVideo(): Representation {
    const sets = this.mpd.periods[0].adaptationSets;
    const video =
      sets.find((s) => s.mimeType.includes('video')) || sets.find((s) => s.contentType === 'video');

    if (!video) throw new Error('No video representation');

    return video.representations.reduce((a, b) => (a.bandwidth < b.bandwidth ? a : b));
  }
}
