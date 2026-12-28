import com.kissplayer.player.RetryPolicy;
import com.kissplayer.player.RetryPolicy.Context;
import com.kissplayer.player.RetryPolicy.Kind;
import com.kissplayer.player.RetryPolicy.Track;
import com.kissplayer.player.RetryPolicy.What;

import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.TreeSet;


/**
 * cases.json against the Java port, so the exoplayer stack is held to the same
 * definition of correct as the JavaScript reference and the Swift port.
 *
 * Reads the fixture with contracts/JsonFixture.java, which says why a nested
 * fixture gets a parser rather than a regex.
 *
 * Run by `./build.sh resilience`.
 */
public final class RetryPolicyCases {

    private static final String G = "\u001B[0;32m", R = "\u001B[0;31m",
                                D = "\u001B[2m", N = "\u001B[0m";

    private static int failed = 0;

    public static void main(String[] args) throws Exception {
        String text = new String(Files.readAllBytes(Paths.get(args[0])), "UTF-8");
        Map<String, Object> doc = JsonFixture.asMap(new JsonFixture(text).value());

        // ---- classify ---------------------------------------------------
        for (Object co : JsonFixture.asList(doc.get("classify"))) {
            Map<String, Object> c = JsonFixture.asMap(co);
            Map<String, Object> expect = JsonFixture.asMap(c.get("expect"));
            boolean wantRetry = JsonFixture.bool(expect.get("retryable"));
            String wantKind = JsonFixture.str(expect.get("kind"), "");
            RetryPolicy.Verdict got = RetryPolicy.classify(
                    JsonFixture.str(c.get("failure"), null),
                    context(JsonFixture.asMap(c.get("ctx"))));
            boolean bad = got.retryable != wantRetry || !got.kind.wire.equals(wantKind);
            check(JsonFixture.str(c.get("name"), "(unnamed)"),
                    JsonFixture.str(c.get("why"), ""), bad,
                    "-> " + (got.retryable ? "retry" : "fatal") + " / " + got.kind.wire
                    + (bad ? " (wanted " + (wantRetry ? "retry" : "fatal") + " / " + wantKind + ")"
                           : ""));
        }

        // ---- plan ---------------------------------------------------------
        for (Object co : JsonFixture.asList(doc.get("plan"))) {
            Map<String, Object> c = JsonFixture.asMap(co);
            Map<String, Object> expect = JsonFixture.asMap(c.get("expect"));
            boolean wantRetry = JsonFixture.bool(expect.get("retry"));
            RetryPolicy.Plan got = RetryPolicy.plan(
                    JsonFixture.str(c.get("failure"), null),
                    context(JsonFixture.asMap(c.get("ctx"))));
            boolean bad = got.retry != wantRetry;
            if (!bad && expect.get("delayMs") != null) {
                bad = got.delayMs != (int) JsonFixture.num(expect.get("delayMs"));
            }
            check(JsonFixture.str(c.get("name"), "(unnamed)"),
                    JsonFixture.str(c.get("why"), ""), bad,
                    "-> " + (got.retry ? "retry in " + got.delayMs + "ms" : "no retry"));
        }

        // ---- nextStep -------------------------------------------------------
        for (Object co : JsonFixture.asList(doc.get("nextStep"))) {
            Map<String, Object> c = JsonFixture.asMap(co);
            String want = JsonFixture.str(c.get("expect"), "");
            RetryPolicy.Step got = RetryPolicy.nextStep(context(JsonFixture.asMap(c.get("ctx"))));
            check(JsonFixture.str(c.get("name"), "(unnamed)"),
                    JsonFixture.str(c.get("why"), ""),
                    !got.action.wire.equals(want), "-> " + got.action.wire);
        }

        // ---- the properties --------------------------------------------------
        List<String> bad = sweep();
        TreeSet<String> actions = actions();
        if (!bad.isEmpty()) {
            failed += bad.size();
            for (int i = 0; i < Math.min(6, bad.size()); i++) {
                System.out.println("  " + R + "FAIL" + N + " property: " + bad.get(i));
            }
            if (bad.size() > 6) {
                System.out.println("       " + D + "and " + (bad.size() - 6) + " more" + N);
            }
        } else {
            System.out.println("  " + G + "ok" + N
                    + "   properties hold in Java too: jitter spreads a 3000-client fleet");
            System.out.println("       " + D
                    + "that failed together, every sequence terminates, fatals are never" + N);
            System.out.println("       " + D
                    + "retried, timeouts are bounded, and nextStep always answers" + N);
            System.out.println("       " + D + "(" + String.join(", ", actions) + ")" + N);
        }

        int total = JsonFixture.asList(doc.get("classify")).size()
                + JsonFixture.asList(doc.get("plan")).size()
                + JsonFixture.asList(doc.get("nextStep")).size();

        System.out.println();
        if (failed > 0) {
            System.out.println(R + failed + " Java resilience failure(s)." + N);
            System.exit(1);
        }
        System.out.println(G + "The Java port holds: " + total + " case(s) and 5 properties." + N);
    }

    private static void check(String name, String why, boolean bad, String detail) {
        if (bad) {
            failed++;
            System.out.println("  " + R + "FAIL" + N + " " + name);
            System.out.println("       " + D + detail + N);
            System.out.println("       " + D + why + N);
        } else {
            System.out.println("  " + G + "ok" + N + "   " + name + " " + D + detail + N);
        }
    }

