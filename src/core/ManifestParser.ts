import {
    MPD,
    Period,
    AdaptationSet,
    Representation,
    SegmentTemplate,
    SegmentTimelineEntry,
} from './types';

const MPD_NS = 'urn:mpeg:dash:schema:mpd:2011';

export class ManifestParser {
    async fetch(url: string): Promise<MPD> {
        const text = await (await fetch(url)).text();
        const xml = new DOMParser().parseFromString(text, 'application/xml');
        return this.parseMPD(xml);
    }

    private parseMPD(xml: Document): MPD {
        const mpd = xml.getElementsByTagNameNS(MPD_NS, 'MPD')[0];
        if (!mpd) throw new Error('Invalid MPD');

        const periods = this.getDirectChildren(mpd, 'Period').map((p) => this.parsePeriod(mpd, p));

        return {
            type: mpd.getAttribute('type') || 'static',
            minimumUpdatePeriod: this.parseDuration(mpd.getAttribute('minimumUpdatePeriod')),
            availabilityStartTime: mpd.getAttribute('availabilityStartTime'),
            publishTime: mpd.getAttribute('publishTime'),
            suggestedPresentationDelay: this.parseDuration(
                mpd.getAttribute('suggestedPresentationDelay')
            ),
            timeShiftBufferDepth: this.parseDuration(mpd.getAttribute('timeShiftBufferDepth')),
            periods,
        };
    }

    private parsePeriod(root: Element, p: Element): Period {
        const periodBase = this.getBaseURL(p) || this.getBaseURL(root) || '';

        const adaptationSets = this.getDirectChildren(p, 'AdaptationSet').map((as) =>
            this.parseAdaptationSet(as, periodBase)
        );

        return {
            id: p.getAttribute('id'),
            start: this.parseDuration(p.getAttribute('start')),
            duration: this.parseDuration(p.getAttribute('duration')),
            baseUrl: periodBase,
            adaptationSets,
        };
    }

    private parseAdaptationSet(as: Element, inheritedBase: string): AdaptationSet {
        const asBase = this.getBaseURL(as) || inheritedBase;

        const reps = this.getDirectChildren(as, 'Representation').map((r) =>
            this.parseRepresentation(r, as, asBase)
        );

        return {
            contentType: as.getAttribute('contentType') || '',
            mimeType: as.getAttribute('mimeType') || reps[0]?.mimeType || '',
            lang: as.getAttribute('lang'),
            pssh: this.extractPSSH(as),
            baseUrl: asBase,
            representations: reps,
        };
    }

    private parseRepresentation(
        r: Element,
        parent: Element,
        inheritedBase: string
    ): Representation {
        const repId = r.getAttribute('id') || '';
        const baseUrl = this.getBaseURL(r) || inheritedBase;
        const tmpl =
            this.getDirectChildren(r, 'SegmentTemplate')[0] ||
            this.getDirectChildren(parent, 'SegmentTemplate')[0];

        return {
            id: repId,
            bandwidth: Number(r.getAttribute('bandwidth') || 0),
            codecs: r.getAttribute('codecs') || '',
            width: Number(r.getAttribute('width') || 0),
            height: Number(r.getAttribute('height') || 0),
            mimeType: r.getAttribute('mimeType') || parent.getAttribute('mimeType') || '',
            pssh: this.extractPSSH(r),
            baseUrl,
            segmentTemplate: tmpl ? this.parseSegmentTemplate(tmpl, repId) : this.defaultTemplate(),
        };
    }

    private parseSegmentTemplate(tmpl: Element, repId: string): SegmentTemplate {
        const timescale = Number(tmpl.getAttribute('timescale') || 1);
        const startNumber = Number(tmpl.getAttribute('startNumber') || 1);

        const initialization = (tmpl.getAttribute('initialization') || '').replace(
            '$RepresentationID$',
            repId
        );
        const media = (tmpl.getAttribute('media') || '').replace('$RepresentationID$', repId);

        const timelineNode = this.getDirectChildren(tmpl, 'SegmentTimeline')[0];
        const timeline: SegmentTimelineEntry[] = [];

        if (timelineNode) {
            let currentT = 0;
            for (const s of this.getDirectChildren(timelineNode, 'S')) {
                const d = Number(s.getAttribute('d') || 0);
                const r = Number(s.getAttribute('r') || 0);
                const tAttr = s.getAttribute('t');

                if (tAttr != null) currentT = Number(tAttr);

                timeline.push({ t: currentT, d, r });
                currentT += d * (r + 1);
            }
        }

        return {
            timescale,
            startNumber,
            initialization,
            media,
            timeline,
        };
    }

    private getDirectChildren(el: Element, tag: string): Element[] {
        return Array.from(el.children).filter((n) => n.localName === tag);
    }

    private getBaseURL(el: Element): string | null {
        const b = this.getDirectChildren(el, 'BaseURL')[0];
        return b ? b.textContent?.trim() || '' : null;
    }

    private extractPSSH(el: Element): string | null {
        const cps = el.getElementsByTagNameNS('*', 'ContentProtection');
        for (const cp of Array.from(cps)) {
            const scheme = cp.getAttribute('schemeIdUri') || '';
            if (scheme.includes('edef8ba9')) {
                const pssh = cp.getElementsByTagNameNS('*', 'pssh')[0];
                return pssh?.textContent?.trim() || null;
            }
        }
        return null;
    }

    private defaultTemplate(): SegmentTemplate {
        return {
            timescale: 1,
            startNumber: 1,
            initialization: '',
            media: '',
            timeline: [],
        };
    }

    private parseDuration(str: string | null): number | null {
        if (!str) return null;
        const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(?:\.(\d+))?S)?/.exec(str);
        if (!m) return null;
        return (
            Number(m[1] || 0) * 3600 +
            Number(m[2] || 0) * 60 +
            Number(m[3] || 0) +
            Number('0.' + (m[4] || '0'))
        );
    }
}
