import com.kissplayer.player.DeviceProfile;
import com.kissplayer.player.DeviceProfile.Observation;
import com.kissplayer.player.DeviceProfile.Platform;

import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * cases.json against the Java port, so the exoplayer stack is held to the
 * same definition of correct as the JavaScript reference and the Swift port.
 *
 * WHY THIS ONE PARSES JSON PROPERLY AND TimeBaseCases.java DOES NOT. That
 * fixture is a flat list of two-number records and a regex reads it safely.
 * This one is nested - a profile object, a list of observation objects and a
 * map of expected facts with mixed types - and a regex over that shape is a
 * gate that passes for the wrong reason the first time somebody reorders a
 * field. Java has no JSON reader in its standard library and this repo has no
 * dependencies, so there is a small recursive-descent one at the bottom:
 * eighty lines that exist only in the gate, which is a better trade than a
 * brittle gate or a first dependency.
 *
 * Run by `./build.sh profile`.
 */
public final class DeviceProfileCases {

    private static final String G = "[0;32m", R = "[0;31m",
                                D = "[2m", N = "[0m";

    public static void main(String[] args) throws Exception {
        String text = new String(Files.readAllBytes(Paths.get(args[0])), "UTF-8");
        Map<String, Object> doc = asMap(new Json(text).value());

        Platform plat = platform(asMap(doc.get("platform")));
        int failed = 0;
        List<Object> cases = asList(doc.get("cases"));

        for (Object co : cases) {
            Map<String, Object> c = asMap(co);
            String name = str(c.get("name"), "(unnamed)");

            DeviceProfile p = profile(asMap(c.get("profile")));
            for (Object oo : asList(c.get("observations"))) {
                p = DeviceProfile.learn(p, observation(asMap(oo)), plat);
            }
            Map<String, Object> ctx = asMap(c.get("context"));
            double bitrate = ctx == null ? 0 : num(ctx.get("bitrateBps"));
            DeviceProfile.Facts got = DeviceProfile.facts(p, plat, bitrate);

            List<String> bad = new ArrayList<>();
            for (Map.Entry<String, Object> e : asMap(c.get("facts")).entrySet()) {
                String k = e.getKey();
                Object want = e.getValue();
                Object mine = fact(got, k);
                if (mine == null) { bad.add(k + ": the Java port has no such fact"); continue; }
                if (!same(mine, want)) {
                    bad.add(k + ": expected " + show(want) + ", got " + show(mine));
                }
            }

            if (bad.isEmpty()) {
                System.out.println("  " + G + "ok" + N + "   " + name + " " + D + "-> cap "
                        + show(got.deviceAheadCap) + "s (" + got.confidence + ")" + N);
            } else {
                failed += bad.size();
                System.out.println("  " + R + "FAIL" + N + " " + name);
                for (String b : bad) System.out.println("       " + D + b + N);
                Object why = c.get("why");
                if (why != null) System.out.println("       " + D + why + N);
            }
        }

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
        System.out.println(G + "The Java port holds: " + cases.size()
                + " case(s) and 8 invariants." + N);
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
        return new Platform(str(d.get("name"), null), str(d.get("version"), null),
                            str(d.get("model"), null));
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
        p.schema = str(d.get("schema"), "");
        p.key = str(d.get("key"), "");
        p.quotaBytes = num(d.get("quotaBytes"));
        p.quotaSeconds = num(d.get("quotaSeconds"));
        p.heldBytes = num(d.get("heldBytes"));
        p.heldSeconds = num(d.get("heldSeconds"));
        p.firstFrameMs = num(d.get("firstFrameMs"));
        p.dropBitrateBps = num(d.get("dropBitrateBps"));
        p.dropHeight = num(d.get("dropHeight"));
        p.cleanBitrateBps = num(d.get("cleanBitrateBps"));
        p.cleanHeight = num(d.get("cleanHeight"));
        p.stalls = (int) num(d.get("stalls"));
        for (Object v : asList(d.get("sustainedBps"))) p.sustainedBps.add(num(v));
        p.observations = (int) num(d.get("observations"));
        return p;
    }

