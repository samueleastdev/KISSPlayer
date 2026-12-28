import com.kissplayer.player.DeviceProfile;
import com.kissplayer.player.DeviceProfile.Observation;
import com.kissplayer.player.DeviceProfile.Platform;
import com.kissplayer.player.DeviceProfileObserver;

import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;


/**
 * cases.json against the Java port, so the exoplayer stack is held to the
 * same definition of correct as the JavaScript reference and the Swift port.
 *
 * The fixture is read with contracts/JsonFixture.java rather than with a
 * regex, and that file says why: this fixture is nested, and a regex over a
 * nested shape is a gate that passes for the wrong reason the first time
 * somebody reorders a field.
 *
 * Run by `./build.sh profile`.
 */
public final class DeviceProfileCases {

    private static final String G = "\u001B[0;32m", R = "\u001B[0;31m",
                                D = "\u001B[2m", N = "\u001B[0m";

    /** The fixture, so the per-section runners below do not each re-read it. */
    private static Map<String, Object> doc;

    public static void main(String[] args) throws Exception {
        String text = new String(Files.readAllBytes(Paths.get(args[0])), "UTF-8");
        doc = JsonFixture.asMap(new JsonFixture(text).value());

        Platform plat = platform(JsonFixture.asMap(doc.get("platform")));
        int failed = 0;
        // The main table and the ceiling table run identically - observations
        // in, facts out - and are separate arrays in the fixture only because
        // they check different halves: what is learned, and how it is handed
        // to a framework that has no ladder to apply an exact rule to.
        List<Object> cases = new ArrayList<Object>(JsonFixture.asList(doc.get("cases")));
        cases.addAll(JsonFixture.asList(doc.get("ceilingCases")));

        for (Object co : cases) {
            Map<String, Object> c = JsonFixture.asMap(co);
            String name = JsonFixture.str(c.get("name"), "(unnamed)");

            DeviceProfile p = profile(JsonFixture.asMap(c.get("profile")));
            for (Object oo : JsonFixture.asList(c.get("observations"))) {
                p = DeviceProfile.learn(p, observation(JsonFixture.asMap(oo)), plat);
            }
            Map<String, Object> ctx = JsonFixture.asMap(c.get("context"));
            double bitrate = ctx == null ? 0 : JsonFixture.num(ctx.get("bitrateBps"));
            DeviceProfile.Facts got = DeviceProfile.facts(p, plat, bitrate);

            List<String> bad = new ArrayList<>();
            Map<String, Object> wantFacts = JsonFixture.asMap(c.get("facts"));
            for (Map.Entry<String, Object> e : wantFacts.entrySet()) {
                String k = e.getKey();
                Object want = e.getValue();
                Object mine = fact(got, k);
                if (mine == null) { bad.add(k + ": the Java port has no such fact"); continue; }
                if (!same(mine, want)) {
                    bad.add(k + ": expected " + JsonFixture.show(want)
                            + ", got " + JsonFixture.show(mine));
                }
            }

            if (bad.isEmpty()) {
                System.out.println("  " + G + "ok" + N + "   " + name + " " + D + "-> cap "
                        + JsonFixture.show(got.deviceAheadCap) + "s (" + got.confidence + ")" + N);
            } else {
                failed += bad.size();
                System.out.println("  " + R + "FAIL" + N + " " + name);
                for (String b : bad) System.out.println("       " + D + b + N);
                Object why = c.get("why");
                if (why != null) System.out.println("       " + D + why + N);
            }
        }

        failed += runObserverCases(plat);

        List<String> problems = sweep(plat);
        if (!problems.isEmpty()) {
            failed += problems.size();
            for (int i = 0; i < Math.min(6, problems.size()); i++) {
                System.out.println("  " + R + "FAIL" + N + " property: " + problems.get(i));
            }
            if (problems.size() > 6) {
                System.out.println("       " + D + "and " + (problems.size() - 6) + " more" + N);
            }
        } else {
            System.out.println("  " + G + "ok" + N
                    + "   invariants hold in Java too: purity, monotonicity both ways,");
            System.out.println("       " + D
                    + "commutativity, the cap below the cliff, bytes re-scaling while seconds" + N);
            System.out.println("       " + D
                    + "do not, a decode ceiling that only falls, and a ring that forgets" + N);
        }

        System.out.println();
        if (failed > 0) {
            System.out.println(R + failed + " Java device-profile failure(s)." + N);
            System.exit(1);
        }
        System.out.println(G + "The Java port holds: " + cases.size() + " case(s), "
                + JsonFixture.asList(doc.get("observerCases")).size()
                + " access-log case(s) and 8 invariants." + N);
    }

