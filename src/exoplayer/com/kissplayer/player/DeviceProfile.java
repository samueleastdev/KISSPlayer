package com.kissplayer.player;

import java.util.ArrayList;
import java.util.List;

/**
 * What this device has already taught us, on the ExoPlayer stack.
 *
 * A port of src/web/profile.js, and it must stay a port: the conformance
 * cases in contracts/device-profile/cases.json are the shared definition of
 * correct and `./build.sh profile` runs them against this as well as against
 * the JavaScript and the Swift. Anything changed here that is not changed
 * there is drift.
 *
 * PURE. A profile and one observation in, a NEW profile out. No storage, no
 * clock, no statics that remember anything. Storage is genuinely
 * per-platform - SharedPreferences here, localStorage on the web,
 * UserDefaults on Apple - so the host holds the profile and hands it back,
 * which is the one thing contracts/player-api permits an application to be
 * asked for.
 *
 * JAVA MAKES THE PURITY A DECISION RATHER THAN A GIFT. Swift gets it from
 * value semantics; here a profile is a reference, so learn() copies first and
 * mutates only the copy - including the throughput ring, which is the field a
 * careless port would share and so let the second call see the first one's
 * work. The conformance runner checks exactly that.
 *
 * See contracts/device-profile/SKILL.md and
 * docs/architecture/portable-learning.md.
 */
public final class DeviceProfile {

    /**
     * A profile describes a device running a firmware, and a firmware update
     * invalidates every number in it - vendors change buffer behaviour in
     * point releases and the old cap becomes a guess wearing a measurement's
     * clothes. So the version is part of the key rather than a field inside.
     */
    public static final String SCHEMA = "kiss-profile/3";

    /**
     * How far below the observed cliff to actually sit. Not a round-down for
     * tidiness: the depth at which append threw is the depth at which the set
     * was ALREADY in trouble.
     */
    public static final double SAFETY = 0.6;

    /**
     * Dropped frames over decoded frames, above which this set is not keeping
     * up with what it was handed. The same figure as contracts/abr's decoder
     * rule, and `./build.sh abr` checks the two agree rather than trusting
     * them to.
     */
    public static final double DROP_RATIO = 0.1;

    /**
     * The fewest decoded frames a decode observation may be built from. Two
     * dropped out of ten is 20% and means a period boundary, a seek, or an
     * app going to the background. A ratio is only a fact about a decoder
     * once there are enough frames for it to be one, and there is no soft
     * version of a ceiling that can never be raised again.
     */
    public static final double DECODE_MIN_FRAMES = 120;

    /** How many sessions of sustained throughput to keep. Small on purpose. */
    public static final int THROUGHPUT_HISTORY = 5;

    public String schema = SCHEMA;
    public String key = "";

    public double quotaBytes;     // bytes buffered when append threw. 0 = never seen
    public double quotaSeconds;   // fallback: depth in seconds, bitrate unknown
    public double heldBytes;      // most this set held WITHOUT complaining
    public double heldSeconds;
    public double firstFrameMs;   // best first-frame time observed

    /**
     * WHAT THIS SET CANNOT DECODE, which no bandwidth measurement contains.
     * The segments arrived on time and the frames were lost afterwards, so
     * the bottleneck is the decoder and the only way to know is to have
     * watched it happen.
     */
    public double dropBitrateBps;  // lowest bitrate it dropped frames at
    public double dropHeight;      // lowest height it dropped frames at
    public double cleanBitrateBps; // highest bitrate it decoded cleanly
    public double cleanHeight;

    /** Rebuffers, ever. Not a ceiling - a reason to prefer a buffer-aware policy. */
    public int stalls;

    /**
     * THE ONE FIELD IN HERE THAT IS NOT A DEVICE FACT. A network changes
     * between sessions and a device does not. Kept anyway because startup is
     * the one decision with nothing else to learn from, and folded
     * pessimistically - the lowest of the ring - because it is the field most
     * likely to be wrong.
     */
    public final List<Double> sustainedBps = new ArrayList<>();

    public int observations;

    // ---- identity ------------------------------------------------------

    public static final class Platform {
        public final String name, version, model;
        public Platform(String name, String version, String model) {
            this.name = blank(name) ? "unknown" : name;
            this.version = blank(version) ? "unknown" : version;
            this.model = blank(model) ? "unknown" : model;
        }
        private static boolean blank(String s) { return s == null || s.isEmpty(); }
    }

    public static String keyFor(Platform p) {
        if (p == null) return "unknown/unknown/unknown";
        return p.name + "/" + p.version + "/" + p.model;
    }

    public static DeviceProfile empty(Platform platform) {
        DeviceProfile p = new DeviceProfile();
        p.schema = SCHEMA;
        p.key = keyFor(platform);
        return p;
    }

