package com.kissplayer.player;

/**
 * What to do when a request fails, on the ExoPlayer stack.
 *
 * A port of src/web/retry.js, and it must stay a port: the conformance cases
 * in contracts/resilience/cases.json are the shared definition of correct and
 * `./build.sh resilience` runs them against this as well as against the
 * JavaScript and the Swift. Anything changed here that is not changed there
 * is drift.
 *
 * THREE DECISIONS, and the first is the one that matters:
 *
 *   classify   is this worth asking again at all
 *   plan       if so, how many times and how far apart
 *   nextStep   when retries are spent, what is left to try
 *
 * All three are pure. A failure and some context go in, an answer comes out,
 * and nothing is remembered between calls - which is what lets a gate check
 * them without unplugging anything. There is no clock in here and no random
 * number: plan() returns a jitter RANGE and the caller applies it, which is
 * the only reason the fleet property below can be checked at all.
 *
 * THE CLASSIFICATION IS THE HARD PART, not the backoff loop. A 404 on a VOD
 * segment is permanent; the same 404 at the live edge means "not published
 * yet" and will succeed in two seconds. Getting that backwards either gives up
 * on a healthy stream or hammers a server for a segment that will never exist.
 *
 * WHAT THIS STACK DOES NOT YET DO WITH IT. Nothing calls this. Media3 retries
 * inside its own loaders on its own schedule, and this client has never
 * characterised that schedule, so the policy is a checked definition rather
 * than a working loop here. See docs/architecture/portable-learning.md, and
 * contracts/client-parity, which records it as deferred rather than
 * impossible.
 */
public final class RetryPolicy {

    /**
     * Deliberately small. Each extra attempt is latency the viewer sees, and
     * on a live stream it is latency the segment may not survive.
     */
    public static final int SEGMENT_ATTEMPTS = 3;
    /** Cheap, and everything else depends on it. */
    public static final int MANIFEST_ATTEMPTS = 5;
    /** A stall per attempt on a constrained set - contracts/drm-continuity. */
    public static final int LICENCE_ATTEMPTS = 2;

    public static final int BASE_DELAY_MS = 250;
    public static final int MAX_DELAY_MS = 4000;

    private RetryPolicy() { }

    // ---- vocabulary ----------------------------------------------------

    /**
     * The wire names are the contract: cases.json compares them as text, so a
     * rename here is a rename in three implementations.
     */
    public enum Kind {
        TRANSIENT("transient"), NOT_YET("notYet"), MISSING("missing"),
        BEHIND_WINDOW("behindWindow"), AUTH("auth"), HTTP("http"),
        NETWORK("network"), LOCAL("local"), UNKNOWN("unknown");

        public final String wire;
        Kind(String wire) { this.wire = wire; }

        public static Kind of(String wire) {
            for (Kind k : values()) if (k.wire.equals(wire)) return k;
            return UNKNOWN;
        }
    }

    public enum What {
        SEGMENT("segment"), MANIFEST("manifest"), LICENCE("licence");

        public final String wire;
        What(String wire) { this.wire = wire; }

        public static What of(String wire) {
            for (What w : values()) if (w.wire.equals(wire)) return w;
            return SEGMENT;
        }
    }

    public enum Track {
        VIDEO("video"), AUDIO("audio"), TEXT("text");

        public final String wire;
        Track(String wire) { this.wire = wire; }

        public static Track of(String wire) {
            for (Track t : values()) if (t.wire.equals(wire)) return t;
            return VIDEO;
        }
    }

    public enum Action {
        REJOIN_LIVE("rejoinLive"), FAIL("fail"), DROP_TRACK("dropTrack"),
        DOWNSHIFT("downshift"), SKIP_SEGMENT("skipSegment");

        public final String wire;
        Action(String wire) { this.wire = wire; }
    }

    /**
     * Everything that changes the answer. Defaults match the reference's
     * `ctx || {}` - an absent field is false or zero, never a guess.
     */
    public static final class Context {
        public What what = What.SEGMENT;
        public int attempt;
        public boolean live;
        public boolean atLiveEdge;
        public double segmentSeconds;
        public double deadlineMs;

        // nextStep only
        public Kind kind = Kind.UNKNOWN;
        public Track track = Track.VIDEO;
        public boolean hasLowerRendition;
        public boolean isInitSegment;

        public static Context of(What what, int attempt) {
            Context c = new Context();
            c.what = what;
            c.attempt = attempt;
            return c;
        }
    }

    public static final class Verdict {
        public final boolean retryable;
        public final Kind kind;
        /** For a human reading a television's log, not for a branch. */
        public final String reason;

        Verdict(boolean retryable, Kind kind, String reason) {
            this.retryable = retryable; this.kind = kind; this.reason = reason;
        }
    }

    public static final class Plan {
        public final boolean retry;
        public final int delayMs;
        /** A RANGE, not an applied value. See plan(). */
        public final int jitterMs;
        public final Kind kind;
        public final String reason;

