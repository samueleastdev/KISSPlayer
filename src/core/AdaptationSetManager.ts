import { MPD, AdaptationSet, Representation } from './types';

export class AdaptationSetManager {
    private mpd: MPD | null = null;

    private videoSet: AdaptationSet | null = null;
    private audioSet: AdaptationSet | null = null;

    constructor() {}

    load(mpd: MPD) {
        this.mpd = mpd;

        const sets = mpd.periods[0].adaptationSets;

        this.videoSet =
            sets.find((s) => s.mimeType.includes('video')) ||
            sets.find((s) => s.contentType === 'video') ||
            null;

        this.audioSet =
            sets.find((s) => s.mimeType.includes('audio')) ||
            sets.find((s) => s.contentType === 'audio') ||
            null;
    }

    destroy() {
        this.mpd = null;
        this.videoSet = null;
        this.audioSet = null;
    }

    getVideoReps(): Representation[] {
        return this.videoSet?.representations ?? [];
    }

    getAudioRep(): Representation {
        if (!this.audioSet?.representations.length) {
            throw new Error('No audio representations found');
        }
        return this.audioSet.representations[0];
    }

    getWidevinePssh(): string | null {
        return this.videoSet?.pssh || this.audioSet?.pssh || null;
    }
}
