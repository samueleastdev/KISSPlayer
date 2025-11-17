var KissPlayer = (function (exports) {
  'use strict';

  class ManifestParser {
      async fetch(url) {
          console.log('[INFO] Fetching MPD', url);
          const xml = new DOMParser().parseFromString(await (await fetch(url)).text(), 'application/xml');
          return this.parse(xml);
      }
      parse(xml) {
          const mpdEl = xml.querySelector('MPD');
          const type = mpdEl.getAttribute('type') || 'static';
          const periods = Array.from(xml.getElementsByTagName('Period')).map((p) => this.parsePeriod(p));
          return { type, periods };
      }
      parsePeriod(p) {
          const sets = Array.from(p.getElementsByTagName('AdaptationSet')).map((a) => this.parseAS(a));
          return { adaptationSets: sets };
      }
      parseAS(a) {
          var _a;
          const reps = Array.from(a.getElementsByTagName('Representation')).map((r) => this.parseRep(r, a));
          const as = {
              contentType: a.getAttribute('contentType') || '',
              mimeType: ((_a = reps[0]) === null || _a === void 0 ? void 0 : _a.mimeType) || '',
              lang: a.getAttribute('lang'),
              representations: reps,
          };
          return as;
      }
      parseRep(r, parent) {
          const tmplEl = parent.querySelector('SegmentTemplate');
          const segmentTemplate = {
              timescale: +tmplEl.getAttribute('timescale') || 1,
              duration: +tmplEl.getAttribute('duration') || 0,
              startNumber: +tmplEl.getAttribute('startNumber') || 1,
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
                  segmentTemplate.timeline.push({ t: currentT, d, r });
                  currentT += d * (r + 1);
              });
          }
          return {
              id: r.getAttribute('id') || '',
              bandwidth: +r.getAttribute('bandwidth') || 0,
              codecs: r.getAttribute('codecs') || '',
              width: +r.getAttribute('width') || 0,
              height: +r.getAttribute('height') || 0,
              mimeType: r.getAttribute('mimeType') || '',
              segmentTemplate,
          };
      }
  }

  class AdaptationSetManager {
      constructor(mpd) {
          this.mpd = mpd;
      }
      getVideo() {
          const sets = this.mpd.periods[0].adaptationSets;
          const set = sets.find((s) => s.mimeType.includes('video')) || sets.find((s) => s.contentType === 'video');
          if (!set)
              throw new Error('No video adaptation set found');
          return set.representations[0];
      }
      getAudio() {
          const sets = this.mpd.periods[0].adaptationSets;
          const set = sets.find((s) => s.mimeType.includes('audio')) || sets.find((s) => s.contentType === 'audio');
          if (!set)
              throw new Error('No audio adaptation set found');
          return set.representations[0];
      }
      selectLowestBitrateVideo() {
          const sets = this.mpd.periods[0].adaptationSets;
          const video = sets.find((s) => s.mimeType.includes('video')) || sets.find((s) => s.contentType === 'video');
          if (!video)
              throw new Error('No video representation');
          return video.representations.reduce((a, b) => (a.bandwidth < b.bandwidth ? a : b));
      }
  }

  class VodSegmentTracker {
      constructor(video, audio, baseUrl) {
          this.videoList = [];
          this.audioList = [];
          this.videoPos = 0;
          this.audioPos = 0;
          this.videoRep = video;
          this.audioRep = audio;
          this.baseUrl = baseUrl;
          this.videoList = this.expand(video);
          this.audioList = this.expand(audio);
          console.log('[VOD] Total video segments:', this.videoList.length);
          console.log('[VOD] Total audio segments:', this.audioList.length);
      }
      expand(rep) {
          var _a;
          const tmpl = rep.segmentTemplate;
          const timeline = tmpl.timeline || [];
          const out = [];
          let number = tmpl.startNumber;
          for (const entry of timeline) {
              const repeatCount = ((_a = entry.r) !== null && _a !== void 0 ? _a : 0) + 1;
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
      getInitSegments() {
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
      getNextSegments(count = 4) {
          const out = [];
          for (let i = 0; i < count; i++) {
              if (this.videoPos >= this.videoList.length)
                  break;
              if (this.audioPos >= this.audioList.length)
                  break;
              out.push({ type: 'video', url: this.videoList[this.videoPos].url });
              out.push({ type: 'audio', url: this.audioList[this.audioPos].url });
              this.videoPos++;
              this.audioPos++;
          }
          return out;
      }
      forceLowest() { }
  }

  class SegmentTrackerBase {
      constructor(videoRep, audioRep, baseUrl) {
          this.videoRep = videoRep;
          this.audioRep = audioRep;
          this.baseUrl = baseUrl;
      }
      build(rep, num) {
          return this.baseUrl + rep.segmentTemplate.media.replace('$Number$', num.toString());
      }
      forceLowest() { }
  }

  class LiveSegmentTracker extends SegmentTrackerBase {
      getLiveNumber() {
          const segDur = this.videoRep.segmentTemplate.duration / this.videoRep.segmentTemplate.timescale;
          return this.videoRep.segmentTemplate.startNumber + Math.floor(12 / segDur);
      }
      getInitSegments() {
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
      getNextSegments() {
          const live = this.getLiveNumber();
          return [
              {
                  url: this.build(this.videoRep, live),
                  type: 'video',
              },
              {
                  url: this.build(this.audioRep, live),
                  type: 'audio',
              },
          ];
      }
  }

  class MediaSourceController {
      constructor(video) {
          this.video = video;
      }
      create(onOpen) {
          const ms = new MediaSource();
          this.video.src = URL.createObjectURL(ms);
          ms.addEventListener('sourceopen', () => onOpen(ms), { once: true });
      }
  }

  class BufferManager {
      constructor(video) {
          this.video = video;
      }
      init(ms, vcodec, acodec) {
          this.videoSB = ms.addSourceBuffer(`video/mp4; codecs="${vcodec}"`);
          this.audioSB = ms.addSourceBuffer(`audio/mp4; codecs="${acodec}"`);
      }
      wait(sb) {
          return new Promise((resolve) => {
              if (!sb.updating)
                  return resolve();
              sb.addEventListener('updateend', () => resolve(), { once: true });
          });
      }
      async append(data, type) {
          const sb = type === 'video' ? this.videoSB : this.audioSB;
          await this.wait(sb);
          sb.appendBuffer(data);
          await this.wait(sb);
      }
  }

  class AbrController {
      constructor() { }
  }

  class KissPlayer {
      constructor(video) {
          this.video = video;
          this.parser = new ManifestParser();
          this.tracker = null;
          this.baseUrl = '';
          this.isLive = false;
          this.mse = new MediaSourceController(video);
          this.bufferManager = new BufferManager(video);
          this.abr = new AbrController();
      }
      async load(manifestUrl) {
          console.log('[INFO] Load', manifestUrl);
          const mpd = await this.parser.fetch(manifestUrl);
          this.baseUrl = manifestUrl.substring(0, manifestUrl.lastIndexOf('/') + 1);
          this.isLive = mpd.type === 'dynamic';
          const sets = new AdaptationSetManager(mpd);
          const audio = sets.getAudio();
          sets.getVideo();
          const lowestVideo = sets.selectLowestBitrateVideo();
          this.tracker = this.isLive
              ? new LiveSegmentTracker(lowestVideo, audio, this.baseUrl)
              : new VodSegmentTracker(lowestVideo, audio, this.baseUrl);
          this.mse.create(async (mediaSource) => {
              this.bufferManager.init(mediaSource, lowestVideo.codecs, audio.codecs);
              await this.loadInit();
              await this.loadStartupSegments();
              this.video.play();
              if (this.isLive) {
                  this.startLivePolling();
              }
              else {
                  this.startVodPolling();
              }
              this.startAbrMonitor();
          });
      }
      async loadInit() {
          if (!this.tracker)
              return;
          const initList = this.tracker.getInitSegments();
          for (const seg of initList) {
              const data = await fetch(seg.url).then((r) => r.arrayBuffer());
              await this.bufferManager.append(data, seg.type);
          }
      }
      async loadStartupSegments() {
          if (!this.tracker)
              return;
          const segs = this.isLive ? this.tracker.getNextSegments() : this.tracker.getNextSegments(4);
          for (const seg of segs) {
              const data = await fetch(seg.url).then((r) => r.arrayBuffer());
              await this.bufferManager.append(data, seg.type);
          }
      }
      startVodPolling() {
          setInterval(async () => {
              if (!this.tracker || this.isLive)
                  return;
              const segs = this.tracker.getNextSegments(4);
              if (segs.length === 0)
                  return;
              for (const seg of segs) {
                  const data = await fetch(seg.url).then((r) => r.arrayBuffer());
                  await this.bufferManager.append(data, seg.type);
              }
          }, 500);
      }
      startLivePolling() {
          setInterval(async () => {
              if (!this.tracker)
                  return;
              const segs = this.tracker.getNextSegments();
              for (const seg of segs) {
                  const data = await fetch(seg.url).then((r) => r.arrayBuffer());
                  await this.bufferManager.append(data, seg.type);
              }
          }, 3000);
      }
      startAbrMonitor() {
          setInterval(async () => {
              const buffer = this.video.buffered.length
                  ? this.video.buffered.end(0) - this.video.currentTime
                  : 0;
              if (buffer < 3 && this.tracker) {
                  console.log('[ABR] Buffer low => switching to lowest bitrate');
                  this.tracker.forceLowest();
              }
          }, 1000);
      }
  }
  window.KissPlayer = KissPlayer;

  exports.KissPlayer = KissPlayer;

  return exports;

})({});
//# sourceMappingURL=kissplayer.js.map
