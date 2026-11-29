import com.kissplayer.player.TimeBase;

import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * cases.json against the Java port, so the exoplayer stack is held to the
 * same definition of correct as the JavaScript reference.
 *
 * Deliberately parses the fixture with a regex rather than a JSON library:
 * this repo has no dependencies and a conformance gate is a poor place to
 * introduce the first one. The fixture is a fixed shape that it owns.
 */
public final class TimeBaseCases {

    private static final Pattern BREAK = Pattern.compile(
            "\"at\"\\s*:\\s*(-?[0-9.]+)\\s*,\\s*\"dur\"\\s*:\\s*(-?[0-9.]+)");
    private static final Pattern PROBE = Pattern.compile(
            "\"stitched\"\\s*:\\s*(-?[0-9.]+)\\s*,\\s*\"expect\"\\s*:\\s*(null|-?[0-9.]+)");

    public static void main(String[] args) throws Exception {
        String json = new String(Files.readAllBytes(Paths.get(args[0])), "UTF-8");
        int failed = 0, ran = 0;

        for (String group : json.split("\"name\"")) {
            if (!group.contains("\"breaks\"") || !group.contains("\"probes\"")) continue;

            List<TimeBase.Break> breaks = new ArrayList<>();
            Matcher bm = BREAK.matcher(
                    group.substring(group.indexOf("\"breaks\""), group.indexOf("\"probes\"")));
            while (bm.find()) {
                breaks.add(new TimeBase.Break(Double.parseDouble(bm.group(1)),
                                              Double.parseDouble(bm.group(2))));
            }

            Matcher pm = PROBE.matcher(group);
            while (pm.find()) {
                ran++;
                double stitched = Double.parseDouble(pm.group(1));
                String want = pm.group(2);
                Double got = TimeBase.stitchedToSource(stitched, breaks);

                boolean ok = want.equals("null")
                        ? got == null
                        : got != null && Math.abs(got - Double.parseDouble(want)) < 1e-6;
                if (!ok) {
                    failed++;
                    System.out.println("       stitched " + stitched + " -> " + got
                                       + ", want " + want);
                    continue;
                }
                // Round trip, which is what gates the other direction.
                if (!want.equals("null")) {
                    Double back = TimeBase.sourceToStitched(Double.parseDouble(want), breaks);
                    if (back == null || Math.abs(back - stitched) > 1e-6) {
                        failed++;
                        System.out.println("       round trip: source " + want + " -> " + back
                                           + ", expected " + stitched);
                    }
                }
            }
        }

        if (failed == 0) {
            System.out.println("  All " + ran + " probe(s) reproduced by the Java port.");
        } else {
            System.out.println("  " + failed + " of " + ran + " failed in the Java port.");
            System.exit(1);
        }
    }

    private TimeBaseCases() {}
}