    /** A deep copy, so a fold cannot reach back into what it was given. */
    private DeviceProfile copy() {
        DeviceProfile n = new DeviceProfile();
        n.schema = schema;
        n.key = key;
        n.quotaBytes = quotaBytes;
        n.quotaSeconds = quotaSeconds;
        n.heldBytes = heldBytes;
        n.heldSeconds = heldSeconds;
        n.firstFrameMs = firstFrameMs;
        n.dropBitrateBps = dropBitrateBps;
        n.dropHeight = dropHeight;
        n.cleanBitrateBps = cleanBitrateBps;
        n.cleanHeight = cleanHeight;
        n.stalls = stalls;
        n.sustainedBps.addAll(sustainedBps);
        n.observations = observations;
        return n;
    }

    // ---- observations --------------------------------------------------

    /**
     * Six kinds. An observation that does not meet the bar for its kind - no
     * bytes, no frames, no milliseconds - is DISCARDED rather than recorded
     * weakly, and the call still counts as an observation so a caller can see
     * that something was offered and rejected.
     */
    public static final class Observation {
        public enum Kind { QUOTA, HELD, DECODE, STALL, THROUGHPUT, FIRST_FRAME }

        public final Kind kind;
        public double bytes, seconds, bitrateBps;
        public double droppedFrames, totalFrames, height;
        public double bps, ms;

        public Observation(Kind kind) { this.kind = kind; }

        public static Observation quota(double seconds, double bitrateBps) {
            Observation o = new Observation(Kind.QUOTA);
            o.seconds = seconds; o.bitrateBps = bitrateBps;
            return o;
        }
        public static Observation held(double seconds, double bitrateBps) {
            Observation o = new Observation(Kind.HELD);
            o.seconds = seconds; o.bitrateBps = bitrateBps;
            return o;
        }
        public static Observation decode(double dropped, double total,
                                         double bitrateBps, double height) {
            Observation o = new Observation(Kind.DECODE);
            o.droppedFrames = dropped; o.totalFrames = total;
            o.bitrateBps = bitrateBps; o.height = height;
            return o;
        }
        public static Observation stall() { return new Observation(Kind.STALL); }
        public static Observation throughput(double bps) {
            Observation o = new Observation(Kind.THROUGHPUT);
            o.bps = bps;
            return o;
        }
        public static Observation firstFrame(double ms) {
            Observation o = new Observation(Kind.FIRST_FRAME);
            o.ms = ms;
            return o;
        }

        /**
         * Bytes, exact if the caller counted them, derived if it knew the
         * bitrate, and absent otherwise. NEVER guessed from a default
         * bitrate: a wrong bitrate here produces a wrong cap that looks
         * measured.
         */
        double derivedBytes() {
            if (bytes > 0) return bytes;
            if (seconds > 0 && bitrateBps > 0) return seconds * bitrateBps / 8;
            return 0;
        }

        /** The wire name, which is what cases.json carries. */
        public static Kind kindOf(String wire) {
            if ("quota".equals(wire)) return Kind.QUOTA;
            if ("held".equals(wire)) return Kind.HELD;
            if ("decode".equals(wire)) return Kind.DECODE;
            if ("stall".equals(wire)) return Kind.STALL;
            if ("throughput".equals(wire)) return Kind.THROUGHPUT;
            if ("firstFrame".equals(wire)) return Kind.FIRST_FRAME;
            return null;
        }
    }

    // ---- the fold ------------------------------------------------------

