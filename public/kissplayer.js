var KissPlayer = (function (exports) {
  'use strict';

  class ManifestParser {
      async fetch(url) {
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
          this.videoSet = null;
          this.audioSet = null;
          const sets = this.mpd.periods[0].adaptationSets;
          this.videoSet =
              sets.find((s) => s.mimeType.includes('video')) ||
                  sets.find((s) => s.contentType === 'video') ||
                  null;
          this.audioSet =
              sets.find((s) => s.mimeType.includes('audio')) ||
                  sets.find((s) => s.contentType === 'audio') ||
                  null;
          if (!this.videoSet)
              throw new Error('No video adaptation set found');
          if (!this.audioSet)
              throw new Error('No audio adaptation set found');
      }
      getVideo() {
          return this.videoSet.representations[0];
      }
      getAudio() {
          return this.audioSet.representations[0];
      }
      getAllVideoReps() {
          return this.videoSet.representations.slice();
      }
      selectLowestBitrateVideo() {
          const reps = this.videoSet.representations;
          return reps.reduce((a, b) => (a.bandwidth < b.bandwidth ? a : b));
      }
      selectHighestBitrateVideo() {
          const reps = this.videoSet.representations;
          return reps.reduce((a, b) => (a.bandwidth > b.bandwidth ? a : b));
      }
  }

  class VodSegmentTracker {
      constructor(video, audio, baseUrl, allVideos) {
          this.videoList = [];
          this.audioList = [];
          this.videoPos = 0;
          this.audioPos = 0;
          this.videoRep = video;
          this.audioRep = audio;
          this.baseUrl = baseUrl;
          this.allVideoReps = allVideos || [video];
          this.videoList = this.expand(video);
          this.audioList = this.expand(audio);
      }
      expand(rep) {
          var _a;
          const tmpl = rep.segmentTemplate;
          const timeline = tmpl.timeline || [];
          // timescale is correct on template
          const timescale = Number(tmpl.timescale);
          console.log('[VOD] expand(): timescale=', timescale);
          const out = [];
          let number = tmpl.startNumber;
          let currentTime = 0;
          for (const entry of timeline) {
              const repeat = ((_a = entry.r) !== null && _a !== void 0 ? _a : 0) + 1;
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
      getVideoRepresentations() {
          return this.allVideoReps;
      }
      getCurrentRep() {
          return this.videoRep;
      }
      resetTo(time) {
          const epsilon = 0.001;
          let index = this.videoList.findIndex((s) => time + epsilon >= s.start && time < s.end + epsilon);
          if (index === -1) {
              console.warn('[VOD] Could not find segment for time', time, 'using last segment');
              index = this.videoList.length - 1;
          }
          this.videoPos = index;
          this.audioPos = index;
          console.log('[VOD] Reset to time:', time, 'segment index:', index);
      }
      switchTo(rep) {
          this.videoRep = rep;
          this.videoList = this.expand(rep);
      }
      forceLowest() { }
  }

  class LiveSegmentTracker {
      constructor(video, audio, baseUrl) {
          this.segmentDurationSec = 0;
          this.segmentsAvailable = 0;
          this.videoRep = video;
          this.audioRep = audio;
          this.baseUrl = baseUrl;
          const tmpl = video.segmentTemplate;
          this.timeline = tmpl.timeline;
          this.timescale = tmpl.timescale;
          this.startNumber = tmpl.startNumber;
          this.segmentDurationSec = tmpl.timeline[0].d / tmpl.timescale;
          this.segmentsAvailable = this.computeTotalSegments();
          console.log('[LIVE] Segment duration:', this.segmentDurationSec);
          console.log('[LIVE] Timeline segments:', this.segmentsAvailable);
      }
      computeTotalSegments() {
          var _a;
          let total = 0;
          for (const entry of this.timeline) {
              const repeat = ((_a = entry.r) !== null && _a !== void 0 ? _a : 0) + 1;
              total += repeat;
          }
          return total;
      }
      getLiveSegmentNumber() {
          performance.now();
          const behindSegments = 3;
          const liveEdgeNumber = this.startNumber + this.segmentsAvailable - 1;
          const safeNumber = Math.max(this.startNumber, liveEdgeNumber - behindSegments);
          return safeNumber;
      }
      build(rep, number) {
          return this.baseUrl + rep.segmentTemplate.media.replace('$Number$', String(number));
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
          const number = this.getLiveSegmentNumber();
          console.log('[LIVE] streaming segment', number);
          return [
              { url: this.build(this.videoRep, number), type: 'video' },
              { url: this.build(this.audioRep, number), type: 'audio' },
          ];
      }
      getVideoRepresentations() {
          return [this.videoRep];
      }
      getCurrentRep() {
          return this.videoRep;
      }
      resetTo(_time) {
          console.log('[LIVE] Reset ignored. Live content cannot seek.');
      }
      switchTo(rep) {
          console.log('[LIVE] Switched video rep to', rep.bandwidth);
          this.videoRep = rep;
      }
      forceLowest() {
          console.log('[LIVE] forceLowest ignored for now');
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

  class EventEmitter {
      constructor() {
          this.listeners = {};
      }
      on(event, fn) {
          if (!this.listeners[event])
              this.listeners[event] = [];
          this.listeners[event].push(fn);
      }
      emit(event, payload) {
          const list = this.listeners[event];
          if (!list)
              return;
          for (const fn of list)
              fn(payload);
      }
  }

  class Logger {
      constructor(prefix, color = 'white') {
          this.localLevel = null;
          this.prefix = prefix;
          this.color = color;
      }
      static setGlobalLevel(level) {
          Logger.globalLevel = level;
      }
      setDebugLevel(level) {
          this.localLevel = level;
      }
      get level() {
          return this.localLevel !== null ? this.localLevel : Logger.globalLevel;
      }
      style() {
          return `color:${this.color}; font-weight:bold;`;
      }
      shouldLog(type) {
          const order = { none: 0, error: 1, warn: 2, info: 3 };
          return order[type] <= order[this.level];
      }
      info(...msg) {
          if (!this.shouldLog('info'))
              return;
          console.log(`%c[${this.prefix}]`, this.style(), ...msg);
      }
      warn(...msg) {
          if (!this.shouldLog('warn'))
              return;
          console.warn(`%c[${this.prefix}]`, this.style(), ...msg);
      }
      error(...msg) {
          if (!this.shouldLog('error'))
              return;
          console.error(`%c[${this.prefix}]`, this.style(), ...msg);
      }
  }
  Logger.globalLevel = 'info';

  class BufferManager {
      constructor(video) {
          this.video = video;
          this.events = new EventEmitter();
          this.log = new Logger('Buffer', 'lightgreen');
      }
      on(event, fn) {
          this.events.on(event, fn);
      }
      init(ms, vcodec, acodec) {
          this.videoSB = ms.addSourceBuffer(`video/mp4; codecs="${vcodec}"`);
          this.audioSB = ms.addSourceBuffer(`audio/mp4; codecs="${acodec}"`);
          this.log.info('SourceBuffers created');
      }
      wait(sb) {
          return new Promise((resolve) => {
              if (!sb.updating)
                  return resolve();
              sb.addEventListener('updateend', () => resolve(), { once: true });
          });
      }
      emitBufferUpdate(type) {
          const buf = type === 'video' ? this.videoSB : this.audioSB;
          const ranges = [];
          for (let i = 0; i < buf.buffered.length; i++) {
              ranges.push({
                  start: buf.buffered.start(i),
                  end: buf.buffered.end(i),
              });
          }
          this.events.emit('buffer:update', {
              type,
              bufferedRanges: ranges,
          });
      }
      async append(data, type) {
          const sb = type === 'video' ? this.videoSB : this.audioSB;
          this.events.emit('buffer:append:start', {
              type,
              sizeBytes: data.byteLength,
          });
          await this.wait(sb);
          try {
              sb.appendBuffer(data);
          }
          catch (err) {
              this.log.error('appendBuffer failed', err);
              this.events.emit('buffer:error', { type, error: err });
              return;
          }
          await this.wait(sb);
          this.events.emit('buffer:append:end', {
              type,
              sizeBytes: data.byteLength,
          });
          this.emitBufferUpdate(type);
      }
      async clearAll() {
          const clear = async (sb, type) => {
              if (!sb.buffered || sb.buffered.length === 0)
                  return;
              await this.wait(sb);
              this.events.emit('buffer:clear:start', { type });
              return new Promise((resolve) => {
                  if (!sb.buffered || sb.buffered.length === 0)
                      return resolve();
                  const start = sb.buffered.start(0);
                  const end = sb.buffered.end(0);
                  const onClear = () => {
                      sb.removeEventListener('updateend', onClear);
                      this.events.emit('buffer:clear:end', { type });
                      resolve();
                  };
                  sb.addEventListener('updateend', onClear, { once: true });
                  try {
                      sb.remove(start, end);
                  }
                  catch (err) {
                      this.log.warn('remove() failed, retrying...', err);
                      this.events.emit('buffer:error', { type, error: err });
                      setTimeout(async () => {
                          await this.wait(sb);
                          try {
                              sb.remove(start, end);
                          }
                          catch (err2) {
                              this.log.error('remove() failed again', err2);
                              this.events.emit('buffer:error', { type, error: err2 });
                          }
                      }, 20);
                      resolve();
                  }
              });
          };
          await clear(this.videoSB, 'video');
          await clear(this.audioSB, 'audio');
      }
  }

  class ThroughputEstimator {
      constructor() {
          this.estimate = 0;
          this.alpha = 0.75;
      }
      report(bytes, seconds) {
          if (seconds <= 0)
              return;
          const bandwidth = bytes / seconds;
          if (this.estimate === 0) {
              this.estimate = bandwidth;
          }
          else {
              this.estimate = this.alpha * bandwidth + (1 - this.alpha) * this.estimate;
          }
      }
      getEstimate() {
          return this.estimate;
      }
  }

  class AbrController {
      constructor() {
          this.estimator = new ThroughputEstimator();
          this.safety = 0.85;
          this.events = new EventEmitter();
          this.log = new Logger('ABR', 'dodgerblue');
      }
      on(event, fn) {
          this.events.on(event, fn);
      }
      reportDownload(bytes, seconds) {
          this.log.info('download:', bytes, 'bytes in', seconds.toFixed(3), 'sec');
          this.estimator.report(bytes, seconds);
          this.events.emit('download', { bytes, seconds });
      }
      chooseRepresentation(reps, current) {
          const est = this.estimator.getEstimate();
          if (!est) {
              const decision = { rep: current, reason: 'no_estimate_yet' };
              this.events.emit('decision', decision);
              return decision;
          }
          const safe = est * this.safety;
          this.log.info('estimated throughput:', est.toFixed(0), 'safe:', safe.toFixed(0));
          const sorted = reps.slice().sort((a, b) => a.bandwidth - b.bandwidth);
          let chosen = sorted[0];
          for (const rep of sorted) {
              if (rep.bandwidth < safe)
                  chosen = rep;
          }
          const decision = {
              rep: chosen,
              reason: chosen.id !== current.id
                  ? 'throughput_' + (chosen.bandwidth > current.bandwidth ? 'up' : 'down')
                  : 'stay',
          };
          this.events.emit('decision', decision);
          return decision;
      }
  }

  async function fetchWithTiming(url) {
      const start = performance.now();
      const res = await fetch(url);
      const data = await res.arrayBuffer();
      const end = performance.now();
      const seconds = (end - start) / 1000;
      const bytes = data.byteLength;
      return { data, bytes, seconds };
  }

  class SimpleIntervalStrategy {
      constructor(tracker, bufferManager, video, abr) {
          this.tracker = tracker;
          this.bufferManager = bufferManager;
          this.video = video;
          this.abr = abr;
          this.interval = null;
          this.log = new Logger('BufferStrategy', 'lightblue');
      }
      start() {
          this.log.info('Starting simple interval strategy');
          this.interval = setInterval(async () => {
              const segs = this.tracker.getNextSegments(4);
              if (!segs || segs.length === 0)
                  return;
              for (const seg of segs) {
                  const { data, bytes, seconds } = await fetchWithTiming(seg.url);
                  this.abr.reportDownload(bytes, seconds);
                  await this.bufferManager.append(data, seg.type);
              }
          }, 500);
      }
      stop() {
          if (this.interval !== null) {
              clearInterval(this.interval);
              this.interval = null;
              this.log.info('Stopped simple interval strategy');
          }
      }
  }

  class LowBufferStrategy {
      constructor(tracker, bufferManager, video, abr) {
          this.tracker = tracker;
          this.bufferManager = bufferManager;
          this.video = video;
          this.abr = abr;
          this.interval = null;
          this.initialSegments = 4;
          this.topUpSegments = 2;
          this.minBufferSeconds = 8;
          this.log = new Logger('BufferStrategy', 'lightgreen');
      }
      start() {
          this.log.info('Starting strategy');
          this.loadInitialSegments();
          this.interval = setInterval(async () => {
              const buffer = this.getBufferSeconds();
              this.log.info('Buffer seconds', buffer);
              if (buffer < this.minBufferSeconds) {
                  this.log.info('Buffer low, topping up');
                  await this.topUp();
              }
          }, 500);
      }
      stop() {
          if (this.interval !== null) {
              clearInterval(this.interval);
              this.interval = null;
              this.log.info('Stopped strategy');
          }
      }
      async loadInitialSegments() {
          this.log.info('Loading initial segments:', this.initialSegments);
          const segs = this.tracker.getNextSegments(this.initialSegments);
          await this.appendList(segs);
      }
      async topUp() {
          this.log.info('Fetching top up segments:', this.topUpSegments);
          const segs = this.tracker.getNextSegments(this.topUpSegments);
          await this.appendList(segs);
      }
      async appendList(segs) {
          for (const seg of segs) {
              const { data, bytes, seconds } = await fetchWithTiming(seg.url);
              this.abr.reportDownload(bytes, seconds);
              await this.bufferManager.append(data, seg.type);
          }
      }
      getBufferSeconds() {
          if (this.video.buffered.length === 0)
              return 0;
          return this.video.buffered.end(0) - this.video.currentTime;
      }
  }

  const BufferStrategies = {
      interval: SimpleIntervalStrategy,
      lowbuffer: LowBufferStrategy,
  };

  class KissPlayer {
      constructor(video, options = {}) {
          this.video = video;
          this.options = options;
          this.parser = new ManifestParser();
          this.tracker = null;
          this.bufferStrategy = null;
          this.baseUrl = '';
          this.isLive = false;
          this.videoReps = [];
          this.currentVideoRep = null;
          if (options.logLevel) {
              Logger.setGlobalLevel(options.logLevel);
          }
          this.mse = new MediaSourceController(video);
          this.bufferManager = new BufferManager(video);
          this.abr = new AbrController();
          this.video.addEventListener('seeking', () => this.onSeek());
      }
      async load(manifestUrl) {
          console.log('[INFO] Load', manifestUrl);
          const mpd = await this.parser.fetch(manifestUrl);
          this.baseUrl = manifestUrl.substring(0, manifestUrl.lastIndexOf('/') + 1);
          this.isLive = mpd.type === 'dynamic';
          const sets = new AdaptationSetManager(mpd);
          const audio = sets.getAudio();
          const videoReps = sets.getAllVideoReps();
          this.videoReps = videoReps;
          const lowestVideo = sets.selectLowestBitrateVideo();
          this.currentVideoRep = lowestVideo;
          this.tracker = this.isLive
              ? new LiveSegmentTracker(lowestVideo, audio, this.baseUrl)
              : new VodSegmentTracker(lowestVideo, audio, this.baseUrl);
          this.mse.create(async (mediaSource) => {
              this.bufferManager.init(mediaSource, lowestVideo.codecs, audio.codecs);
              await this.loadInit();
              await this.loadStartupSegments();
              this.video.play();
              this.startBufferStrategy();
              this.startAbrMonitor();
          });
      }
      startBufferStrategy() {
          var _a, _b;
          const name = this.isLive
              ? ((_a = this.options.bufferStrategy) === null || _a === void 0 ? void 0 : _a.live) || 'interval'
              : ((_b = this.options.bufferStrategy) === null || _b === void 0 ? void 0 : _b.vod) || 'interval';
          const strategyKey = name;
          const StrategyClass = BufferStrategies[strategyKey];
          this.bufferStrategy = new StrategyClass(this.tracker, this.bufferManager, this.video, this.abr);
          this.bufferStrategy.start();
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
      startAbrMonitor() {
          setInterval(() => {
              if (!this.tracker)
                  return;
              const reps = this.videoReps;
              const current = this.currentVideoRep;
              const { rep, reason } = this.abr.chooseRepresentation(reps, current);
              if (rep.id !== current.id) {
                  console.log('[ABR] switching:', reason, rep.bandwidth);
                  this.tracker.switchTo(rep);
                  this.currentVideoRep = rep;
              }
          }, 1000);
      }
      async onSeek() {
          var _a, _b;
          if (!this.tracker)
              return;
          if ((_a = this.bufferStrategy) === null || _a === void 0 ? void 0 : _a.stop) {
              this.bufferStrategy.stop();
          }
          await this.bufferManager.clearAll();
          const t = this.video.currentTime;
          console.log('[Player] Seek time:', t);
          if (this.tracker.resetTo) {
              this.tracker.resetTo(t);
          }
          if ((_b = this.bufferStrategy) === null || _b === void 0 ? void 0 : _b.start) {
              this.bufferStrategy.start();
          }
      }
  }
  window.KissPlayer = { KissPlayer };

  exports.KissPlayer = KissPlayer;

  return exports;

})({});
//# sourceMappingURL=kissplayer.js.map