    // ---- the framework translation --------------------------------------
    //
    // THE SAME observerCases THE SWIFT RUNNER CHECKS. The frameworks know
    // different amounts about the same thing - Media3 names a frame rate and
    // a height per rendition where AVFoundation names neither, and
    // AVFoundation attributes a drop to a rendition where Media3 makes the
    // client do it - so the Event shape is shared deliberately, and these
    // cases are what proves the two translations agree about the rules even
    // though they cannot agree about the mechanisms.
    private static int runObserverCases(Platform plat) {
        int bad = 0;
        for (Object co : JsonFixture.asList(doc.get("observerCases"))) {
            Map<String, Object> c = JsonFixture.asMap(co);
            String name = JsonFixture.str(c.get("name"), "(unnamed)");
            double fps = JsonFixture.num(c.get("nominalFrameRate"));
            double height = JsonFixture.num(c.get("height"));

            List<DeviceProfileObserver.Event> events =
                    new ArrayList<DeviceProfileObserver.Event>();
            for (Object eo : JsonFixture.asList(c.get("events"))) {
                Map<String, Object> d = JsonFixture.asMap(eo);
                DeviceProfileObserver.Event e = new DeviceProfileObserver.Event();
                e.durationWatched = JsonFixture.num(d.get("durationWatched"));
                e.numberOfStalls = (int) JsonFixture.num(d.get("numberOfStalls"));
                e.numberOfDroppedVideoFrames =
                        (int) JsonFixture.num(d.get("numberOfDroppedVideoFrames"));
                e.indicatedBitrate = JsonFixture.num(d.get("indicatedBitrate"));
                e.observedBitrate = JsonFixture.num(d.get("observedBitrate"));
                e.frameRate = JsonFixture.num(d.get("frameRate"));
                e.height = JsonFixture.num(d.get("height"));
                events.add(e);
            }

            DeviceProfile p = DeviceProfileObserver.learn(null, events, fps, height, plat);
            DeviceProfile.Facts got = DeviceProfile.facts(p, plat, 0);

            List<String> problems = new ArrayList<String>();
            for (Map.Entry<String, Object> en
                    : JsonFixture.asMap(c.get("facts")).entrySet()) {
                Object mine = fact(got, en.getKey());
                if (mine == null) {
                    problems.add(en.getKey() + ": the Java port has no such fact");
                } else if (!same(mine, en.getValue())) {
                    problems.add(en.getKey() + ": expected "
                            + JsonFixture.show(en.getValue())
                            + ", got " + JsonFixture.show(mine));
                }
            }

            if (problems.isEmpty()) {
                int n = DeviceProfileObserver.observations(events, fps, height).size();
                System.out.println("  " + G + "ok" + N + "   " + name + " " + D
                        + "-> " + n + " observation(s)" + N);
            } else {
                bad += problems.size();
                System.out.println("  " + R + "FAIL" + N + " " + name);
                for (String pr : problems) System.out.println("       " + D + pr + N);
                Object why = c.get("why");
                if (why != null) System.out.println("       " + D + why + N);
            }
        }
        return bad;
    }

    // ---- the invariants a table can only sample ------------------------