    /** Fold one observation into a profile and return a NEW profile. */
    public static DeviceProfile learn(DeviceProfile profile, Observation o, Platform platform) {
        String key = keyFor(platform);

        /* A profile for a different device - or a different firmware on the
           same device - is not evidence about this one. Replaced rather than
           merged, because merging two devices' caps produces a number that
           describes neither. */
        DeviceProfile p = profile;
        if (p == null || !SCHEMA.equals(p.schema) || !key.equals(p.key)) {
            p = empty(platform);
        }

        DeviceProfile next = p.copy();
        next.schema = SCHEMA;
        next.key = key;
        next.observations++;

        if (o == null) return next;
        double bytes = o.derivedBytes();

        if (o.kind == Observation.Kind.QUOTA && (bytes > 0 || o.seconds > 0)) {
            /* HARD EVIDENCE, AND IT ONLY EVER LOWERS. The set failed here;
               that it once managed more proves nothing about now, because the
               earlier run may simply have been a quieter scene at a lower
               bitrate. Taking the smallest failure ever seen is the only safe
               fold. */
            if (bytes > 0) {
                next.quotaBytes = next.quotaBytes > 0
                        ? Math.min(next.quotaBytes, bytes) : bytes;
                if (next.heldBytes >= next.quotaBytes) next.heldBytes = 0;
            }
            if (o.seconds > 0) {
                next.quotaSeconds = next.quotaSeconds > 0
                        ? Math.min(next.quotaSeconds, o.seconds) : o.seconds;
                /* A failure at or below what we believed the set could hold
                   means that belief was wrong. Keeping it would let a stale
                   success argue with a fresh failure. */
                if (next.heldSeconds >= next.quotaSeconds) next.heldSeconds = 0;
            }

        } else if (o.kind == Observation.Kind.HELD && (bytes > 0 || o.seconds > 0)) {
            /* SOFT EVIDENCE, AND IT ONLY EVER RAISES - and never past a known
               failure. "It did not break this time" is the weakest claim in
               streaming. */
            if (bytes > 0) {
                if (bytes > next.heldBytes) next.heldBytes = bytes;
                if (next.quotaBytes > 0 && next.heldBytes >= next.quotaBytes) {
                    next.heldBytes = next.quotaBytes;
                }
            }
            if (o.seconds > 0) {
                if (o.seconds > next.heldSeconds) next.heldSeconds = o.seconds;
                if (next.quotaSeconds > 0 && next.heldSeconds >= next.quotaSeconds) {
                    next.heldSeconds = next.quotaSeconds;
                }
            }

        } else if (o.kind == Observation.Kind.DECODE && o.totalFrames >= DECODE_MIN_FRAMES) {
            /* A DECODE OBSERVATION IS A RATIO, AND A RATIO NEEDS FRAMES.
               Below the floor it is discarded entirely rather than recorded
               weakly. */
            double ratio = o.droppedFrames > 0 ? o.droppedFrames / o.totalFrames : 0;

            if (ratio > DROP_RATIO) {
                /* HARD EVIDENCE. This set failed to decode this rendition,
                   and that it managed it in some quieter scene proves
                   nothing about now. */
                if (o.bitrateBps > 0) {
                    next.dropBitrateBps = next.dropBitrateBps > 0
                            ? Math.min(next.dropBitrateBps, o.bitrateBps) : o.bitrateBps;
                    /* A drop at or below a believed clean rendition means
                       that belief was wrong, exactly as a quota failure
                       invalidates a held depth. */
                    if (next.cleanBitrateBps >= next.dropBitrateBps) next.cleanBitrateBps = 0;
                }
                if (o.height > 0) {
                    next.dropHeight = next.dropHeight > 0
                            ? Math.min(next.dropHeight, o.height) : o.height;
                    if (next.cleanHeight >= next.dropHeight) next.cleanHeight = 0;
                }

            } else {
                /* SOFT EVIDENCE, AND IT MAY NEVER REACH A KNOWN FAILURE. */
                if (o.bitrateBps > next.cleanBitrateBps) next.cleanBitrateBps = o.bitrateBps;
                if (next.dropBitrateBps > 0 && next.cleanBitrateBps >= next.dropBitrateBps) {
                    next.cleanBitrateBps = 0;
                }
                if (o.height > next.cleanHeight) next.cleanHeight = o.height;
                if (next.dropHeight > 0 && next.cleanHeight >= next.dropHeight) {
                    next.cleanHeight = 0;
                }
            }

        } else if (o.kind == Observation.Kind.STALL) {
            /* Counted, never decremented. A set that has stalled is a set
               that can stall, and a session that did not is not evidence it
               has stopped. */
            next.stalls++;

        } else if (o.kind == Observation.Kind.THROUGHPUT && o.bps > 0) {
            /* The last few sessions, oldest dropped. A ring and not a mean,
               because a mean cannot forget a network the viewer has moved
               off. */
            next.sustainedBps.add(o.bps);
            while (next.sustainedBps.size() > THROUGHPUT_HISTORY) next.sustainedBps.remove(0);

        } else if (o.kind == Observation.Kind.FIRST_FRAME && o.ms > 0) {
            next.firstFrameMs = next.firstFrameMs > 0
                    ? Math.min(next.firstFrameMs, o.ms) : o.ms;
        }

        return next;
    }

    // ---- the facts a player uses ---------------------------------------

    public static final class Facts {
        public double deviceAheadCap;
        public String confidence = "none";
        public double firstFrameMs;
        public double decodeDropBitrateBps;
        public double decodeDropHeight;
        public double decodeCleanBitrateBps;
        public String decodeConfidence = "none";
        /** The same evidence as an INCLUSIVE ceiling a framework can take -
         *  setMaxVideoBitrate here. 0 means do not set one. */
        public double decodePeakBitRate;
        /** And as a resolution ceiling, for setMaxVideoSize. */
        public double decodeMaxHeight;
        public int stalls;
        public double startupBps;
        public int sessions;
    }