    private static Observation observation(Map<String, Object> d) {
        Observation.Kind kind = Observation.kindOf(str(d.get("kind"), ""));
        if (kind == null) return null;
        Observation o = new Observation(kind);
        o.bytes = num(d.get("bytes"));
        o.seconds = num(d.get("seconds"));
        o.bitrateBps = num(d.get("bitrateBps"));
        o.droppedFrames = num(d.get("droppedFrames"));
        o.totalFrames = num(d.get("totalFrames"));
        o.height = num(d.get("height"));
        o.bps = num(d.get("bps"));
        o.ms = num(d.get("ms"));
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

    private static String show(Object v) {
        if (v instanceof Double) {
            double d = (Double) v;
            if (d == Math.rint(d) && Math.abs(d) < 1e15) return String.valueOf((long) d);
            return String.valueOf(d);
        }
        return String.valueOf(v);
    }

    private static double num(Object v) { return v instanceof Double ? (Double) v : 0; }

    private static String str(Object v, String dflt) {
        return v instanceof String ? (String) v : dflt;
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> asMap(Object v) {
        return v instanceof Map ? (Map<String, Object>) v : null;
    }

    @SuppressWarnings("unchecked")
    private static List<Object> asList(Object v) {
        return v instanceof List ? (List<Object>) v : new ArrayList<Object>();
    }

    // ---- the eighty lines -----------------------------------------------

    /**
     * A recursive-descent JSON reader. Enough of the grammar for a fixture
     * this repository owns: objects, arrays, strings with the escapes JSON
     * requires, numbers as doubles, and the three literals. Not a general
     * parser and not trying to be - it reads one file whose shape is checked
     * by every other runner that reads the same file.
     */
    private static final class Json {
        private final String s;
        private int i;

        Json(String s) { this.s = s; }

        Object value() {
            ws();
            char c = s.charAt(i);
            if (c == '{') return object();
            if (c == '[') return array();
            if (c == '"') return string();
            if (c == 't') { i += 4; return Boolean.TRUE; }
            if (c == 'f') { i += 5; return Boolean.FALSE; }
            if (c == 'n') { i += 4; return null; }
            return number();
        }

        private Map<String, Object> object() {
            Map<String, Object> m = new LinkedHashMap<String, Object>();
            i++; ws();
            if (s.charAt(i) == '}') { i++; return m; }
            while (true) {
                ws();
                String k = string();
                ws();
                i++;                        // the colon
                m.put(k, value());
                ws();
                char c = s.charAt(i++);     // a comma, or the closing brace
                if (c == '}') return m;
            }
        }

        private List<Object> array() {
            List<Object> out = new ArrayList<Object>();
            i++; ws();
            if (s.charAt(i) == ']') { i++; return out; }
            while (true) {
                out.add(value());
                ws();
                char c = s.charAt(i++);
                if (c == ']') return out;
            }
        }

        private String string() {
            StringBuilder b = new StringBuilder();
            i++;                            // the opening quote
            while (true) {
                char c = s.charAt(i++);
                if (c == '"') return b.toString();
                if (c != '\\') { b.append(c); continue; }
                char e = s.charAt(i++);
                if (e == 'n') { b.append('\n'); }
                else if (e == 't') { b.append('\t'); }
                else if (e == 'r') { b.append('\r'); }
                else if (e == 'u') {
                    b.append((char) Integer.parseInt(s.substring(i, i + 4), 16));
                    i += 4;
                } else {
                    b.append(e);            // quote, backslash, slash
                }
            }
        }

        private Double number() {
            int start = i;
            while (i < s.length() && "+-.eE0123456789".indexOf(s.charAt(i)) >= 0) i++;
            return Double.valueOf(s.substring(start, i));
        }

        private void ws() {
            while (i < s.length() && Character.isWhitespace(s.charAt(i))) i++;
        }
    }
}