    private static List<String> sweep(Platform plat) {
        List<String> bad = new ArrayList<>();
        double[] depths = { 1, 5, 12, 20, 35, 60, 120 };

        for (double a : depths) {
            for (double b : depths) {
                // 1. PURITY. learn() must not mutate what it is given - a
                //    caller holding a stored profile must be able to hand the
                //    same object twice. THE ONE INVARIANT JAVA CAN FAIL THAT
                //    SWIFT CANNOT, because a profile here is a reference and
                //    the throughput ring is a shared list unless copied.
                DeviceProfile before = DeviceProfile.learn(null, Observation.quota(a, 0), plat);
                String snapshot = dump(before);
                DeviceProfile.learn(before, Observation.quota(b, 0), plat);
                if (!snapshot.equals(dump(before))) {
                    bad.add("learn mutated its input (" + a + ", " + b + ")");
                }

                // 2. A FAILURE NEVER RAISES THE CAP.
                DeviceProfile p1 = DeviceProfile.learn(null, Observation.quota(a, 0), plat);
                DeviceProfile p2 = DeviceProfile.learn(p1, Observation.quota(b, 0), plat);
                if (DeviceProfile.facts(p2, plat, 0).deviceAheadCap
                        > DeviceProfile.facts(p1, plat, 0).deviceAheadCap + 1e-9) {
                    bad.add("quota " + b + " raised the cap above quota " + a);
                }

                // 3. A SUCCESS NEVER MOVES A MEASURED ONE.
                DeviceProfile p3 = DeviceProfile.learn(p1, Observation.held(b, 0), plat);
                if (Math.abs(DeviceProfile.facts(p3, plat, 0).deviceAheadCap
                        - DeviceProfile.facts(p1, plat, 0).deviceAheadCap) > 1e-9) {
                    bad.add("held " + b + " moved a measured cap");
                }

                // 4. COMMUTATIVE over failures: two sets with the same history
                //    must agree whichever run happened first.
                double ab = DeviceProfile.facts(p2, plat, 0).deviceAheadCap;
                double ba = DeviceProfile.facts(DeviceProfile.learn(
                        DeviceProfile.learn(null, Observation.quota(b, 0), plat),
                        Observation.quota(a, 0), plat), plat, 0).deviceAheadCap;
                if (ab != ba) {
                    bad.add("order changed the cap: " + a + " then " + b + " = " + ab
                            + ", reversed = " + ba);
                }

                // 5. The cap must sit BELOW the depth that actually failed.
                //    Sitting at the cliff is the same as falling off it.
                if (ab >= Math.min(a, b)) {
                    bad.add("cap " + ab + " is not below the observed failure at "
                            + Math.min(a, b) + "s");
                }

                // 6. BYTES RE-SCALE AND SECONDS DO NOT. The same failure read
                //    against twice the bitrate must yield half the seconds.
                DeviceProfile byteProfile =
                        DeviceProfile.learn(null, Observation.quota(a, 200000), plat);
                double lo = DeviceProfile.facts(byteProfile, plat, 1000000).deviceAheadCap;
                double hi = DeviceProfile.facts(byteProfile, plat, 2000000).deviceAheadCap;
                if (Math.abs(lo / 2 - hi) > 1e-6) {
                    bad.add("doubling the bitrate did not halve the cap");
                }
                DeviceProfile secProfile =
                        DeviceProfile.learn(null, Observation.quota(a, 0), plat);
                if (DeviceProfile.facts(secProfile, plat, 1000000).deviceAheadCap
                        != DeviceProfile.facts(secProfile, plat, 8000000).deviceAheadCap) {
                    bad.add("a seconds-only cap changed with bitrate");
                }
            }
        }

        // 7. A DECODE CEILING ONLY EVER FALLS, agrees whichever session ran
        //    first, and clean playback never raises it.
        double[] rates = { 400000, 1000000, 3000000, 6000000 };
        for (double a : rates) {
            for (double b : rates) {
                DeviceProfile p1 = DeviceProfile.learn(null,
                        Observation.decode(300, 1000, a, 0), plat);
                DeviceProfile p2 = DeviceProfile.learn(p1,
                        Observation.decode(300, 1000, b, 0), plat);
                double f1 = DeviceProfile.facts(p1, plat, 0).decodeDropBitrateBps;
                double f2 = DeviceProfile.facts(p2, plat, 0).decodeDropBitrateBps;
                if (f2 > f1) {
                    bad.add("a drop at " + b + " raised the decode ceiling above a drop at " + a);
                }
                double ba = DeviceProfile.facts(DeviceProfile.learn(
                        DeviceProfile.learn(null, Observation.decode(300, 1000, b, 0), plat),
                        Observation.decode(300, 1000, a, 0), plat), plat, 0).decodeDropBitrateBps;
                if (f2 != ba) bad.add("order changed the decode ceiling: " + f2 + " vs " + ba);

                DeviceProfile p4 = p2;
                for (int i = 0; i < 5; i++) {
                    p4 = DeviceProfile.learn(p4, Observation.decode(0, 5000, 6000000, 0), plat);
                }
                if (DeviceProfile.facts(p4, plat, 0).decodeDropBitrateBps != f2) {
                    bad.add("clean playback moved a measured decode ceiling");
                }
            }
        }

        // 8. PURITY ACROSS EVERY KIND, including the one that holds a list.
        //    An array shared with the result would make the second call see
        //    the first one's work - the one mutation the quota fields above
        //    would never catch.
        Observation[] kinds = {
            Observation.quota(20, 0),
            Observation.held(30, 0),
            Observation.decode(300, 1000, 3000000, 1080),
            Observation.stall(),
            Observation.throughput(5000000),
            Observation.firstFrame(800)
        };
        for (Observation o : kinds) {
            DeviceProfile base = DeviceProfile.learn(null, Observation.throughput(1000000), plat);
            String snapshot = dump(base);
            String once = dump(DeviceProfile.learn(base, o, plat));
            String twice = dump(DeviceProfile.learn(base, o, plat));
            if (!snapshot.equals(dump(base))) bad.add("learn('" + o.kind + "') mutated its input");
            if (!once.equals(twice)) {
                bad.add("learn('" + o.kind + "') gave two different answers for the same input");
            }
        }

        // 9. THE RING FORGETS. A mean cannot forget a network the viewer has
        //    moved off, so the oldest session is dropped rather than averaged.
        DeviceProfile ring = DeviceProfile.learn(null, Observation.throughput(500000), plat);
        for (int i = 0; i < DeviceProfile.THROUGHPUT_HISTORY; i++) {
            ring = DeviceProfile.learn(ring, Observation.throughput(8000000), plat);
        }
        if (DeviceProfile.facts(ring, plat, 0).startupBps != 8000000) {
            bad.add("the throughput ring did not forget the oldest session");
        }

        return bad;
    }