    /**
     * The numbers a player actually uses, FOR THE STREAM IT IS ABOUT TO PLAY.
     *
     * BYTES FIRST, ALWAYS. A television's buffer limit is a memory limit, so
     * it is measured in bytes; the harness measures at 200kbps, where sixty
     * seconds is roughly two seconds of a 6Mbps programme. Carrying that 60
     * forward as a seconds-cap would be thirty times wrong in the direction
     * that breaks televisions, which is why this takes a bitrate at all.
     */
    public static Facts facts(DeviceProfile p, Platform platform, double bitrateBps) {
        if (p == null || !SCHEMA.equals(p.schema)
                || (platform != null && !keyFor(platform).equals(p.key))) {
            /* UNKNOWN IS NOT UNLIMITED. contracts/buffer treats a cap of 0 as
               "not measured" and applies its own preference, which is the
               right default for a set nobody has tested. */
            return decorate(null, 0, "none", 0);
        }

        if (p.quotaBytes > 0 && bitrateBps > 0) {
            return decorate(p, round3(p.quotaBytes * SAFETY / (bitrateBps / 8)), "measured",
                            p.firstFrameMs);
        }

        /* Seconds, with no way to re-scale them. Honest but weaker, and SAID
           to be weaker: a caller that cannot tell these apart will eventually
           trust a 200kbps measurement on a 6Mbps stream. */
        if (p.quotaSeconds > 0) {
            return decorate(p, round3(p.quotaSeconds * SAFETY), "measured-seconds",
                            p.firstFrameMs);
        }

        /* Never seen it fail. That is not a cap, and inventing one from a
           success would be exactly the overconfidence to avoid. */
        return decorate(p, 0, (p.heldBytes > 0 || p.heldSeconds > 0) ? "held" : "none",
                        p.firstFrameMs);
    }

    /**
     * The facts that do not depend on which memory-cliff branch answered.
     * Separate because they are about different hardware: the cliff is
     * memory, these are the decoder, the history of stalls and what the line
     * did last time. So the decode facts carry their own word for how well
     * they are known - a caller reading `confidence` must not be led to
     * believe it covers both.
     */
    private static Facts decorate(DeviceProfile p, double cap, String confidence,
                                  double firstFrameMs) {
        Facts f = new Facts();
        f.deviceAheadCap = cap;
        f.confidence = confidence;
        f.firstFrameMs = firstFrameMs;
        f.decodeDropBitrateBps = p == null ? 0 : p.dropBitrateBps;
        f.decodeDropHeight = p == null ? 0 : p.dropHeight;
        f.decodeCleanBitrateBps = p == null ? 0 : p.cleanBitrateBps;
        f.decodeConfidence = (f.decodeDropBitrateBps > 0 || f.decodeDropHeight > 0)
                ? "measured"
                : (f.decodeCleanBitrateBps > 0 ? "clean-so-far" : "none");
        f.decodePeakBitRate = ceiling(f.decodeDropBitrateBps, f.decodeCleanBitrateBps);
        f.decodeMaxHeight = ceiling(f.decodeDropHeight, p == null ? 0 : p.cleanHeight);
        f.stalls = p == null ? 0 : p.stalls;

        /* THE LOWEST OF THE LAST FEW SESSIONS, not the mean and not the
           latest. An optimistic startup rendition costs a stall in the first
           seconds of a programme, which is the most visible stall there is;
           a pessimistic one costs one upshift, which the viewer does not see.
           The two errors are not the same size, so the fold is not
           symmetric. */
        double startup = 0;
        if (p != null) {
            for (double v : p.sustainedBps) {
                if (v > 0 && (startup == 0 || v < startup)) startup = v;
            }
            f.sessions = p.sustainedBps.size();
        }
        f.startupBps = startup;
        return f;
    }

    /**
     * AN EXCLUSIVE "drops at or above here" BECOMES AN INCLUSIVE "allow up to
     * here".
     *
     * contracts/abr's decode restriction excludes a rendition at or above the
     * one that dropped, which is the exact rule and needs the ladder to apply
     * it. A framework ceiling has no ladder and admits everything at or below
     * a number, so the forms are not interchangeable and the conversion
     * happens once - here - rather than in each client.
     *
     * The highest rendition known to decode wins when there is one: measured,
     * exact, no arithmetic. Otherwise one unit below the drop, because a
     * ceiling equal to the dropping rendition admits it.
     */
    private static double ceiling(double drop, double clean) {
        if (!(drop > 0)) return 0;
        if (clean > 0 && clean < drop) return clean;
        return drop - 1;
    }

    /**
     * Three decimals, matching the reference's toFixed(3). The fixtures
     * compare exact numbers, so the rounding is part of the contract rather
     * than a presentation detail.
     */
    private static double round3(double n) {
        return Math.round(n * 1000.0) / 1000.0;
    }
}