    /**
     * A retry policy is a FLEET behaviour, and a table of single decisions
     * cannot say anything about a fleet. These are the five the JavaScript is
     * held to, reproduced rather than assumed.
     */
    private static List<String> sweep() {
        List<String> bad = new ArrayList<String>();

        // 1. THE RETRY STORM. Three thousand clients that all failed at the
        //    same instant. Without jitter every one of them returns at the
        //    same millisecond and a service that was merely slow becomes one
        //    that is down. This is the property the whole jitterMs field
        //    exists for.
        final int clients = 3000;
        int synced = peakPerBucket(clients, false);
        int spread = peakPerBucket(clients, true);
        if (synced != clients) {
            bad.add("without jitter the fleet should arrive together, got " + synced);
        }
        if (spread > clients / 4) {
            bad.add("jitter left " + spread + " of " + clients + " clients in one 25ms bucket");
        }

        // 2. EVERY RETRY SEQUENCE TERMINATES. A policy that can loop forever
        //    is worse than one that gives up immediately.
        for (What what : What.values()) {
            int attempt = 1, guard = 0;
            while (RetryPolicy.plan("HTTP 503", Context.of(what, attempt)).retry) {
                attempt++;
                if (++guard > 100) { bad.add(what.wire + " retries never terminate"); break; }
            }
        }

        // 3. A FATAL CLASSIFICATION IS NEVER RETRIED, at any attempt number.
        String[] fatals = { "HTTP 404", "HTTP 403", "HTTP 410", "send threw: x" };
        for (String f : fatals) {
            for (int a = 1; a <= 10; a++) {
                if (RetryPolicy.plan(f, Context.of(What.SEGMENT, a)).retry) {
                    bad.add(f + " was retried at attempt " + a);
                }
            }
        }

        // 4. nextStep ALWAYS has an answer. "Nothing to do" is not one of the
        //    options, because the caller has to do something.
        if (actions().size() < 4) {
            bad.add("nextStep only ever answered " + String.join(", ", actions()));
        }

        // 5. TIMEOUTS ARE BOUNDED AND ORDERED. A flat 25s for a 2s live
        //    segment is waiting past the point where the answer matters.
        Context liveCtx = Context.of(What.SEGMENT, 1);
        liveCtx.live = true;
        liveCtx.segmentSeconds = 2;
        Context vodCtx = Context.of(What.SEGMENT, 1);
        vodCtx.segmentSeconds = 4;
        int liveSeg = RetryPolicy.timeoutMs(liveCtx);
        int vodSeg = RetryPolicy.timeoutMs(vodCtx);
        if (!(liveSeg < vodSeg)) bad.add("a live segment should time out sooner than a VOD one");
        int[] all = { liveSeg, vodSeg,
                      RetryPolicy.timeoutMs(Context.of(What.LICENCE, 1)),
                      RetryPolicy.timeoutMs(Context.of(What.MANIFEST, 1)) };
        for (int t : all) {
            if (!(t >= 3000 && t <= 20000)) {
                bad.add("timeout " + t + "ms is outside the bounded range");
            }
        }

        return bad;
    }

    private static int peakPerBucket(int clients, boolean useJitter) {
        Random rnd = new Random(1);           // seeded: a gate must not flake
        Map<Integer, Integer> buckets = new java.util.HashMap<Integer, Integer>();
        for (int i = 0; i < clients; i++) {
            RetryPolicy.Plan p = RetryPolicy.plan("HTTP 503", Context.of(What.LICENCE, 1));
            double wait = p.delayMs + (useJitter ? rnd.nextDouble() * p.jitterMs : 0);
            int b = (int) (wait / 25);
            Integer have = buckets.get(b);
            buckets.put(b, have == null ? 1 : have + 1);
        }
        int peak = 0;
        for (int v : buckets.values()) if (v > peak) peak = v;
        return peak;
    }

    private static TreeSet<String> actions() {
        TreeSet<String> out = new TreeSet<String>();
        for (Kind kind : Kind.values()) {
            for (Track track : Track.values()) {
                for (int lower = 0; lower < 2; lower++) {
                    for (int init = 0; init < 2; init++) {
                        Context c = new Context();
                        c.kind = kind;
                        c.track = track;
                        c.hasLowerRendition = lower == 1;
                        c.isInitSegment = init == 1;
                        out.add(RetryPolicy.nextStep(c).action.wire);
                    }
                }
            }
        }
        return out;
    }

    // ---- fixture to port ---------------------------------------------------

    private static Context context(Map<String, Object> d) {
        Context c = new Context();
        if (d == null) return c;
        if (d.get("what") != null) c.what = What.of(JsonFixture.str(d.get("what"), ""));
        if (d.get("track") != null) c.track = Track.of(JsonFixture.str(d.get("track"), ""));
        if (d.get("kind") != null) c.kind = Kind.of(JsonFixture.str(d.get("kind"), ""));
        c.attempt = (int) JsonFixture.num(d.get("attempt"));
        c.live = JsonFixture.bool(d.get("live"));
        c.atLiveEdge = JsonFixture.bool(d.get("atLiveEdge"));
        c.segmentSeconds = JsonFixture.num(d.get("segmentSeconds"));
        c.deadlineMs = JsonFixture.num(d.get("deadlineMs"));
        c.hasLowerRendition = JsonFixture.bool(d.get("hasLowerRendition"));
        c.isInitSegment = JsonFixture.bool(d.get("isInitSegment"));
        return c;
    }
}
