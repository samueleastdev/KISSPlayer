import { MPD, Period, Representation, SegmentTimelineEntry } from './types';

export class PeriodFilter {
    static filter(mpd: MPD): MPD {
        if (!mpd.periods.length) return mpd;

        const window = mpd.timeShiftBufferDepth || 3600;

        // 1. Compute the live edge (max end time across all segments in all periods)
        const liveEdge = PeriodFilter.findLiveEdge(mpd);

        // 2. Compute the earliest valid period start
        const windowStart = liveEdge - window;

        // 3. Filter periods by start time
        const filteredPeriods = mpd.periods.filter((p) => {
            const startTime = p.start ?? 0;
            return startTime >= windowStart;
        });

        // 4. Trim segments inside each remaining period
        const trimmedPeriods = filteredPeriods.map((p) =>
            PeriodFilter.trimPeriod(p, windowStart, liveEdge)
        );

        return {
            ...mpd,
            periods: trimmedPeriods,
        };
    }

    // ---------------------------------------------------------
    // (1) Find LIVE EDGE
    // ---------------------------------------------------------
    private static findLiveEdge(mpd: MPD): number {
        let max = 0;

        for (const p of mpd.periods) {
            for (const as of p.adaptationSets) {
                for (const rep of as.representations) {
                    const tl = rep.segmentTemplate.timeline;

                    for (const entry of tl) {
                        const duration = entry.d / rep.segmentTemplate.timescale;
                        const start = (entry.t || 0) / rep.segmentTemplate.timescale;
                        const end = start + duration;

                        if (end > max) max = end;
                    }
                }
            }
        }

        return max;
    }

    // ---------------------------------------------------------
    // (2) Trim all segments inside a period to only include
    //     segments in the sliding buffer window
    // ---------------------------------------------------------
    private static trimPeriod(period: Period, windowStart: number, liveEdge: number): Period {
        const newPeriod: Period = {
            ...period,
            adaptationSets: period.adaptationSets.map((as) => ({
                ...as,
                representations: as.representations.map((rep) => ({
                    ...rep,
                    segmentTemplate: {
                        ...rep.segmentTemplate,
                        timeline: PeriodFilter.trimTimeline(rep, windowStart, liveEdge),
                    },
                })),
            })),
        };

        return newPeriod;
    }

    // ---------------------------------------------------------
    // (3) Trim the SegmentTimeline inside a single representation
    // ---------------------------------------------------------
    private static trimTimeline(
        rep: Representation,
        windowStart: number,
        liveEdge: number
    ): SegmentTimelineEntry[] {
        const scale = rep.segmentTemplate.timescale;

        return rep.segmentTemplate.timeline.filter((entry) => {
            const start = (entry.t || 0) / scale;
            const end = start + entry.d / scale;

            // Keep only segments that overlap with buffer window
            return end >= windowStart && start <= liveEdge;
        });
    }
}
