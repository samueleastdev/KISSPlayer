var KissPlayer = (function (exports) {
    'use strict';

    /******************************************************************************
    Copyright (c) Microsoft Corporation.

    Permission to use, copy, modify, and/or distribute this software for any
    purpose with or without fee is hereby granted.

    THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
    REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
    AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
    INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
    LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
    OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
    PERFORMANCE OF THIS SOFTWARE.
    ***************************************************************************** */
    /* global Reflect, Promise, SuppressedError, Symbol, Iterator */

    var extendStatics = function(d, b) {
        extendStatics = Object.setPrototypeOf ||
            ({ __proto__: [] } instanceof Array && function (d, b) { d.__proto__ = b; }) ||
            function (d, b) { for (var p in b) if (Object.prototype.hasOwnProperty.call(b, p)) d[p] = b[p]; };
        return extendStatics(d, b);
    };

    function __extends(d, b) {
        if (typeof b !== "function" && b !== null)
            throw new TypeError("Class extends value " + String(b) + " is not a constructor or null");
        extendStatics(d, b);
        function __() { this.constructor = d; }
        d.prototype = b === null ? Object.create(b) : (__.prototype = b.prototype, new __());
    }

    var __assign = function() {
        __assign = Object.assign || function __assign(t) {
            for (var s, i = 1, n = arguments.length; i < n; i++) {
                s = arguments[i];
                for (var p in s) if (Object.prototype.hasOwnProperty.call(s, p)) t[p] = s[p];
            }
            return t;
        };
        return __assign.apply(this, arguments);
    };

    function __awaiter(thisArg, _arguments, P, generator) {
        function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
        return new (P || (P = Promise))(function (resolve, reject) {
            function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
            function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
            function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
            step((generator = generator.apply(thisArg, _arguments || [])).next());
        });
    }

    function __generator(thisArg, body) {
        var _ = { label: 0, sent: function() { if (t[0] & 1) throw t[1]; return t[1]; }, trys: [], ops: [] }, f, y, t, g = Object.create((typeof Iterator === "function" ? Iterator : Object).prototype);
        return g.next = verb(0), g["throw"] = verb(1), g["return"] = verb(2), typeof Symbol === "function" && (g[Symbol.iterator] = function() { return this; }), g;
        function verb(n) { return function (v) { return step([n, v]); }; }
        function step(op) {
            if (f) throw new TypeError("Generator is already executing.");
            while (g && (g = 0, op[0] && (_ = 0)), _) try {
                if (f = 1, y && (t = op[0] & 2 ? y["return"] : op[0] ? y["throw"] || ((t = y["return"]) && t.call(y), 0) : y.next) && !(t = t.call(y, op[1])).done) return t;
                if (y = 0, t) op = [op[0] & 2, t.value];
                switch (op[0]) {
                    case 0: case 1: t = op; break;
                    case 4: _.label++; return { value: op[1], done: false };
                    case 5: _.label++; y = op[1]; op = [0]; continue;
                    case 7: op = _.ops.pop(); _.trys.pop(); continue;
                    default:
                        if (!(t = _.trys, t = t.length > 0 && t[t.length - 1]) && (op[0] === 6 || op[0] === 2)) { _ = 0; continue; }
                        if (op[0] === 3 && (!t || (op[1] > t[0] && op[1] < t[3]))) { _.label = op[1]; break; }
                        if (op[0] === 6 && _.label < t[1]) { _.label = t[1]; t = op; break; }
                        if (t && _.label < t[2]) { _.label = t[2]; _.ops.push(op); break; }
                        if (t[2]) _.ops.pop();
                        _.trys.pop(); continue;
                }
                op = body.call(thisArg, _);
            } catch (e) { op = [6, e]; y = 0; } finally { f = t = 0; }
            if (op[0] & 5) throw op[1]; return { value: op[0] ? op[1] : void 0, done: true };
        }
    }

    function __values(o) {
        var s = typeof Symbol === "function" && Symbol.iterator, m = s && o[s], i = 0;
        if (m) return m.call(o);
        if (o && typeof o.length === "number") return {
            next: function () {
                if (o && i >= o.length) o = void 0;
                return { value: o && o[i++], done: !o };
            }
        };
        throw new TypeError(s ? "Object is not iterable." : "Symbol.iterator is not defined.");
    }

    function __read(o, n) {
        var m = typeof Symbol === "function" && o[Symbol.iterator];
        if (!m) return o;
        var i = m.call(o), r, ar = [], e;
        try {
            while ((n === void 0 || n-- > 0) && !(r = i.next()).done) ar.push(r.value);
        }
        catch (error) { e = { error: error }; }
        finally {
            try {
                if (r && !r.done && (m = i["return"])) m.call(i);
            }
            finally { if (e) throw e.error; }
        }
        return ar;
    }

    function __spreadArray(to, from, pack) {
        if (pack || arguments.length === 2) for (var i = 0, l = from.length, ar; i < l; i++) {
            if (ar || !(i in from)) {
                if (!ar) ar = Array.prototype.slice.call(from, 0, i);
                ar[i] = from[i];
            }
        }
        return to.concat(ar || Array.prototype.slice.call(from));
    }

    typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
        var e = new Error(message);
        return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
    };

    var MPD_NS = 'urn:mpeg:dash:schema:mpd:2011';
    var ManifestParser = /** @class */ (function () {
        function ManifestParser() {
        }
        ManifestParser.prototype.fetch = function (url) {
            return __awaiter(this, void 0, void 0, function () {
                var text, xml;
                return __generator(this, function (_a) {
                    switch (_a.label) {
                        case 0: return [4 /*yield*/, fetch(url)];
                        case 1: return [4 /*yield*/, (_a.sent()).text()];
                        case 2:
                            text = _a.sent();
                            xml = new DOMParser().parseFromString(text, 'application/xml');
                            return [2 /*return*/, this.parseMPD(xml)];
                    }
                });
            });
        };
        ManifestParser.prototype.parseMPD = function (xml) {
            var _this = this;
            var mpd = xml.getElementsByTagNameNS(MPD_NS, 'MPD')[0];
            if (!mpd)
                throw new Error('Invalid MPD');
            var periods = this.getDirectChildren(mpd, 'Period').map(function (p) { return _this.parsePeriod(mpd, p); });
            return {
                type: mpd.getAttribute('type') || 'static',
                minimumUpdatePeriod: this.parseDuration(mpd.getAttribute('minimumUpdatePeriod')),
                availabilityStartTime: mpd.getAttribute('availabilityStartTime'),
                publishTime: mpd.getAttribute('publishTime'),
                suggestedPresentationDelay: this.parseDuration(mpd.getAttribute('suggestedPresentationDelay')),
                timeShiftBufferDepth: this.parseDuration(mpd.getAttribute('timeShiftBufferDepth')),
                periods: periods,
            };
        };
        ManifestParser.prototype.parsePeriod = function (root, p) {
            var _this = this;
            var periodBase = this.getBaseURL(p) || this.getBaseURL(root) || '';
            var adaptationSets = this.getDirectChildren(p, 'AdaptationSet').map(function (as) {
                return _this.parseAdaptationSet(as, periodBase);
            });
            return {
                id: p.getAttribute('id'),
                start: this.parseDuration(p.getAttribute('start')),
                duration: this.parseDuration(p.getAttribute('duration')),
                baseUrl: periodBase,
                adaptationSets: adaptationSets,
            };
        };
        ManifestParser.prototype.parseAdaptationSet = function (as, inheritedBase) {
            var _this = this;
            var _a;
            var asBase = this.getBaseURL(as) || inheritedBase;
            var reps = this.getDirectChildren(as, 'Representation').map(function (r) {
                return _this.parseRepresentation(r, as, asBase);
            });
            return {
                contentType: as.getAttribute('contentType') || '',
                mimeType: as.getAttribute('mimeType') || ((_a = reps[0]) === null || _a === void 0 ? void 0 : _a.mimeType) || '',
                lang: as.getAttribute('lang'),
                pssh: this.extractPSSH(as),
                baseUrl: asBase,
                representations: reps,
            };
        };
        ManifestParser.prototype.parseRepresentation = function (r, parent, inheritedBase) {
            var repId = r.getAttribute('id') || '';
            var baseUrl = this.getBaseURL(r) || inheritedBase;
            var tmpl = this.getDirectChildren(r, 'SegmentTemplate')[0] ||
                this.getDirectChildren(parent, 'SegmentTemplate')[0];
            return {
                id: repId,
                bandwidth: Number(r.getAttribute('bandwidth') || 0),
                codecs: r.getAttribute('codecs') || '',
                width: Number(r.getAttribute('width') || 0),
                height: Number(r.getAttribute('height') || 0),
                mimeType: r.getAttribute('mimeType') || parent.getAttribute('mimeType') || '',
                pssh: this.extractPSSH(r),
                baseUrl: baseUrl,
                segmentTemplate: tmpl ? this.parseSegmentTemplate(tmpl, repId) : this.defaultTemplate(),
            };
        };
        ManifestParser.prototype.parseSegmentTemplate = function (tmpl, repId) {
            var e_1, _a;
            var timescale = Number(tmpl.getAttribute('timescale') || 1);
            var startNumber = Number(tmpl.getAttribute('startNumber') || 1);
            var initialization = (tmpl.getAttribute('initialization') || '').replace('$RepresentationID$', repId);
            var media = (tmpl.getAttribute('media') || '').replace('$RepresentationID$', repId);
            var timelineNode = this.getDirectChildren(tmpl, 'SegmentTimeline')[0];
            var timeline = [];
            if (timelineNode) {
                var currentT = 0;
                try {
                    for (var _b = __values(this.getDirectChildren(timelineNode, 'S')), _c = _b.next(); !_c.done; _c = _b.next()) {
                        var s = _c.value;
                        var d = Number(s.getAttribute('d') || 0);
                        var r = Number(s.getAttribute('r') || 0);
                        var tAttr = s.getAttribute('t');
                        if (tAttr != null)
                            currentT = Number(tAttr);
                        timeline.push({ t: currentT, d: d, r: r });
                        currentT += d * (r + 1);
                    }
                }
                catch (e_1_1) { e_1 = { error: e_1_1 }; }
                finally {
                    try {
                        if (_c && !_c.done && (_a = _b.return)) _a.call(_b);
                    }
                    finally { if (e_1) throw e_1.error; }
                }
            }
            return {
                timescale: timescale,
                startNumber: startNumber,
                initialization: initialization,
                media: media,
                timeline: timeline,
            };
        };
        ManifestParser.prototype.getDirectChildren = function (el, tag) {
            return Array.from(el.children).filter(function (n) { return n.localName === tag; });
        };
        ManifestParser.prototype.getBaseURL = function (el) {
            var _a;
            var b = this.getDirectChildren(el, 'BaseURL')[0];
            return b ? ((_a = b.textContent) === null || _a === void 0 ? void 0 : _a.trim()) || '' : null;
        };
        ManifestParser.prototype.extractPSSH = function (el) {
            var e_2, _a;
            var _b;
            var cps = el.getElementsByTagNameNS('*', 'ContentProtection');
            try {
                for (var _c = __values(Array.from(cps)), _d = _c.next(); !_d.done; _d = _c.next()) {
                    var cp = _d.value;
                    var scheme = cp.getAttribute('schemeIdUri') || '';
                    if (scheme.includes('edef8ba9')) {
                        var pssh = cp.getElementsByTagNameNS('*', 'pssh')[0];
                        return ((_b = pssh === null || pssh === void 0 ? void 0 : pssh.textContent) === null || _b === void 0 ? void 0 : _b.trim()) || null;
                    }
                }
            }
            catch (e_2_1) { e_2 = { error: e_2_1 }; }
            finally {
                try {
                    if (_d && !_d.done && (_a = _c.return)) _a.call(_c);
                }
                finally { if (e_2) throw e_2.error; }
            }
            return null;
        };
        ManifestParser.prototype.defaultTemplate = function () {
            return {
                timescale: 1,
                startNumber: 1,
                initialization: '',
                media: '',
                timeline: [],
            };
        };
        ManifestParser.prototype.parseDuration = function (str) {
            if (!str)
                return null;
            var m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(?:\.(\d+))?S)?/.exec(str);
            if (!m)
                return null;
            return (Number(m[1] || 0) * 3600 +
                Number(m[2] || 0) * 60 +
                Number(m[3] || 0) +
                Number('0.' + (m[4] || '0')));
        };
        return ManifestParser;
    }());

    var AdaptationSetManager = /** @class */ (function () {
        function AdaptationSetManager() {
            this.mpd = null;
            this.videoSet = null;
            this.audioSet = null;
        }
        AdaptationSetManager.prototype.load = function (mpd) {
            this.mpd = mpd;
            var sets = mpd.periods[0].adaptationSets;
            this.videoSet =
                sets.find(function (s) { return s.mimeType.includes('video'); }) ||
                    sets.find(function (s) { return s.contentType === 'video'; }) ||
                    null;
            this.audioSet =
                sets.find(function (s) { return s.mimeType.includes('audio'); }) ||
                    sets.find(function (s) { return s.contentType === 'audio'; }) ||
                    null;
        };
        AdaptationSetManager.prototype.destroy = function () {
            this.mpd = null;
            this.videoSet = null;
            this.audioSet = null;
        };
        AdaptationSetManager.prototype.getVideoReps = function () {
            var _a, _b;
            return (_b = (_a = this.videoSet) === null || _a === void 0 ? void 0 : _a.representations) !== null && _b !== void 0 ? _b : [];
        };
        AdaptationSetManager.prototype.getAudioRep = function () {
            var _a;
            if (!((_a = this.audioSet) === null || _a === void 0 ? void 0 : _a.representations.length)) {
                throw new Error('No audio representations found');
            }
            return this.audioSet.representations[0];
        };
        AdaptationSetManager.prototype.getWidevinePssh = function () {
            var _a, _b;
            return ((_a = this.videoSet) === null || _a === void 0 ? void 0 : _a.pssh) || ((_b = this.audioSet) === null || _b === void 0 ? void 0 : _b.pssh) || null;
        };
        return AdaptationSetManager;
    }());

    var Logger = /** @class */ (function () {
        function Logger(prefix, color) {
            if (color === void 0) { color = 'white'; }
            this.localLevel = null;
            this.prefix = prefix;
            this.color = color;
        }
        Logger.setGlobalLevel = function (level) {
            Logger.globalLevel = level;
        };
        Logger.prototype.setDebugLevel = function (level) {
            this.localLevel = level;
        };
        Object.defineProperty(Logger.prototype, "level", {
            get: function () {
                return this.localLevel !== null ? this.localLevel : Logger.globalLevel;
            },
            enumerable: false,
            configurable: true
        });
        Logger.prototype.style = function () {
            return "color:".concat(this.color, "; font-weight:bold;");
        };
        Logger.prototype.shouldLog = function (type) {
            var order = { none: 0, error: 1, warn: 2, info: 3 };
            return order[type] <= order[this.level];
        };
        Logger.prototype.info = function () {
            var msg = [];
            for (var _i = 0; _i < arguments.length; _i++) {
                msg[_i] = arguments[_i];
            }
            if (!this.shouldLog('info'))
                return;
            console.log.apply(console, __spreadArray(["%c[".concat(this.prefix, "]"), this.style()], __read(msg), false));
        };
        Logger.prototype.warn = function () {
            var msg = [];
            for (var _i = 0; _i < arguments.length; _i++) {
                msg[_i] = arguments[_i];
            }
            if (!this.shouldLog('warn'))
                return;
            console.warn.apply(console, __spreadArray(["%c[".concat(this.prefix, "]"), this.style()], __read(msg), false));
        };
        Logger.prototype.error = function () {
            var msg = [];
            for (var _i = 0; _i < arguments.length; _i++) {
                msg[_i] = arguments[_i];
            }
            if (!this.shouldLog('error'))
                return;
            console.error.apply(console, __spreadArray(["%c[".concat(this.prefix, "]"), this.style()], __read(msg), false));
        };
        // New: Print neat aligned colvumns
        Logger.prototype.table = function (data, title) {
            if (title === void 0) { title = 'TABLE'; }
            if (!this.shouldLog('info'))
                return;
            console.log("%c[".concat(this.prefix, "] ").concat(title), this.style());
            console.table(data);
        };
        // alias
        Logger.prototype.columns = function (data) {
            this.table(data);
        };
        Logger.globalLevel = 'info';
        return Logger;
    }());

    var VodSegmentTracker = /** @class */ (function () {
        function VodSegmentTracker(video, audio, baseUrl, allVideos) {
            this.videoList = [];
            this.audioList = [];
            this.videoPos = 0;
            this.audioPos = 0;
            this.log = new Logger('Tracker', 'cyan');
            this.videoRep = video;
            this.audioRep = audio;
            this.baseUrl = baseUrl;
            this.allVideoReps = allVideos;
            this.log.info('Constructing VOD tracker');
            this.videoList = this.buildList(video);
            this.audioList = this.buildList(audio);
            this.log.info('Lists built');
            this.log.table({ videoCount: this.videoList.length, audioCount: this.audioList.length }, 'Segment counts');
        }
        VodSegmentTracker.prototype.buildList = function (rep) {
            var e_1, _a;
            var _b;
            this.log.warn('buildList for rep', rep.id);
            var t = rep.segmentTemplate;
            var scale = t.timescale;
            var number = t.startNumber;
            var out = [];
            var current = 0;
            try {
                for (var _c = __values(t.timeline), _d = _c.next(); !_d.done; _d = _c.next()) {
                    var e = _d.value;
                    var repeat = ((_b = e.r) !== null && _b !== void 0 ? _b : 0) + 1;
                    var startTime = e.t !== undefined ? e.t / scale : current;
                    var duration = e.d / scale;
                    var segStart = startTime;
                    for (var i = 0; i < repeat; i++) {
                        var segEnd = segStart + duration;
                        var url = this.baseUrl + t.media.replace('$Number$', String(number));
                        out.push({
                            number: number,
                            url: url,
                            start: segStart,
                            end: segEnd,
                            duration: duration,
                        });
                        segStart = segEnd;
                        number++;
                    }
                    current = segStart;
                }
            }
            catch (e_1_1) { e_1 = { error: e_1_1 }; }
            finally {
                try {
                    if (_d && !_d.done && (_a = _c.return)) _a.call(_c);
                }
                finally { if (e_1) throw e_1.error; }
            }
            this.log.info('buildList complete', 'count', out.length);
            return out;
        };
        VodSegmentTracker.prototype.getInitSegments = function () {
            return [
                { type: 'video', url: this.baseUrl + this.videoRep.segmentTemplate.initialization },
                { type: 'audio', url: this.baseUrl + this.audioRep.segmentTemplate.initialization },
            ];
        };
        VodSegmentTracker.prototype.getNextSegments = function (count) {
            if (count === void 0) { count = 1; }
            this.log.warn('getNextSegments', 'count', count);
            this.log.info('Positions', 'videoPos', this.videoPos, 'audioPos', this.audioPos);
            if (this.videoPos >= this.videoList.length) {
                this.log.warn('No more video segments');
                return [];
            }
            if (this.audioPos >= this.audioList.length) {
                this.log.warn('No more audio segments');
                return [];
            }
            var out = [];
            for (var i = 0; i < count; i++) {
                if (this.videoPos >= this.videoList.length)
                    break;
                if (this.audioPos >= this.audioList.length)
                    break;
                var vSeg = this.videoList[this.videoPos];
                this.log.info('Returning segment', 'videoNumber', vSeg.number, 'videoIndex', this.videoPos);
                out.push({ url: vSeg.url, type: 'video' });
                out.push({ url: this.audioList[this.audioPos].url, type: 'audio' });
                this.videoPos++;
                this.audioPos++;
            }
            this.log.info('New positions', 'videoPos', this.videoPos, 'audioPos', this.audioPos);
            return out;
        };
        VodSegmentTracker.prototype.getPendingPair = function () {
            if (this.videoPos >= this.videoList.length)
                return [];
            if (this.audioPos >= this.audioList.length)
                return [];
            return [
                { type: 'video', url: this.videoList[this.videoPos].url },
                { type: 'audio', url: this.audioList[this.audioPos].url },
            ];
        };
        VodSegmentTracker.prototype.getStartTime = function () {
            return;
        };
        VodSegmentTracker.prototype.getNextNSegments = function (count) {
            return;
        };
        VodSegmentTracker.prototype.updateSegmentPositionsFromTime = function (time) {
            this.log.warn('updateSegmentPositionsFromTime', 'time', time);
            var findIndex = function (list) {
                return list.findIndex(function (seg) { return time >= seg.start && time < seg.end; });
            };
            var idxV = findIndex(this.videoList);
            var idxA = findIndex(this.audioList);
            this.log.info('updateSegmentPositionsFromTime match', 'videoIndex', idxV, 'audioIndex', idxA);
            this.videoPos = idxV === -1 ? this.videoList.length - 1 : idxV;
            this.audioPos = idxA === -1 ? this.audioList.length - 1 : idxA;
            this.log.warn('New position set', this.videoPos);
        };
        VodSegmentTracker.prototype.switchTo = function (rep) {
            var _a;
            var currentTime = ((_a = this.videoList[this.videoPos]) === null || _a === void 0 ? void 0 : _a.start) || 0;
            this.log.warn('switchTo rep', rep.id);
            this.log.info('CurrentTime match', currentTime);
            this.log.info('Old videoPos', this.videoPos);
            this.videoRep = rep;
            this.videoList = this.buildList(rep);
            var idx = this.videoList.findIndex(function (seg) { return currentTime >= seg.start && currentTime < seg.end; });
            this.videoPos = idx === -1 ? 0 : idx;
            this.audioPos = this.videoPos;
            this.log.warn('switchTo new index', this.videoPos);
        };
        VodSegmentTracker.prototype.getCurrentRep = function () {
            return this.videoRep;
        };
        VodSegmentTracker.prototype.getVideoRepresentations = function () {
            return this.allVideoReps;
        };
        VodSegmentTracker.prototype.getAudioCodec = function () {
            return this.audioRep.codecs;
        };
        VodSegmentTracker.prototype.getVideoCodec = function () {
            return this.videoRep.codecs;
        };
        return VodSegmentTracker;
    }());

    var LiveSegmentTracker = /** @class */ (function () {
        function LiveSegmentTracker(video, audio, allVideos) {
            this.expanded = [];
            this.segmentCount = 0;
            this.currentSeg = 0;
            this.timeMap = new Map();
            this.log = new Logger('LiveTracker', 'yellow');
            this.videoRep = video;
            this.audioRep = audio;
            this.allVideoReps = allVideos;
            this.videoBase = video.baseUrl;
            this.audioBase = audio.baseUrl;
            this.timeline = video.segmentTemplate.timeline || [];
            this.timescale = video.segmentTemplate.timescale || 1;
            this.startNumber = video.segmentTemplate.startNumber || 1;
            this.expandTimeline();
            this.buildTimeMap();
            this.jumpToLiveEdge();
        }
        // -------------------------------------------------------------
        // Timeline expansion
        // -------------------------------------------------------------
        LiveSegmentTracker.prototype.expandTimeline = function () {
            var e_1, _a;
            var _b;
            this.expanded = [];
            var segNo = this.startNumber;
            var t = 0;
            try {
                for (var _c = __values(this.timeline), _d = _c.next(); !_d.done; _d = _c.next()) {
                    var entry = _d.value;
                    var repeat = (_b = entry.r) !== null && _b !== void 0 ? _b : 0;
                    for (var i = 0; i <= repeat; i++) {
                        this.expanded.push({ number: segNo, t: t, d: entry.d });
                        t += entry.d;
                        segNo++;
                    }
                }
            }
            catch (e_1_1) { e_1 = { error: e_1_1 }; }
            finally {
                try {
                    if (_d && !_d.done && (_a = _c.return)) _a.call(_c);
                }
                finally { if (e_1) throw e_1.error; }
            }
            this.segmentCount = this.expanded.length;
            this.log.info('Expanded timeline count =', this.segmentCount);
        };
        LiveSegmentTracker.prototype.buildTimeMap = function () {
            var e_2, _a;
            this.timeMap.clear();
            try {
                for (var _b = __values(this.expanded), _c = _b.next(); !_c.done; _c = _b.next()) {
                    var e = _c.value;
                    this.timeMap.set(e.number, { t: e.t, d: e.d });
                }
            }
            catch (e_2_1) { e_2 = { error: e_2_1 }; }
            finally {
                try {
                    if (_c && !_c.done && (_a = _b.return)) _a.call(_b);
                }
                finally { if (e_2) throw e_2.error; }
            }
        };
        LiveSegmentTracker.prototype.getLiveEdge = function () {
            return this.startNumber + this.segmentCount - 1;
        };
        LiveSegmentTracker.prototype.jumpToLiveEdge = function () {
            var liveEdge = this.getLiveEdge();
            this.currentSeg = Math.max(this.startNumber, liveEdge - 2);
            this.log.info('Initial live segment =', this.currentSeg);
        };
        // -------------------------------------------------------------
        // Tracker API
        // -------------------------------------------------------------
        LiveSegmentTracker.prototype.getStartTime = function () {
            var entry = this.timeMap.get(this.currentSeg);
            if (!entry)
                return 0;
            return entry.t / this.timescale;
        };
        LiveSegmentTracker.prototype.getInitSegments = function () {
            return [
                {
                    url: this.videoBase +
                        this.videoRep.segmentTemplate.initialization.replace('$RepresentationID$', this.videoRep.id),
                    type: 'video',
                },
                {
                    url: this.audioBase +
                        this.audioRep.segmentTemplate.initialization.replace('$RepresentationID$', this.audioRep.id),
                    type: 'audio',
                },
            ];
        };
        LiveSegmentTracker.prototype.getNextSegments = function () {
            var segNo = this.currentSeg;
            if (segNo > this.getLiveEdge()) {
                this.log.info('Reached live edge, waiting for refresh...');
                return [];
            }
            var vUrl = this.videoBase +
                this.videoRep.segmentTemplate.media
                    .replace('$RepresentationID$', this.videoRep.id)
                    .replace('$Number$', String(segNo));
            var aUrl = this.audioBase +
                this.audioRep.segmentTemplate.media
                    .replace('$RepresentationID$', this.audioRep.id)
                    .replace('$Number$', String(segNo));
            this.log.info('Deliver live segment', segNo);
            this.currentSeg++;
            return [
                { url: vUrl, type: 'video' },
                { url: aUrl, type: 'audio' },
            ];
        };
        LiveSegmentTracker.prototype.getNextNSegments = function (n) {
            var list = [];
            for (var i = 0; i < n; i++) {
                var segs = this.getNextSegments();
                if (segs.length === 0)
                    break;
                list.push.apply(list, __spreadArray([], __read(segs), false));
            }
            return list;
        };
        // -------------------------------------------------------------
        // ABR helpers
        // -------------------------------------------------------------
        LiveSegmentTracker.prototype.getVideoRepresentations = function () {
            return this.allVideoReps;
        };
        LiveSegmentTracker.prototype.getCurrentRep = function () {
            return this.videoRep;
        };
        LiveSegmentTracker.prototype.switchTo = function (rep) {
            this.log.warn("Switching video rep to ".concat(rep.id));
            this.videoRep = rep;
            this.videoBase = rep.baseUrl;
        };
        LiveSegmentTracker.prototype.getPendingPair = function () {
            return [];
        };
        LiveSegmentTracker.prototype.updateSegmentPositionsFromTime = function () {
            // No-op for live
        };
        LiveSegmentTracker.prototype.getAudioCodec = function () {
            return this.audioRep.codecs;
        };
        LiveSegmentTracker.prototype.getVideoCodec = function () {
            return this.videoRep.codecs;
        };
        // -------------------------------------------------------------
        // MPD Refresh Support
        // -------------------------------------------------------------
        LiveSegmentTracker.prototype.refreshWithNewRepresentation = function (rep) {
            this.log.info('[refresh] Updating representation & timeline...');
            this.videoRep = rep;
            this.videoBase = rep.baseUrl;
            this.timeline = rep.segmentTemplate.timeline || [];
            this.timescale = rep.segmentTemplate.timescale || 1;
            this.startNumber = rep.segmentTemplate.startNumber || 1;
            this.expandTimeline();
            this.buildTimeMap();
            var liveEdge = this.getLiveEdge();
            if (this.currentSeg > liveEdge) {
                this.currentSeg = liveEdge - 2;
                if (this.currentSeg < this.startNumber) {
                    this.currentSeg = this.startNumber;
                }
            }
            this.log.info("[refresh] Now tracking segments ".concat(this.startNumber, " \u2192 ").concat(liveEdge, ", current=").concat(this.currentSeg));
        };
        return LiveSegmentTracker;
    }());

    var MediaSourceController = /** @class */ (function () {
        function MediaSourceController(video) {
            this.video = video;
            this.ms = null;
            this.url = null;
        }
        MediaSourceController.prototype.create = function (onOpen) {
            var _this = this;
            this.ms = new MediaSource();
            this.url = URL.createObjectURL(this.ms);
            this.video.src = this.url;
            this.ms.addEventListener('sourceopen', function () { return onOpen(_this.ms); }, { once: true });
        };
        MediaSourceController.prototype.destroy = function () {
            return __awaiter(this, void 0, void 0, function () {
                var _a, _b, sb;
                var e_1, _c;
                return __generator(this, function (_d) {
                    if (!this.ms)
                        return [2 /*return*/];
                    try {
                        if (this.ms.readyState === 'open') {
                            this.ms.endOfStream();
                        }
                    }
                    catch (_e) { }
                    try {
                        try {
                            for (_a = __values(Array.from(this.ms.sourceBuffers)), _b = _a.next(); !_b.done; _b = _a.next()) {
                                sb = _b.value;
                                this.ms.removeSourceBuffer(sb);
                            }
                        }
                        catch (e_1_1) { e_1 = { error: e_1_1 }; }
                        finally {
                            try {
                                if (_b && !_b.done && (_c = _a.return)) _c.call(_a);
                            }
                            finally { if (e_1) throw e_1.error; }
                        }
                    }
                    catch (_f) { }
                    this.video.pause();
                    this.video.removeAttribute('src');
                    this.video.load();
                    if (this.url) {
                        URL.revokeObjectURL(this.url);
                    }
                    this.ms = null;
                    this.url = null;
                    return [2 /*return*/];
                });
            });
        };
        return MediaSourceController;
    }());

    var EventEmitter = /** @class */ (function () {
        function EventEmitter() {
            this.listeners = {};
        }
        EventEmitter.prototype.on = function (event, fn) {
            if (!this.listeners[event])
                this.listeners[event] = [];
            this.listeners[event].push(fn);
        };
        EventEmitter.prototype.emit = function (event, payload) {
            var e_1, _a;
            var list = this.listeners[event];
            if (!list)
                return;
            try {
                for (var list_1 = __values(list), list_1_1 = list_1.next(); !list_1_1.done; list_1_1 = list_1.next()) {
                    var fn = list_1_1.value;
                    fn(payload);
                }
            }
            catch (e_1_1) { e_1 = { error: e_1_1 }; }
            finally {
                try {
                    if (list_1_1 && !list_1_1.done && (_a = list_1.return)) _a.call(list_1);
                }
                finally { if (e_1) throw e_1.error; }
            }
        };
        return EventEmitter;
    }());

    var BufferManager = /** @class */ (function () {
        function BufferManager(video) {
            this.video = video;
            this.events = new EventEmitter();
            this.log = new Logger('Buffer', 'lightgreen');
            this.queue = Promise.resolve();
            this.switchingCodec = false;
        }
        BufferManager.prototype.on = function (event, fn) {
            this.events.on(event, fn);
        };
        BufferManager.prototype.init = function (ms, vcodec, acodec) {
            this.mediaSource = ms;
            this.videoMime = "video/mp4; codecs=\"".concat(vcodec, "\"");
            this.audioMime = "audio/mp4; codecs=\"".concat(acodec, "\"");
            this.log.info('Creating SourceBuffers', {
                videoMime: this.videoMime,
                audioMime: this.audioMime,
            });
            this.videoSB = ms.addSourceBuffer(this.videoMime);
            this.audioSB = ms.addSourceBuffer(this.audioMime);
            this.log.info('SourceBuffers created');
        };
        BufferManager.prototype.wait = function (sb) {
            var _this = this;
            return new Promise(function (resolve) {
                if (!sb.updating)
                    return resolve();
                var name = sb === _this.videoSB ? 'video' : 'audio';
                _this.log.info("[wait] waiting for ".concat(name, " SB update..."));
                sb.addEventListener('updateend', function () {
                    _this.log.info("[wait] ".concat(name, " SB updateend"));
                    resolve();
                }, { once: true });
            });
        };
        BufferManager.prototype.append = function (data, type) {
            var _this = this;
            var sb = type === 'video' ? this.videoSB : this.audioSB;
            this.log.info("append() queued for ".concat(type, ", size=").concat(data.byteLength));
            this.queue = this.queue.then(function () { return __awaiter(_this, void 0, void 0, function () {
                return __generator(this, function (_a) {
                    switch (_a.label) {
                        case 0:
                            this.log.info("append() starting for ".concat(type));
                            // Log current buffered ranges
                            this.debugBufferedRanges();
                            return [4 /*yield*/, this.wait(this.videoSB)];
                        case 1:
                            _a.sent();
                            return [4 /*yield*/, this.wait(this.audioSB)];
                        case 2:
                            _a.sent();
                            if (!this.switchingCodec) return [3 /*break*/, 4];
                            this.log.warn('Codec switching in progress, delaying append...');
                            return [4 /*yield*/, new Promise(function (r) { return setTimeout(r, 10); })];
                        case 3:
                            _a.sent();
                            _a.label = 4;
                        case 4: return [4 /*yield*/, this.wait(sb)];
                        case 5:
                            _a.sent();
                            try {
                                sb.appendBuffer(data);
                                this.log.info("appendBuffer(".concat(type, ") success"));
                            }
                            catch (err) {
                                this.log.error("appendBuffer(".concat(type, ") failed"), err);
                            }
                            return [4 /*yield*/, this.wait(sb)];
                        case 6:
                            _a.sent();
                            this.log.info("append() completed for ".concat(type));
                            this.debugBufferedRanges();
                            return [2 /*return*/];
                    }
                });
            }); });
            return this.queue;
        };
        BufferManager.prototype.clearMedia = function () {
            return __awaiter(this, void 0, void 0, function () {
                return __generator(this, function (_a) {
                    switch (_a.label) {
                        case 0:
                            this.log.warn('clearMedia() called');
                            return [4 /*yield*/, this.clearType(this.videoSB)];
                        case 1:
                            _a.sent();
                            return [4 /*yield*/, this.clearType(this.audioSB)];
                        case 2:
                            _a.sent();
                            return [2 /*return*/];
                    }
                });
            });
        };
        BufferManager.prototype.clearType = function (sb) {
            return __awaiter(this, void 0, void 0, function () {
                var name;
                var _this = this;
                return __generator(this, function (_a) {
                    name = sb === this.videoSB ? 'video' : 'audio';
                    this.queue = this.queue.then(function () { return __awaiter(_this, void 0, void 0, function () {
                        var start, end;
                        return __generator(this, function (_a) {
                            switch (_a.label) {
                                case 0:
                                    if (!sb.buffered.length) {
                                        this.log.info("clearType(".concat(name, ") no buffered data"));
                                        return [2 /*return*/];
                                    }
                                    start = sb.buffered.start(0);
                                    end = sb.buffered.end(0);
                                    this.log.warn("clearType(".concat(name, ") removing ").concat(start, " -> ").concat(end));
                                    return [4 /*yield*/, this.wait(sb)];
                                case 1:
                                    _a.sent();
                                    sb.remove(start, end);
                                    return [4 /*yield*/, this.wait(sb)];
                                case 2:
                                    _a.sent();
                                    this.log.info("clearType(".concat(name, ") completed"));
                                    return [2 /*return*/];
                            }
                        });
                    }); });
                    return [2 /*return*/, this.queue];
                });
            });
        };
        BufferManager.prototype.seamlessSwitch = function (newVideoCodec, newAudioCodec) {
            return __awaiter(this, void 0, void 0, function () {
                var _this = this;
                return __generator(this, function (_a) {
                    this.switchingCodec = true;
                    this.log.warn("Seamless codec switch scheduled: video=".concat(newVideoCodec, ", audio=").concat(newAudioCodec));
                    this.videoMime = "video/mp4; codecs=\"".concat(newVideoCodec, "\"");
                    this.audioMime = "audio/mp4; codecs=\"".concat(newAudioCodec, "\"");
                    setTimeout(function () {
                        _this.switchingCodec = false;
                        _this.log.info('Codec switching cleared');
                    }, 50);
                    return [2 /*return*/];
                });
            });
        };
        BufferManager.prototype.flushAll = function () {
            return __awaiter(this, void 0, void 0, function () {
                var _this = this;
                return __generator(this, function (_a) {
                    this.log.warn('flushAll() called');
                    this.queue = this.queue.then(function () { return __awaiter(_this, void 0, void 0, function () {
                        return __generator(this, function (_a) {
                            switch (_a.label) {
                                case 0: return [4 /*yield*/, this.flushType(this.videoSB, 'video')];
                                case 1:
                                    _a.sent();
                                    return [4 /*yield*/, this.flushType(this.audioSB, 'audio')];
                                case 2:
                                    _a.sent();
                                    return [2 /*return*/];
                            }
                        });
                    }); });
                    return [2 /*return*/, this.queue];
                });
            });
        };
        BufferManager.prototype.flushType = function (sb, label) {
            return __awaiter(this, void 0, void 0, function () {
                var start, end;
                return __generator(this, function (_a) {
                    switch (_a.label) {
                        case 0:
                            if (!sb.buffered.length) {
                                this.log.info("flushType(".concat(label, ") no buffered ranges"));
                                return [2 /*return*/];
                            }
                            start = sb.buffered.start(0);
                            end = sb.buffered.end(0);
                            this.log.warn("flushType(".concat(label, ") removing ").concat(start, " \u2192 ").concat(end));
                            return [4 /*yield*/, this.wait(sb)];
                        case 1:
                            _a.sent();
                            try {
                                sb.remove(start, end);
                            }
                            catch (err) {
                                this.log.error("flushType(".concat(label, ") remove threw"), err);
                                return [2 /*return*/];
                            }
                            return [4 /*yield*/, this.wait(sb)];
                        case 2:
                            _a.sent();
                            this.log.info("flushType(".concat(label, ") done"));
                            this.debugBufferedRanges();
                            return [2 /*return*/];
                    }
                });
            });
        };
        BufferManager.prototype.reset = function () {
            return __awaiter(this, void 0, void 0, function () {
                return __generator(this, function (_a) {
                    this.log.warn('BufferManager.reset() called');
                    this.queue = Promise.resolve();
                    this.switchingCodec = false;
                    this.videoSB = undefined;
                    this.audioSB = undefined;
                    this.mediaSource = undefined;
                    this.videoMime = '';
                    this.audioMime = '';
                    this.events = new EventEmitter();
                    this.log.info('BufferManager reset complete');
                    return [2 /*return*/];
                });
            });
        };
        // ---------------------------------------------------------
        // EXTRA DEBUGGING HELPERS
        // ---------------------------------------------------------
        BufferManager.prototype.debugBufferedRanges = function () {
            this.debugRange('video', this.videoSB);
            this.debugRange('audio', this.audioSB);
        };
        BufferManager.prototype.debugRange = function (label, sb) {
            var _a;
            if (!((_a = sb === null || sb === void 0 ? void 0 : sb.buffered) === null || _a === void 0 ? void 0 : _a.length)) {
                this.log.info("".concat(label, " SB: no buffered ranges"));
                return;
            }
            var start = sb.buffered.start(0);
            var end = sb.buffered.end(0);
            this.log.info("".concat(label, " SB buffered: ").concat(start, " \u2192 ").concat(end, " (").concat((end - start).toFixed(2), "s)"));
        };
        return BufferManager;
    }());

    var ThroughputEstimator = /** @class */ (function () {
        function ThroughputEstimator() {
            this.samples = [];
            this.maxSamples = 20;
        }
        ThroughputEstimator.prototype.report = function (bytes, seconds) {
            if (seconds <= 0)
                return;
            var mbps = (bytes * 8) / 1000000 / seconds;
            this.samples.push(mbps);
            if (this.samples.length > this.maxSamples) {
                this.samples.shift();
            }
        };
        ThroughputEstimator.prototype.getBandwidthMbps = function () {
            if (this.samples.length === 0)
                return 0;
            var weight = 1;
            var totalWeight = 0;
            var sum = 0;
            for (var i = this.samples.length - 1; i >= 0; i--) {
                sum += this.samples[i] * weight;
                totalWeight += weight;
                weight *= 0.75;
            }
            return sum / totalWeight;
        };
        return ThroughputEstimator;
    }());
    var AbrEngine = /** @class */ (function () {
        function AbrEngine(reps) {
            this.currentIndex = 0;
            this.upswitchBuffer = 12;
            this.downswitchBuffer = 6;
            this.safetyFactor = 1.5;
            this.downSafety = 1.15;
            this.lastMbps = 0;
            this.log = new Logger('ABR', 'orange');
            this.reps = reps.sort(function (a, b) { return a.bandwidth - b.bandwidth; });
            this.est = new ThroughputEstimator();
            this.log.info('Constructed. Reps sorted by bandwidth');
            this.log.table(this.reps.map(function (r, i) { return ({
                index: i,
                id: r.id,
                bandwidthMbps: (r.bandwidth / 1e6).toFixed(2),
            }); }), 'Reps');
        }
        AbrEngine.prototype.reportDownload = function (bytes, seconds) {
            this.est.report(bytes, seconds);
        };
        AbrEngine.prototype.getLastMbps = function () {
            return this.lastMbps;
        };
        AbrEngine.prototype.chooseRep = function (bufferAhead) {
            var bw = this.est.getBandwidthMbps();
            this.lastMbps = bw;
            var current = this.reps[this.currentIndex];
            var curReq = current.bandwidth / 1024 / 1024;
            this.log.warn('========== ABR DECISION ==========');
            this.log.info('bufferAhead', bufferAhead.toFixed(2));
            this.log.info('throughput est', bw.toFixed(2), 'Mbps');
            this.log.info('current rep', current.id, (current.bandwidth / 1e6).toFixed(2), 'Mbps');
            this.log.info('required for current', curReq.toFixed(2), 'Mbps');
            var downCond1 = bufferAhead < this.downswitchBuffer;
            var downCond2 = bw < curReq / this.downSafety;
            this.log.info('downCond1 buffer < threshold', downCond1);
            this.log.info('downCond2 throughput < safe limit', downCond2);
            if (downCond1 || downCond2) {
                this.log.warn('DOWN trigger');
                for (var i = this.currentIndex - 1; i >= 0; i--) {
                    var rep = this.reps[i];
                    var req = rep.bandwidth / 1024 / 1024;
                    this.log.info('testing LOWER', 'idx', i, 'id', rep.id, 'req', req.toFixed(2));
                    if (bw >= req / this.downSafety) {
                        this.log.warn('SELECT DOWNREP', rep.id);
                        this.currentIndex = i;
                        return rep;
                    }
                }
                this.log.warn('Stayed on current. No lower safe rep');
            }
            // UP
            if (bufferAhead >= this.upswitchBuffer) {
                this.log.warn('UP candidate because bufferAhead is high');
                for (var i = this.reps.length - 1; i > this.currentIndex; i--) {
                    var rep = this.reps[i];
                    var req = rep.bandwidth / 1024 / 1024;
                    var ok = bw >= req * this.safetyFactor;
                    this.log.info('testing UPPER', 'idx', i, 'id', rep.id, 'required', req.toFixed(2), 'safetyOK', ok);
                    if (ok) {
                        this.log.warn('SELECT UPREP', rep.id);
                        this.currentIndex = i;
                        return rep;
                    }
                }
                this.log.warn('No upper rep satisfied throughput');
            }
            this.log.info('Stay on current', current.id);
            return current;
        };
        AbrEngine.prototype.updateRepresentations = function (newReps) {
            // Replace representation list and sort
            this.reps = newReps.slice().sort(function (a, b) { return a.bandwidth - b.bandwidth; });
            // Ensure currentIndex is still in range
            if (this.currentIndex >= this.reps.length) {
                this.currentIndex = this.reps.length - 1;
            }
            if (this.currentIndex < 0) {
                this.currentIndex = 0;
            }
            // Try to keep same representation (match by ID)
            var current = this.reps[this.currentIndex];
            var matchIdx = this.reps.findIndex(function (r) { return r.id === current.id; });
            if (matchIdx !== -1) {
                this.currentIndex = matchIdx;
            }
            this.log.info('[ABR] Updated rep list after manifest refresh. Current index=', this.currentIndex);
        };
        return AbrEngine;
    }());

    var BufferMonitor = /** @class */ (function (_super) {
        __extends(BufferMonitor, _super);
        function BufferMonitor(video) {
            var _this = _super.call(this) || this;
            _this.lastAhead = 0;
            _this.stalledCheck = null;
            _this.suspended = false;
            _this.log = new Logger('BufferMonitor', 'red');
            _this.handleUpdate = function () {
                if (_this.suspended)
                    return;
                var ahead = _this.getBufferAhead();
                if (ahead !== _this.lastAhead) {
                    _this.lastAhead = ahead;
                    _this.log.info('Buffer ahead:', ahead.toFixed(2));
                    _this.emit('buffer-update', ahead);
                    if (ahead < 2) {
                        _this.log.warn('*** BUFFER LOW ***', ahead.toFixed(2));
                        _this.emit('low-buffer', ahead);
                    }
                }
            };
            _this.video = video;
            return _this;
        }
        BufferMonitor.prototype.start = function () {
            var _this = this;
            this.log.info('Starting BufferMonitor');
            this.suspended = false;
            this.video.addEventListener('timeupdate', this.handleUpdate);
            this.video.addEventListener('progress', this.handleUpdate);
            this.stalledCheck = setInterval(function () {
                if (_this.suspended)
                    return;
                if (_this.video.paused && !_this.video.ended) {
                    _this.log.warn('STALL detected');
                    _this.emit('stall');
                }
            }, 500);
        };
        BufferMonitor.prototype.stop = function () {
            this.log.info('Stopping BufferMonitor');
            this.suspended = true;
            this.video.removeEventListener('timeupdate', this.handleUpdate);
            this.video.removeEventListener('progress', this.handleUpdate);
            if (this.stalledCheck) {
                clearInterval(this.stalledCheck);
                this.stalledCheck = null;
            }
        };
        BufferMonitor.prototype.getBufferAhead = function () {
            var _a = this.video, buffered = _a.buffered, currentTime = _a.currentTime;
            for (var i = 0; i < buffered.length; i++) {
                var start = buffered.start(i);
                var end = buffered.end(i);
                if (currentTime >= start && currentTime <= end) {
                    return end - currentTime;
                }
            }
            return 0;
        };
        BufferMonitor.prototype.getBufferLevel = function () {
            var _a = this.video, buffered = _a.buffered, currentTime = _a.currentTime;
            for (var i = 0; i < buffered.length; i++) {
                var start = buffered.start(i);
                var end = buffered.end(i);
                if (currentTime >= start && currentTime <= end) {
                    return {
                        start: start,
                        end: end,
                        ahead: end - currentTime,
                    };
                }
            }
            return {
                start: 0,
                end: 0,
                ahead: 0,
            };
        };
        return BufferMonitor;
    }(EventEmitter));

    var SegmentLoader = /** @class */ (function (_super) {
        __extends(SegmentLoader, _super);
        function SegmentLoader(params) {
            var _this = _super.call(this) || this;
            _this.maxBuffer = 20;
            _this.minBuffer = 10;
            _this.fetching = false;
            _this.stopped = false;
            _this.log = new Logger('SegmentLoader', 'green');
            _this.bufferMonitor = params.bufferMonitor;
            _this.abrEngine = params.abrEngine;
            _this.mse = params.mse;
            _this.tracker = params.tracker;
            _this.log.info('Constructed');
            return _this;
        }
        SegmentLoader.prototype.start = function () {
            var _this = this;
            this.stopped = false;
            this.bufferMonitor.on('buffer-update', function (ahead) {
                if (!_this.stopped)
                    _this.handleBufferUpdate(ahead);
            });
            this.bufferMonitor.start();
        };
        SegmentLoader.prototype.handleBufferUpdate = function (ahead) {
            this.log.info('handleBufferUpdate', 'ahead =', ahead.toFixed(2), 'fetching =', this.fetching);
            if (this.fetching) {
                this.log.warn('Skip update. fetching is true');
                return;
            }
            if (ahead < this.minBuffer) {
                this.log.warn('Buffer low. Trigger fetchNext()');
                this.fetchNext();
                return;
            }
            if (ahead < this.maxBuffer) {
                this.log.info('Buffer below max. Trigger fetchNext()');
                this.fetchNext();
                return;
            }
            this.log.info('Above maxBuffer. Idle');
        };
        SegmentLoader.prototype.fetchNext = function () {
            return __awaiter(this, void 0, void 0, function () {
                var bufferAhead, chosenRep, currentRep, segs, segs_1, segs_1_1, seg, t0, res, data, dt, e_1_1;
                var e_1, _a;
                return __generator(this, function (_b) {
                    switch (_b.label) {
                        case 0:
                            this.fetching = true;
                            this.log.warn('========== SEGMENT FETCH ==========');
                            bufferAhead = this.bufferMonitor.getBufferAhead();
                            this.log.info('bufferAhead =', bufferAhead.toFixed(2));
                            chosenRep = this.abrEngine.chooseRep(bufferAhead);
                            currentRep = this.tracker.getCurrentRep();
                            this.log.info('CurrentRep', currentRep.id, (currentRep.bandwidth / 1e6).toFixed(2), 'Mbps');
                            this.log.info('ChosenRep', chosenRep.id, (chosenRep.bandwidth / 1e6).toFixed(2), 'Mbps');
                            if (chosenRep.id !== currentRep.id) {
                                this.log.warn('ABR SWITCH TRIGGERED. Emit switch-rep');
                                this.emit('switch-rep', chosenRep);
                                this.fetching = false;
                                return [2 /*return*/];
                            }
                            this.log.info('No ABR switch. Fetching next segments.');
                            segs = this.tracker.getNextSegments(1);
                            if (!segs || segs.length === 0) {
                                this.log.warn('Tracker returned no segments.');
                                this.fetching = false;
                                return [2 /*return*/];
                            }
                            this.log.info('Segments to fetch:', segs.length);
                            _b.label = 1;
                        case 1:
                            _b.trys.push([1, 8, 9, 10]);
                            segs_1 = __values(segs), segs_1_1 = segs_1.next();
                            _b.label = 2;
                        case 2:
                            if (!!segs_1_1.done) return [3 /*break*/, 7];
                            seg = segs_1_1.value;
                            this.log.info('Fetching:', seg.type, seg.url);
                            t0 = performance.now();
                            return [4 /*yield*/, fetch(seg.url)];
                        case 3:
                            res = _b.sent();
                            return [4 /*yield*/, res.arrayBuffer()];
                        case 4:
                            data = _b.sent();
                            dt = (performance.now() - t0) / 1000;
                            // floor to avoid dt=0 which kills throughput
                            if (dt < 0.05)
                                dt = 0.05;
                            this.log.info('Fetch OK', 'size =', data.byteLength, 'time =', dt.toFixed(3), 's');
                            this.abrEngine.reportDownload(data.byteLength, dt);
                            this.log.info('Appending to SourceBuffer:', seg.type);
                            return [4 /*yield*/, this.mse.append(data, seg.type)];
                        case 5:
                            _b.sent();
                            _b.label = 6;
                        case 6:
                            segs_1_1 = segs_1.next();
                            return [3 /*break*/, 2];
                        case 7: return [3 /*break*/, 10];
                        case 8:
                            e_1_1 = _b.sent();
                            e_1 = { error: e_1_1 };
                            return [3 /*break*/, 10];
                        case 9:
                            try {
                                if (segs_1_1 && !segs_1_1.done && (_a = segs_1.return)) _a.call(segs_1);
                            }
                            finally { if (e_1) throw e_1.error; }
                            return [7 /*endfinally*/];
                        case 10:
                            this.log.info('Done fetching segments.');
                            this.fetching = false;
                            return [2 /*return*/];
                    }
                });
            });
        };
        SegmentLoader.prototype.stop = function () {
            this.stopped = true;
            this.fetching = false;
            this.bufferMonitor.stop();
        };
        return SegmentLoader;
    }(EventEmitter));

    var PlayerStateManager = /** @class */ (function () {
        function PlayerStateManager(video) {
            this.log = new Logger('State', 'purple');
            this.loader = null;
            this.bufferMonitor = null;
            this.stopped = false;
            this.video = video;
        }
        PlayerStateManager.prototype.attach = function (loader, bufferMonitor) {
            this.loader = loader;
            this.bufferMonitor = bufferMonitor;
        };
        PlayerStateManager.prototype.stop = function () {
            if (this.stopped)
                return;
            this.stopped = true;
            this.log.warn('STOP requested. Halting all activity.');
            if (this.loader && this.loader.stop) {
                this.log.info('Stopping SegmentLoader');
                this.loader.stop();
            }
            if (this.bufferMonitor && this.bufferMonitor.stop) {
                this.log.info('Stopping BufferMonitor');
                this.bufferMonitor.stop();
            }
            this.log.info('Pausing video element');
            this.video.pause();
        };
        PlayerStateManager.prototype.start = function () {
            if (!this.stopped)
                return;
            this.stopped = false;
            this.log.warn('START requested. Resuming all activity.');
            if (this.bufferMonitor && this.bufferMonitor.start) {
                this.log.info('Starting BufferMonitor');
                this.bufferMonitor.start();
            }
            if (this.loader && this.loader.start) {
                this.log.info('Starting SegmentLoader');
                this.loader.start();
            }
            this.log.info('Resuming playback');
            this.video.play();
        };
        PlayerStateManager.prototype.isStopped = function () {
            return this.stopped;
        };
        return PlayerStateManager;
    }());

    var DRMController = /** @class */ (function () {
        function DRMController(video, licenseServer, headers, reps) {
            if (headers === void 0) { headers = {}; }
            if (reps === void 0) { reps = []; }
            this.reps = [];
            this.mediaKeys = null;
            this.session = null;
            this.log = new Logger('DRM', 'purple');
            this.video = video;
            this.licenseServer = licenseServer;
            this.headers = headers;
            this.reps = reps;
        }
        DRMController.prototype.initWidevine = function (initDataType, initData) {
            return __awaiter(this, void 0, void 0, function () {
                var keySystem, config, access, _a, err_1;
                var _this = this;
                return __generator(this, function (_b) {
                    switch (_b.label) {
                        case 0:
                            this.log.info('initWidevine start');
                            this.log.info('initDataType:', initDataType);
                            this.log.info('initData length:', initData.byteLength);
                            keySystem = 'com.widevine.alpha';
                            config = [
                                {
                                    initDataTypes: ['cenc'],
                                    audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }],
                                    videoCapabilities: this.reps.map(function (r) { return ({
                                        contentType: "video/mp4; codecs=\"".concat(r.codecs, "\""),
                                    }); }),
                                    persistentState: 'optional',
                                    distinctiveIdentifier: 'optional',
                                    sessionTypes: ['temporary'],
                                },
                            ];
                            _b.label = 1;
                        case 1:
                            _b.trys.push([1, 6, , 7]);
                            this.log.info('requestMediaKeySystemAccess...');
                            return [4 /*yield*/, navigator.requestMediaKeySystemAccess(keySystem, config)];
                        case 2:
                            access = _b.sent();
                            this.log.info('MediaKeySystemAccess granted:', access);
                            _a = this;
                            return [4 /*yield*/, access.createMediaKeys()];
                        case 3:
                            _a.mediaKeys = _b.sent();
                            this.log.info('mediaKeys created');
                            return [4 /*yield*/, this.video.setMediaKeys(this.mediaKeys)];
                        case 4:
                            _b.sent();
                            this.log.info('setMediaKeys OK');
                            this.session = this.mediaKeys.createSession();
                            this.log.info('session created:', this.session.sessionId);
                            this.session.addEventListener('message', function (evt) {
                                _this.log.info('onMessage event. Size:', evt.message.byteLength);
                                _this.onMessage(evt.message);
                            });
                            this.session.addEventListener('keystatuseschange', function () {
                                if (!_this.session)
                                    return;
                                var statuses = [];
                                _this.session.keyStatuses.forEach(function (status, keyId) {
                                    statuses.push({ keyId: keyId, status: status });
                                });
                                _this.log.info('keystatuseschange:', statuses);
                            });
                            this.session.addEventListener('error', function (err) {
                                _this.log.error('session error:', err);
                            });
                            this.log.info('calling generateRequest...');
                            return [4 /*yield*/, this.session.generateRequest(initDataType, initData)];
                        case 5:
                            _b.sent();
                            this.log.info('generateRequest OK');
                            return [3 /*break*/, 7];
                        case 6:
                            err_1 = _b.sent();
                            this.log.error('ERROR in initWidevine:', err_1);
                            return [3 /*break*/, 7];
                        case 7: return [2 /*return*/];
                    }
                });
            });
        };
        DRMController.prototype.onMessage = function (message) {
            return __awaiter(this, void 0, void 0, function () {
                var res, _a, _b, _c, license, err_2;
                return __generator(this, function (_d) {
                    switch (_d.label) {
                        case 0:
                            this.log.info('onMessage challenge. Size:', message.byteLength);
                            this.log.info('Sending license request to:', this.licenseServer);
                            _d.label = 1;
                        case 1:
                            _d.trys.push([1, 7, , 8]);
                            return [4 /*yield*/, fetch(this.licenseServer, {
                                    method: 'POST',
                                    headers: __assign({ 'Content-Type': 'application/octet-stream' }, this.headers),
                                    body: message,
                                })];
                        case 2:
                            res = _d.sent();
                            this.log.info('license server response status:', res.status);
                            if (!!res.ok) return [3 /*break*/, 4];
                            _b = (_a = this.log).error;
                            _c = ['License server error:', res.status];
                            return [4 /*yield*/, res.text()];
                        case 3:
                            _b.apply(_a, _c.concat([_d.sent()]));
                            return [2 /*return*/];
                        case 4: return [4 /*yield*/, res.arrayBuffer()];
                        case 5:
                            license = _d.sent();
                            this.log.info('license received. Size:', license.byteLength);
                            if (!this.session) {
                                this.log.error('No session for updating license');
                                return [2 /*return*/];
                            }
                            this.log.info('Calling session.update...');
                            return [4 /*yield*/, this.session.update(license)];
                        case 6:
                            _d.sent();
                            this.log.info('session.update OK');
                            return [3 /*break*/, 8];
                        case 7:
                            err_2 = _d.sent();
                            this.log.error('ERROR in onMessage:', err_2);
                            return [3 /*break*/, 8];
                        case 8: return [2 /*return*/];
                    }
                });
            });
        };
        return DRMController;
    }());

    var RepresentationSwitchController = /** @class */ (function () {
        function RepresentationSwitchController(video, tracker, bufferManager) {
            this.video = video;
            this.tracker = tracker;
            this.bufferManager = bufferManager;
            this.log = new Logger('Switch', 'orange');
        }
        RepresentationSwitchController.prototype.switchTo = function (nextRep) {
            return __awaiter(this, void 0, void 0, function () {
                return __generator(this, function (_a) {
                    switch (_a.label) {
                        case 0:
                            this.log.info('Switching to representation', nextRep);
                            this.tracker.switchTo(nextRep);
                            this.tracker.updateSegmentPositionsFromTime(this.video.currentTime);
                            return [4 /*yield*/, this.performSwitch(nextRep)];
                        case 1:
                            _a.sent();
                            return [2 /*return*/];
                    }
                });
            });
        };
        RepresentationSwitchController.prototype.performSwitch = function (rep) {
            return __awaiter(this, void 0, void 0, function () {
                var newVideoCodec, newAudioCodec;
                return __generator(this, function (_a) {
                    switch (_a.label) {
                        case 0:
                            this.log.info('Perform seamless switch. Codec:', rep.codecs);
                            newVideoCodec = rep.codecs;
                            newAudioCodec = this.tracker.getAudioCodec();
                            return [4 /*yield*/, this.bufferManager.seamlessSwitch(newVideoCodec, newAudioCodec)];
                        case 1:
                            _a.sent();
                            return [4 /*yield*/, this.reloadInitSegments()];
                        case 2:
                            _a.sent();
                            return [4 /*yield*/, this.reloadStartupSegments()];
                        case 3:
                            _a.sent();
                            return [2 /*return*/];
                    }
                });
            });
        };
        RepresentationSwitchController.prototype.reloadInitSegments = function () {
            return __awaiter(this, void 0, void 0, function () {
                var initSegs, initSegs_1, initSegs_1_1, seg, data, e_1_1;
                var e_1, _a;
                return __generator(this, function (_b) {
                    switch (_b.label) {
                        case 0:
                            initSegs = this.tracker.getInitSegments();
                            this.log.info('Loading init segments:', initSegs.length);
                            _b.label = 1;
                        case 1:
                            _b.trys.push([1, 7, 8, 9]);
                            initSegs_1 = __values(initSegs), initSegs_1_1 = initSegs_1.next();
                            _b.label = 2;
                        case 2:
                            if (!!initSegs_1_1.done) return [3 /*break*/, 6];
                            seg = initSegs_1_1.value;
                            this.log.info('Fetching init:', seg.url);
                            return [4 /*yield*/, fetch(seg.url).then(function (r) { return r.arrayBuffer(); })];
                        case 3:
                            data = _b.sent();
                            return [4 /*yield*/, this.bufferManager.append(data, seg.type)];
                        case 4:
                            _b.sent();
                            _b.label = 5;
                        case 5:
                            initSegs_1_1 = initSegs_1.next();
                            return [3 /*break*/, 2];
                        case 6: return [3 /*break*/, 9];
                        case 7:
                            e_1_1 = _b.sent();
                            e_1 = { error: e_1_1 };
                            return [3 /*break*/, 9];
                        case 8:
                            try {
                                if (initSegs_1_1 && !initSegs_1_1.done && (_a = initSegs_1.return)) _a.call(initSegs_1);
                            }
                            finally { if (e_1) throw e_1.error; }
                            return [7 /*endfinally*/];
                        case 9: return [2 /*return*/];
                    }
                });
            });
        };
        RepresentationSwitchController.prototype.reloadStartupSegments = function () {
            return __awaiter(this, void 0, void 0, function () {
                var segs, segs_1, segs_1_1, seg, data, e_2_1;
                var e_2, _a;
                return __generator(this, function (_b) {
                    switch (_b.label) {
                        case 0:
                            segs = this.tracker.getNextSegments(3);
                            this.log.info('Loading startup segments:', segs.length);
                            _b.label = 1;
                        case 1:
                            _b.trys.push([1, 7, 8, 9]);
                            segs_1 = __values(segs), segs_1_1 = segs_1.next();
                            _b.label = 2;
                        case 2:
                            if (!!segs_1_1.done) return [3 /*break*/, 6];
                            seg = segs_1_1.value;
                            this.log.info('Fetching segment:', seg.url);
                            return [4 /*yield*/, fetch(seg.url).then(function (r) { return r.arrayBuffer(); })];
                        case 3:
                            data = _b.sent();
                            return [4 /*yield*/, this.bufferManager.append(data, seg.type)];
                        case 4:
                            _b.sent();
                            _b.label = 5;
                        case 5:
                            segs_1_1 = segs_1.next();
                            return [3 /*break*/, 2];
                        case 6: return [3 /*break*/, 9];
                        case 7:
                            e_2_1 = _b.sent();
                            e_2 = { error: e_2_1 };
                            return [3 /*break*/, 9];
                        case 8:
                            try {
                                if (segs_1_1 && !segs_1_1.done && (_a = segs_1.return)) _a.call(segs_1);
                            }
                            finally { if (e_2) throw e_2.error; }
                            return [7 /*endfinally*/];
                        case 9: return [2 /*return*/];
                    }
                });
            });
        };
        return RepresentationSwitchController;
    }());

    var ErrorCategory;
    (function (ErrorCategory) {
        ErrorCategory["MSE"] = "MSE";
        ErrorCategory["PLAYBACK"] = "PLAYBACK";
        ErrorCategory["DRM"] = "DRM";
        ErrorCategory["ADAPTATION"] = "ADAPTATION";
        ErrorCategory["TRACKER"] = "TRACKER";
        ErrorCategory["NETWORK"] = "NETWORK";
        ErrorCategory["UNKNOWN"] = "UNKNOWN";
    })(ErrorCategory || (ErrorCategory = {}));

    var KissPlayer = /** @class */ (function (_super) {
        __extends(KissPlayer, _super);
        function KissPlayer(video, options) {
            if (options === void 0) { options = {}; }
            var _this = _super.call(this) || this;
            _this.video = video;
            _this.options = options;
            _this.parser = new ManifestParser();
            _this.sets = new AdaptationSetManager();
            _this.state = new PlayerStateManager(_this.video);
            _this.log = new Logger('Player', 'green');
            _this.tracker = null;
            _this.drm = null;
            _this.bufferMonitor = null;
            _this.segmentLoader = null;
            _this.switcher = null;
            _this.videoReps = [];
            _this.baseUrl = '';
            _this.manifestUrl = '';
            _this.isLive = false;
            _this.refreshTimer = null;
            _this.minimumUpdatePeriod = null;
            if (options.logLevel)
                Logger.setGlobalLevel(options.logLevel);
            _this.mse = new MediaSourceController(video);
            _this.bufferManager = new BufferManager(video);
            _this.attachVideoEvents();
            return _this;
        }
        // -------------------------------------------------------------
        // Video DOM Events
        // -------------------------------------------------------------
        KissPlayer.prototype.attachVideoEvents = function () {
            var _this = this;
            var events = [
                'play',
                'pause',
                'seeking',
                'seeked',
                'waiting',
                'canplay',
                'canplaythrough',
                'loadedmetadata',
                'loadeddata',
                'timeupdate',
                'ended',
                'error',
            ];
            events.forEach(function (event) {
                _this.video.addEventListener(event, function (e) { return _this.emit(event, e); });
            });
        };
        // -------------------------------------------------------------
        // Unload
        // -------------------------------------------------------------
        KissPlayer.prototype.unload = function () {
            return __awaiter(this, void 0, void 0, function () {
                return __generator(this, function (_a) {
                    switch (_a.label) {
                        case 0:
                            this.log.warn('UNLOAD');
                            if (this.refreshTimer)
                                clearTimeout(this.refreshTimer);
                            this.refreshTimer = null;
                            if (this.segmentLoader) {
                                this.segmentLoader.stop();
                                this.segmentLoader = null;
                            }
                            if (this.bufferMonitor) {
                                this.bufferMonitor.stop();
                                this.bufferMonitor = null;
                            }
                            this.state.stop();
                            if (this.mse)
                                this.mse.destroy();
                            if (!this.bufferManager) return [3 /*break*/, 2];
                            return [4 /*yield*/, this.bufferManager.reset()];
                        case 1:
                            _a.sent();
                            _a.label = 2;
                        case 2:
                            this.tracker = null;
                            this.switcher = null;
                            this.video.src = '';
                            return [2 /*return*/];
                    }
                });
            });
        };
        // -------------------------------------------------------------
        // Main LOAD
        // -------------------------------------------------------------
        KissPlayer.prototype.load = function (manifestUrl) {
            return __awaiter(this, void 0, void 0, function () {
                var mpd;
                var _this = this;
                var _a;
                return __generator(this, function (_b) {
                    switch (_b.label) {
                        case 0: return [4 /*yield*/, this.unload()];
                        case 1:
                            _b.sent();
                            this.log.info('Load', manifestUrl);
                            return [4 /*yield*/, this.parser.fetch(manifestUrl)];
                        case 2:
                            mpd = _b.sent();
                            console.log('PARSED MANIFEST: ', mpd);
                            this.manifest = mpd;
                            this.manifestUrl = manifestUrl;
                            this.emit('manifest-loaded', mpd);
                            this.minimumUpdatePeriod = mpd.minimumUpdatePeriod;
                            this.baseUrl = manifestUrl.substring(0, manifestUrl.lastIndexOf('/') + 1);
                            this.isLive = mpd.type === 'dynamic';
                            this.sets.load(mpd);
                            this.emit('adaption-sets', this.sets);
                            this.audioRep = this.sets.getAudioRep();
                            this.videoReps = this.sets.getVideoReps();
                            this.currentVideoRep = this.videoReps[0];
                            this.log.table(this.videoReps, 'Video Reps');
                            this.log.table([this.audioRep], 'Audio Reps');
                            this.tracker = this.isLive
                                ? new LiveSegmentTracker(this.currentVideoRep, this.audioRep, this.videoReps)
                                : new VodSegmentTracker(this.currentVideoRep, this.audioRep, this.baseUrl, this.videoReps);
                            if ((_a = this.options.drm) === null || _a === void 0 ? void 0 : _a.widevine) {
                                this.drm = new DRMController(this.video, this.options.drm.widevine.licenseServer, this.options.drm.widevine.headers || {}, this.videoReps);
                            }
                            this.abr = new AbrEngine(this.videoReps);
                            this.switcher = new RepresentationSwitchController(this.video, this.tracker, this.bufferManager);
                            // MSE ready
                            this.mse.create(function (mediaSource) { return __awaiter(_this, void 0, void 0, function () {
                                var warmCount, segs, segs_1, segs_1_1, seg, data, e_1_1, start, end, delay, target;
                                var e_1, _a;
                                var _this = this;
                                return __generator(this, function (_b) {
                                    switch (_b.label) {
                                        case 0:
                                            this.emit('mse-ready');
                                            if (!this.currentVideoRep || !this.audioRep) {
                                                this.emit('error', {
                                                    category: ErrorCategory.MSE,
                                                    message: 'No video or audio codec',
                                                    fatal: true,
                                                });
                                                return [2 /*return*/];
                                            }
                                            this.bufferManager.init(mediaSource, this.currentVideoRep.codecs, this.audioRep.codecs);
                                            return [4 /*yield*/, this.loadInit()];
                                        case 1:
                                            _b.sent();
                                            if (!(this.isLive && this.tracker instanceof LiveSegmentTracker)) return [3 /*break*/, 11];
                                            warmCount = 60;
                                            segs = this.tracker.getNextNSegments(warmCount);
                                            console.log('segs', segs);
                                            this.log.info("[LIVE] Warmup: fetching ".concat(segs.length, " segments"));
                                            _b.label = 2;
                                        case 2:
                                            _b.trys.push([2, 8, 9, 10]);
                                            segs_1 = __values(segs), segs_1_1 = segs_1.next();
                                            _b.label = 3;
                                        case 3:
                                            if (!!segs_1_1.done) return [3 /*break*/, 7];
                                            seg = segs_1_1.value;
                                            return [4 /*yield*/, fetch(seg.url).then(function (r) { return r.arrayBuffer(); })];
                                        case 4:
                                            data = _b.sent();
                                            return [4 /*yield*/, this.bufferManager.append(data, seg.type)];
                                        case 5:
                                            _b.sent();
                                            _b.label = 6;
                                        case 6:
                                            segs_1_1 = segs_1.next();
                                            return [3 /*break*/, 3];
                                        case 7: return [3 /*break*/, 10];
                                        case 8:
                                            e_1_1 = _b.sent();
                                            e_1 = { error: e_1_1 };
                                            return [3 /*break*/, 10];
                                        case 9:
                                            try {
                                                if (segs_1_1 && !segs_1_1.done && (_a = segs_1.return)) _a.call(segs_1);
                                            }
                                            finally { if (e_1) throw e_1.error; }
                                            return [7 /*endfinally*/];
                                        case 10:
                                            start = this.video.buffered.start(0);
                                            end = this.video.buffered.end(0);
                                            delay = this.manifest.presentationDelay || 10;
                                            target = Math.max(start, end - delay);
                                            this.video.currentTime = target;
                                            this.log.info("[LIVE] bufferStart=".concat(start, ", bufferEnd=").concat(end, ", target=").concat(target));
                                            return [3 /*break*/, 13];
                                        case 11: return [4 /*yield*/, this.loadStartupSegments()];
                                        case 12:
                                            _b.sent();
                                            _b.label = 13;
                                        case 13:
                                            this.video.play();
                                            this.bufferMonitor = new BufferMonitor(this.video);
                                            this.segmentLoader = new SegmentLoader({
                                                bufferMonitor: this.bufferMonitor,
                                                abrEngine: this.abr,
                                                mse: this.bufferManager,
                                                tracker: this.tracker,
                                            });
                                            this.segmentLoader.on('switch-rep', function (nextRep) {
                                                _this.emit('abr-switch', {
                                                    representations: _this.getVideoReps(),
                                                    oldRepresentation: _this.currentVideoRep,
                                                    newRepresentation: nextRep,
                                                });
                                                _this.currentVideoRep = nextRep;
                                                _this.switcher.switchTo(nextRep);
                                            });
                                            this.segmentLoader.start();
                                            this.state.attach(this.segmentLoader, this.bufferMonitor);
                                            return [2 /*return*/];
                                    }
                                });
                            }); });
                            return [2 /*return*/];
                    }
                });
            });
        };
        // -------------------------------------------------------------
        // Refresh Scheduling
        // -------------------------------------------------------------
        KissPlayer.prototype.scheduleRefresh = function (mup) {
            var _this = this;
            var ms = (mup || 4) * 1000; // default 4 seconds if MPD gives no MUP
            this.log.info('[Player] Scheduling MPD refresh in', ms, 'ms');
            setTimeout(function () { return _this.refreshLoop(); }, ms);
        };
        // -------------------------------------------------------------
        // Live Manifest Refresh
        // -------------------------------------------------------------
        KissPlayer.prototype.refreshLoop = function () {
            return __awaiter(this, void 0, void 0, function () {
                var mpd, firstPeriod, newVideoReps, newAudioRep;
                return __generator(this, function (_a) {
                    switch (_a.label) {
                        case 0:
                            if (!this.isLive || !this.tracker || !(this.tracker instanceof LiveSegmentTracker)) {
                                this.log.warn('[Player] refreshLoop called but not live. Skipping.');
                                return [2 /*return*/];
                            }
                            this.log.info('[Player] [LIVE] Refreshing MPD');
                            return [4 /*yield*/, this.parser.fetch(this.baseUrl + 'manifest.mpd')];
                        case 1:
                            mpd = _a.sent();
                            firstPeriod = mpd.periods[0];
                            if (!firstPeriod) {
                                this.log.error('[Player] No periods in refreshed MPD');
                                return [2 /*return*/];
                            }
                            // Update AdaptationSets
                            this.sets.load(mpd);
                            newVideoReps = this.sets.getVideoReps();
                            newAudioRep = this.sets.getAudioRep();
                            this.videoReps = newVideoReps;
                            this.audioRep = newAudioRep;
                            return [2 /*return*/];
                    }
                });
            });
        };
        // -------------------------------------------------------------
        // Init Segments
        // -------------------------------------------------------------
        KissPlayer.prototype.loadInit = function () {
            return __awaiter(this, void 0, void 0, function () {
                var pssh, raw, initList, initList_1, initList_1_1, seg, data, e_2_1;
                var e_2, _a;
                return __generator(this, function (_b) {
                    switch (_b.label) {
                        case 0:
                            if (!this.tracker || !this.sets)
                                return [2 /*return*/];
                            pssh = this.sets.getWidevinePssh();
                            if (!(pssh && this.drm)) return [3 /*break*/, 2];
                            raw = Uint8Array.from(atob(pssh), function (c) { return c.charCodeAt(0); }).buffer;
                            return [4 /*yield*/, this.drm.initWidevine('cenc', raw)];
                        case 1:
                            _b.sent();
                            _b.label = 2;
                        case 2:
                            initList = this.tracker.getInitSegments();
                            _b.label = 3;
                        case 3:
                            _b.trys.push([3, 9, 10, 11]);
                            initList_1 = __values(initList), initList_1_1 = initList_1.next();
                            _b.label = 4;
                        case 4:
                            if (!!initList_1_1.done) return [3 /*break*/, 8];
                            seg = initList_1_1.value;
                            return [4 /*yield*/, fetch(seg.url).then(function (r) { return r.arrayBuffer(); })];
                        case 5:
                            data = _b.sent();
                            return [4 /*yield*/, this.bufferManager.append(data, seg.type)];
                        case 6:
                            _b.sent();
                            _b.label = 7;
                        case 7:
                            initList_1_1 = initList_1.next();
                            return [3 /*break*/, 4];
                        case 8: return [3 /*break*/, 11];
                        case 9:
                            e_2_1 = _b.sent();
                            e_2 = { error: e_2_1 };
                            return [3 /*break*/, 11];
                        case 10:
                            try {
                                if (initList_1_1 && !initList_1_1.done && (_a = initList_1.return)) _a.call(initList_1);
                            }
                            finally { if (e_2) throw e_2.error; }
                            return [7 /*endfinally*/];
                        case 11: return [2 /*return*/];
                    }
                });
            });
        };
        // -------------------------------------------------------------
        // Startup Segments (VOD)
        // -------------------------------------------------------------
        KissPlayer.prototype.loadStartupSegments = function () {
            return __awaiter(this, void 0, void 0, function () {
                var segs, segs_2, segs_2_1, seg, data, e_3_1;
                var e_3, _a;
                return __generator(this, function (_b) {
                    switch (_b.label) {
                        case 0:
                            if (!this.tracker)
                                return [2 /*return*/];
                            segs = this.tracker.getNextSegments();
                            _b.label = 1;
                        case 1:
                            _b.trys.push([1, 7, 8, 9]);
                            segs_2 = __values(segs), segs_2_1 = segs_2.next();
                            _b.label = 2;
                        case 2:
                            if (!!segs_2_1.done) return [3 /*break*/, 6];
                            seg = segs_2_1.value;
                            return [4 /*yield*/, fetch(seg.url).then(function (r) { return r.arrayBuffer(); })];
                        case 3:
                            data = _b.sent();
                            return [4 /*yield*/, this.bufferManager.append(data, seg.type)];
                        case 4:
                            _b.sent();
                            _b.label = 5;
                        case 5:
                            segs_2_1 = segs_2.next();
                            return [3 /*break*/, 2];
                        case 6: return [3 /*break*/, 9];
                        case 7:
                            e_3_1 = _b.sent();
                            e_3 = { error: e_3_1 };
                            return [3 /*break*/, 9];
                        case 8:
                            try {
                                if (segs_2_1 && !segs_2_1.done && (_a = segs_2.return)) _a.call(segs_2);
                            }
                            finally { if (e_3) throw e_3.error; }
                            return [7 /*endfinally*/];
                        case 9: return [2 /*return*/];
                    }
                });
            });
        };
        // -------------------------------------------------------------
        // Player Controls
        // -------------------------------------------------------------
        KissPlayer.prototype.stop = function () {
            this.state.stop();
        };
        KissPlayer.prototype.start = function () {
            this.state.start();
        };
        KissPlayer.prototype.seekTo = function (seconds) {
            return __awaiter(this, void 0, void 0, function () {
                var segs, segs_3, segs_3_1, seg, data, e_4_1;
                var e_4, _a;
                return __generator(this, function (_b) {
                    switch (_b.label) {
                        case 0:
                            if (!this.tracker || !this.segmentLoader)
                                return [2 /*return*/];
                            this.log.info('[SEEK] requested', seconds);
                            this.segmentLoader.stop();
                            this.video.pause();
                            return [4 /*yield*/, this.bufferManager.flushAll()];
                        case 1:
                            _b.sent();
                            this.tracker.updateSegmentPositionsFromTime(seconds);
                            this.video.currentTime = seconds;
                            segs = this.tracker.getNextSegments(2);
                            _b.label = 2;
                        case 2:
                            _b.trys.push([2, 8, 9, 10]);
                            segs_3 = __values(segs), segs_3_1 = segs_3.next();
                            _b.label = 3;
                        case 3:
                            if (!!segs_3_1.done) return [3 /*break*/, 7];
                            seg = segs_3_1.value;
                            return [4 /*yield*/, fetch(seg.url).then(function (r) { return r.arrayBuffer(); })];
                        case 4:
                            data = _b.sent();
                            return [4 /*yield*/, this.bufferManager.append(data, seg.type)];
                        case 5:
                            _b.sent();
                            _b.label = 6;
                        case 6:
                            segs_3_1 = segs_3.next();
                            return [3 /*break*/, 3];
                        case 7: return [3 /*break*/, 10];
                        case 8:
                            e_4_1 = _b.sent();
                            e_4 = { error: e_4_1 };
                            return [3 /*break*/, 10];
                        case 9:
                            try {
                                if (segs_3_1 && !segs_3_1.done && (_a = segs_3.return)) _a.call(segs_3);
                            }
                            finally { if (e_4) throw e_4.error; }
                            return [7 /*endfinally*/];
                        case 10:
                            this.segmentLoader.start();
                            this.video.play();
                            this.log.info('[SEEK] completed');
                            return [2 /*return*/];
                    }
                });
            });
        };
        // -------------------------------------------------------------
        // Getters
        // -------------------------------------------------------------
        KissPlayer.prototype.isLiveStream = function () {
            return this.isLive;
        };
        KissPlayer.prototype.getVideoReps = function () {
            return this.videoReps;
        };
        KissPlayer.prototype.getCurrentVideoRep = function () {
            return this.currentVideoRep;
        };
        KissPlayer.prototype.getAudioRep = function () {
            return this.audioRep;
        };
        KissPlayer.prototype.getTracker = function () {
            return this.tracker;
        };
        KissPlayer.prototype.getCurrentTime = function () {
            return this.video.currentTime;
        };
        KissPlayer.prototype.getDuration = function () {
            return this.video.duration;
        };
        KissPlayer.prototype.getBufferLevel = function () {
            if (!this.bufferMonitor)
                return { start: 0, end: 0, ahead: 0 };
            return this.bufferMonitor.getBufferLevel();
        };
        return KissPlayer;
    }(EventEmitter));
    window.KissPlayer = { KissPlayer: KissPlayer };

    exports.KissPlayer = KissPlayer;

    return exports;

})({});