        Plan(boolean retry, int delayMs, int jitterMs, Kind kind, String reason) {
            this.retry = retry; this.delayMs = delayMs; this.jitterMs = jitterMs;
            this.kind = kind; this.reason = reason;
        }
    }

    public static final class Step {
        public final Action action;
        public final String reason;

        Step(Action action, String reason) { this.action = action; this.reason = reason; }
    }

    // ---- classify --------------------------------------------------------

    public static Verdict classify(String failure, Context ctx) {
        String f = failure == null ? "" : failure;
        Context c = ctx == null ? new Context() : ctx;
        int status = httpStatus(f);

        if (status > 0) {
            /* 408 and 429 are the server asking to be asked again. 5xx is the
               server having a bad moment. Both are the ordinary case on a busy
               live event and both recover. */
            if (status == 408 || status == 429 || status >= 500) {
                return new Verdict(true, Kind.TRANSIENT, "HTTP " + status + " is transient");
            }

            /* 404 IS TWO DIFFERENT FAILURES. At the live edge the packager has
               simply not written it yet and it will exist shortly. Anywhere
               else it is a segment that does not exist and never will, and
               retrying is a server hammered for nothing. */
            if (status == 404) {
                if (c.live && c.atLiveEdge) {
                    return new Verdict(true, Kind.NOT_YET,
                            "HTTP 404 at the live edge: not published yet");
                }
                return new Verdict(false, Kind.MISSING,
                        "HTTP 404 and this is not the live edge");
            }

            /* 410 is the server stating that it HAS been written and is gone.
               On live that means the player has fallen out of the availability
               window, which retrying cannot fix and rejoining the edge can. */
            if (status == 410) {
                return new Verdict(false, c.live ? Kind.BEHIND_WINDOW : Kind.MISSING,
                        c.live ? "HTTP 410: fallen behind the availability window"
                               : "HTTP 410: gone");
            }

            if (status == 401 || status == 403) {
                return new Verdict(false, Kind.AUTH,
                        "HTTP " + status + ": a token problem, not a network one");
            }

            return new Verdict(false, Kind.HTTP, "HTTP " + status);
        }

        if (has(f, "timeout")) {
            return new Verdict(true, Kind.TRANSIENT, "timed out");
        }

        /* A TRANSPORT CANNOT TELL CORS FROM A DROPPED CONNECTION. On the web
           both arrive as an error with status 0, and the two want opposite
           answers: a CORS misconfiguration will never succeed, a dropped
           connection usually will on the next attempt. Treated as retryable
           with the normal small budget, because a network drop is the common
           case and a CORS problem simply fails its two retries quickly and
           then reports itself. */
        if (has(f, "network") || has(f, "CORS")) {
            return new Verdict(true, Kind.NETWORK,
                    "network error or CORS; indistinguishable from here");
        }

        /* A throw from the request itself is this code being wrong, not the
           network. */
        if (has(f, "threw")) {
            return new Verdict(false, Kind.LOCAL, "the request threw locally");
        }

        return new Verdict(true, Kind.UNKNOWN, "unrecognised failure");
    }

    /**
     * The first `HTTP nnn` in the message, or 0. Hand-scanned rather than
     * regexed: it is the reference's /HTTP (\d{3})/ and nothing more, and a
     * short scan is easier to check against it than a pattern is.
     */
    private static int httpStatus(String f) {
        final String needle = "HTTP ";
        int from = 0;
        while (true) {
            int at = f.indexOf(needle, from);
            if (at < 0 || at + needle.length() + 3 > f.length()) return 0;
            String digits = f.substring(at + needle.length(), at + needle.length() + 3);
            boolean allDigits = true;
            for (int i = 0; i < 3; i++) {
                if (!Character.isDigit(digits.charAt(i))) { allDigits = false; break; }
            }
            if (allDigits) return Integer.parseInt(digits);
            from = at + 1;
        }
    }

    private static boolean has(String haystack, String needle) {
        return haystack.toLowerCase().contains(needle.toLowerCase());
    }

    // ---- plan ------------------------------------------------------------