    /** Everything that must not change when a fold is handed the same input twice. */
    private static String dump(DeviceProfile p) {
        return p.schema + "|" + p.key + "|" + p.quotaBytes + "|" + p.quotaSeconds + "|"
                + p.heldBytes + "|" + p.heldSeconds + "|" + p.firstFrameMs + "|"
                + p.dropBitrateBps + "|" + p.dropHeight + "|" + p.cleanBitrateBps + "|"
                + p.cleanHeight + "|" + p.stalls + "|" + p.sustainedBps + "|" + p.observations;
    }

    // ---- fixture to port ------------------------------------------------

    private static Platform platform(Map<String, Object> d) {
        if (d == null) return new Platform(null, null, null);
        return new Platform(JsonFixture.str(d.get("name"), null),
                            JsonFixture.str(d.get("version"), null),
                            JsonFixture.str(d.get("model"), null));
    }

    /**
     * A fixture profile is DELIBERATELY PARTIAL and sometimes deliberately
     * wrong - one case carries kiss-profile/1 and expects to be discarded. So
     * this is lenient about what is present and faithful about what is not: a
     * missing number is zero, exactly as the reference's `|| 0` makes it.
     */
    private static DeviceProfile profile(Map<String, Object> d) {
        if (d == null) return null;
        DeviceProfile p = new DeviceProfile();
        p.schema = JsonFixture.str(d.get("schema"), "");
        p.key = JsonFixture.str(d.get("key"), "");
        p.quotaBytes = JsonFixture.num(d.get("quotaBytes"));
        p.quotaSeconds = JsonFixture.num(d.get("quotaSeconds"));
        p.heldBytes = JsonFixture.num(d.get("heldBytes"));
        p.heldSeconds = JsonFixture.num(d.get("heldSeconds"));
        p.firstFrameMs = JsonFixture.num(d.get("firstFrameMs"));
        p.dropBitrateBps = JsonFixture.num(d.get("dropBitrateBps"));
        p.dropHeight = JsonFixture.num(d.get("dropHeight"));
        p.cleanBitrateBps = JsonFixture.num(d.get("cleanBitrateBps"));
        p.cleanHeight = JsonFixture.num(d.get("cleanHeight"));
        p.stalls = (int) JsonFixture.num(d.get("stalls"));
        for (Object v : JsonFixture.asList(d.get("sustainedBps"))) {
            p.sustainedBps.add(JsonFixture.num(v));
        }
        p.observations = (int) JsonFixture.num(d.get("observations"));
        return p;
    }

    private static Observation observation(Map<String, Object> d) {
        Observation.Kind kind = Observation.kindOf(JsonFixture.str(d.get("kind"), ""));
        if (kind == null) return null;
        Observation o = new Observation(kind);
        o.bytes = JsonFixture.num(d.get("bytes"));
        o.seconds = JsonFixture.num(d.get("seconds"));
        o.bitrateBps = JsonFixture.num(d.get("bitrateBps"));
        o.droppedFrames = JsonFixture.num(d.get("droppedFrames"));
        o.totalFrames = JsonFixture.num(d.get("totalFrames"));
        o.height = JsonFixture.num(d.get("height"));
        o.bps = JsonFixture.num(d.get("bps"));
        o.ms = JsonFixture.num(d.get("ms"));
        return o;
    }

    private static Object fact(DeviceProfile.Facts f, String key) {
        if ("deviceAheadCap".equals(key)) return f.deviceAheadCap;
        if ("confidence".equals(key)) return f.confidence;
        if ("firstFrameMs".equals(key)) return f.firstFrameMs;
        if ("decodeDropBitrateBps".equals(key)) return f.decodeDropBitrateBps;
        if ("decodeDropHeight".equals(key)) return f.decodeDropHeight;
        if ("decodeCleanBitrateBps".equals(key)) return f.decodeCleanBitrateBps;
        if ("decodeConfidence".equals(key)) return f.decodeConfidence;
        if ("decodePeakBitRate".equals(key)) return f.decodePeakBitRate;
        if ("decodeMaxHeight".equals(key)) return f.decodeMaxHeight;
        if ("stalls".equals(key)) return (double) f.stalls;
        if ("startupBps".equals(key)) return f.startupBps;
        if ("sessions".equals(key)) return (double) f.sessions;
        return null;
    }

    /** Numbers compared numerically, words compared as words. */
    private static boolean same(Object mine, Object want) {
        if (mine instanceof Double && want instanceof Double) {
            return Math.abs((Double) mine - (Double) want) < 1e-9;
        }
        return String.valueOf(mine).equals(String.valueOf(want));
    }

}
