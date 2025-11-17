import { MPD, Period, AdaptationSet, Representation, SegmentTemplate } from './types';

export class ManifestParser {
  async fetch(url: string): Promise<MPD> {
    console.log('[INFO] Fetching MPD', url);

    const xml = new DOMParser().parseFromString(await (await fetch(url)).text(), 'application/xml');

    return this.parse(xml);
  }

  private parse(xml: Document): MPD {
    const mpdEl = xml.querySelector('MPD')!;
    const type = mpdEl.getAttribute('type') || 'static';

    const periods = Array.from(xml.getElementsByTagName('Period')).map((p) => this.parsePeriod(p));

    return { type, periods };
  }

  private parsePeriod(p: Element): Period {
    const sets = Array.from(p.getElementsByTagName('AdaptationSet')).map((a) => this.parseAS(a));
    return { adaptationSets: sets };
  }

  private parseAS(a: Element): AdaptationSet {
    const reps = Array.from(a.getElementsByTagName('Representation')).map((r) =>
      this.parseRep(r, a)
    );

    const as: AdaptationSet = {
      contentType: a.getAttribute('contentType') || '',
      mimeType: reps[0]?.mimeType || '',
      lang: a.getAttribute('lang'),
      representations: reps,
    };

    return as;
  }

  private parseRep(r: Element, parent: Element): Representation {
    const tmplEl = parent.querySelector('SegmentTemplate')!;

    const segmentTemplate: SegmentTemplate = {
      timescale: +tmplEl.getAttribute('timescale')! || 1,
      duration: +tmplEl.getAttribute('duration')! || 0,
      startNumber: +tmplEl.getAttribute('startNumber')! || 1,
      initialization: tmplEl.getAttribute('initialization') || '',
      media: tmplEl.getAttribute('media') || '',
      timeline: [],
    };

    const timelineEl = tmplEl.querySelector('SegmentTimeline');
    if (timelineEl) {
      const points = Array.from(timelineEl.getElementsByTagName('S'));
      let currentT = 0;

      points.forEach((s) => {
        const tAttr = s.getAttribute('t');
        const d = Number(s.getAttribute('d'));
        const r = Number(s.getAttribute('r') || '0');

        if (tAttr !== null) {
          currentT = Number(tAttr);
        }

        segmentTemplate.timeline!.push({ t: currentT, d, r });

        currentT += d * (r + 1);
      });
    }

    return {
      id: r.getAttribute('id') || '',
      bandwidth: +r.getAttribute('bandwidth')! || 0,
      codecs: r.getAttribute('codecs') || '',
      width: +r.getAttribute('width')! || 0,
      height: +r.getAttribute('height')! || 0,
      mimeType: r.getAttribute('mimeType') || '',
      segmentTemplate,
    };
  }
}