    /**
     * Should this be attempted again, and after how long.
     *
     * `ctx.attempt` is how many attempts have already been made, so the first
     * call after a first failure passes 1.
     */
    public static Plan plan(String failure, Context ctx) {
        Context c = ctx == null ? new Context() : ctx;
        Verdict verdict = classify(failure, c);
        if (!verdict.retryable) {
            return new Plan(false, 0, 0, verdict.kind, verdict.reason);
        }

        int max = c.what == What.MANIFEST ? MANIFEST_ATTEMPTS
                : c.what == What.LICENCE ? LICENCE_ATTEMPTS
                : SEGMENT_ATTEMPTS;
        int attempt = c.attempt > 0 ? c.attempt : 1;

        if (attempt >= max) {
            return new Plan(false, 0, 0, verdict.kind, "out of attempts after " + attempt);
        }

        /* Exponential, capped. */
        double delay = BASE_DELAY_MS * Math.pow(2, attempt - 1);
        if (delay > MAX_DELAY_MS) delay = MAX_DELAY_MS;

        /* A SEGMENT HAS A SHELF LIFE ON LIVE. Waiting four seconds for a
           two-second segment means the playhead has moved past the point of
           wanting it, so the wait buys a stall and then a useless segment.
           Hold the total wait under one segment. */
        if (c.live && c.segmentSeconds > 0 && c.what == What.SEGMENT) {
            double cap = c.segmentSeconds * 1000;
            if (delay > cap) delay = cap;
        }

        /* A caller may impose a hard deadline - the live edge arriving, or a
           channel change. Nothing is worth retrying past it. */
        if (c.deadlineMs > 0 && delay > c.deadlineMs) {
            return new Plan(false, 0, 0, verdict.kind, "no time left before the deadline");
        }

        /* JITTER IS NOT A REFINEMENT, IT IS THE POINT.
         *
         * Backoff alone spreads one client's attempts over time. It does
         * nothing about three million clients that all failed at the same
         * instant - a kickoff, a halftime whistle, a regional outage - and all
         * back off by exactly 250ms, arriving together again at exactly the
         * same moment. That is a retry storm, and the player's policy is part
         * of the licence service's capacity plan whether anyone planned it
         * that way or not.
         *
         * Returned as a RANGE rather than applied here, because a random
         * number makes a function uncheckable and this one is gated. The
         * caller waits delayMs + random() * jitterMs, which is where the clock
         * and the randomness both belong. A caller that ignores it still backs
         * off; it just backs off in step with everybody else. */
        int ms = (int) delay;
        return new Plan(true, ms, ms, verdict.kind, verdict.reason);
    }

    // ---- timeoutMs -------------------------------------------------------

    /**
     * How long to wait for a response before calling it a timeout.
     *
     * A FLAT TIMEOUT IS WRONG FOR EVERYTHING. The web loader used 25 seconds
     * for every request, which for a two-second live segment means waiting 25
     * seconds before even CONSIDERING a retry - by which time the segment has
     * left the availability window and the answer no longer matters. A bounded
     * timeout is what makes a controlled failure possible at all.
     */
    public static int timeoutMs(Context ctx) {
        Context c = ctx == null ? new Context() : ctx;
        if (c.what == What.MANIFEST) return 10000;
        /* A licence is on the critical path to the first frame and is the
           thing that saturates first at a kickoff. Waiting longer does not
           make a saturated service answer. */
        if (c.what == What.LICENCE) return 8000;

        /* A segment is worth roughly as long as the media it carries, with a
           floor for the handshake and a ceiling so a VOD seek is not abandoned
           on a slow connection. */
        double seg = c.segmentSeconds > 0 ? c.segmentSeconds : 4;
        double ms = seg * 1000 * (c.live ? 2 : 4);
        if (ms < 3000) ms = 3000;
        if (ms > 20000) ms = 20000;
        return (int) ms;
    }

    // ---- nextStep --------------------------------------------------------

    /**
     * Retries are spent. What is left?
     *
     * The web loader used to answer "abandon the period", which is the most
     * destructive option available and was the only one. There are cheaper
     * ones, and they already exist in a player.
     */
    public static Step nextStep(Context ctx) {
        Context c = ctx == null ? new Context() : ctx;

        /* Fallen out of the live window. No amount of retrying or downshifting
           helps; the only move is to rejoin where the stream actually is. */
        if (c.kind == Kind.BEHIND_WINDOW) {
            return new Step(Action.REJOIN_LIVE,
                    "behind the availability window; rejoin at the edge");
        }

        /* A token problem is not a network problem and the host owns it. */
        if (c.kind == Kind.AUTH) {
            return new Step(Action.FAIL, "authorisation failed; the host must renew it");
        }

        /* AN INIT SEGMENT IS NOT OPTIONAL. Without it nothing in that track
           can be decoded, so there is no "skip it and carry on". */
        if (c.isInitSegment) {
            if (c.track != Track.VIDEO) {
                return new Step(Action.DROP_TRACK,
                        "initialisation failed; continuing without " + c.track.wire);
            }
            return new Step(Action.FAIL, "video initialisation failed");
        }

        /* A CHEAPER RENDITION IS A SMALLER REQUEST. If the network is the
           problem, asking for less of it is the most likely thing to work, and
           contracts/abr already knows how to choose one. */
        if (c.hasLowerRendition) {
            return new Step(Action.DOWNSHIFT, "retries spent; trying a cheaper rendition");
        }

        /* AUDIO OR TEXT FAILING MUST NOT KILL VIDEO. A programme with no
           subtitles is a degraded programme; a black screen is not a
           programme. */
        if (c.track == Track.TEXT || c.track == Track.AUDIO) {
            return new Step(Action.DROP_TRACK, "continuing without " + c.track.wire);
        }

        /* SKIP, DO NOT ABANDON. One missing video segment is a hole, and a
           player that can jump holes loses a few seconds rather than the rest
           of the programme. */
        return new Step(Action.SKIP_SEGMENT, "skipping one segment and carrying on");
    }
}
