import {
    MPD,
    Period,
    AdaptationSet,
    Representation,
    SegmentTemplate,
    SegmentTimelineEntry,
} from './types';

export class ManifestFlattener {
    static flatten(mpd: MPD): MPD {
        if (mpd.periods.length <= 1) return mpd;

        const allPeriods = mpd.periods;

        const finalPeriod: Period = {
            baseUrl: allPeriods[0].baseUrl || '',
            adaptationSets: [],
        };

        // Group AdaptationSets by key
        const asMap = new Map<string, AdaptationSet>();

        for (const period of allPeriods) {
            for (const as of period.adaptationSets) {
                const asKey = `${as.mimeType}|${as.lang || ''}|${as.contentType}`;

                if (!asMap.has(asKey)) {
                    asMap.set(asKey, {
                        contentType: as.contentType,
                        mimeType: as.mimeType,
                        lang: as.lang,
                        pssh: as.pssh,
                        baseUrl: as.baseUrl,
                        representations: [],
                    });
                }

                const bucket = asMap.get(asKey)!;

                // group reps by ID
                for (const rep of as.representations) {
                    const existing = bucket.representations.find((r) => r.id === rep.id);

                    if (!existing) {
                        // brand new representation → add it
                        bucket.representations.push({
                            ...rep,
                            segmentTemplate: {
                                ...rep.segmentTemplate,
                                timeline: [...rep.segmentTemplate.timeline],
                            },
                        });
                    } else {
                        // merge segment timelines
                        existing.segmentTemplate.timeline.push(...rep.segmentTemplate.timeline);
                    }
                }
            }
        }

        // merge timelines into continuous lists
        for (const as of asMap.values()) {
            for (const rep of as.representations) {
                rep.segmentTemplate.timeline = ManifestFlattener.mergeSegmentTimelines(
                    rep.segmentTemplate.timeline
                );
            }
        }

        finalPeriod.adaptationSets = Array.from(asMap.values());

        return {
            ...mpd,
            periods: [finalPeriod],
        };
    }

    private static mergeSegmentTimelines(tl: SegmentTimelineEntry[]) {
        const out: SegmentTimelineEntry[] = [];
        let currentT = 0;

        for (const entry of tl) {
            const reps = entry.r != null ? entry.r + 1 : 1;

            let t = entry.t != null ? entry.t : currentT;

            for (let i = 0; i < reps; i++) {
                out.push({ t, d: entry.d, r: 0 });
                t += entry.d;
            }

            currentT = t;
        }

        return out;
    }
}
