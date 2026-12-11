// The badge wording cases, run against the Java port.
//
// Same role as TimeBaseCases: ./build.sh conformance compiles this with
// src/exoplayer/com/kissplayer/player/AdBadge.java and runs it, so the port
// is checked rather than trusted. A port nobody checks is how the badge
// drifted in the first place.
//
// No JSON library: the cases file is read with a small scanner, because
// adding a dependency in order to run a contract check is worse than the
// twenty lines below.

import com.kissplayer.player.AdBadge;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;

public final class AdBadgeCases {

    private static final String RED = "[0;31m";
    private static final String GREEN = "[0;32m";
    private static final String OFF = "[0m";

    public static void main(String[] args) throws Exception {
        String raw = new String(Files.readAllBytes(Paths.get(args[0])), StandardCharsets.UTF_8);
        int failed = 0, ran = 0;

        int at = 0;
        while (true) {
            int nameAt = raw.indexOf("\"name\"", at);
            if (nameAt < 0) break;
            String name = str(raw, nameAt);
            int stateAt = raw.indexOf("\"state\"", nameAt);
            int expectAt = raw.indexOf("\"expect\"", stateAt);
            if (stateAt < 0 || expectAt < 0) break;
            String want = str(raw, expectAt);
            String block = raw.substring(stateAt, expectAt);

            AdBadge.State s = new AdBadge.State(
                    text(block, "kind"),
                    num(block, "remaining"),
                    (int) num(block, "podIndex"),
                    (int) num(block, "podCount"),
                    (int) num(block, "breakIndex"),
                    (int) num(block, "breakCount"),
                    block.contains("\"skippable\": true"));

            ran++;
            String got = AdBadge.label(s);
            if (!got.equals(want)) {
                failed++;
                System.out.println("  " + RED + "FAIL" + OFF + " " + name);
                System.out.println("       got  " + got);
                System.out.println("       want " + want);
            }
            at = expectAt + 1;
        }

        if (failed > 0) {
            System.out.println(RED + failed + " of " + ran + " case(s) failed." + OFF);
            System.exit(1);
        }
        System.out.println("  " + GREEN + "ok  " + OFF + "the Java port, " + ran + " case(s)");
    }

    /** The string value of the key whose quoted name starts at `from`. */
    private static String str(String raw, int from) {
        int colon = raw.indexOf(':', from);
        int open = raw.indexOf('"', colon);
        int close = raw.indexOf('"', open + 1);
        return raw.substring(open + 1, close);
    }

    private static String text(String block, String key) {
        int k = block.indexOf("\"" + key + "\"");
        if (k < 0) return null;
        int colon = block.indexOf(':', k);
        int comma = block.indexOf(',', colon);
        String v = block.substring(colon + 1, comma < 0 ? block.length() : comma).trim();
        if (v.startsWith("null")) return null;
        return v.replace("\"", "").trim();
    }

    private static double num(String block, String key) {
        int k = block.indexOf("\"" + key + "\"");
        if (k < 0) return 0;
        int colon = block.indexOf(':', k);
        int end = colon + 1;
        while (end < block.length() && "-0123456789. ".indexOf(block.charAt(end)) >= 0) end++;
        String v = block.substring(colon + 1, end).trim();
        return v.isEmpty() ? 0 : Double.parseDouble(v);
    }

    private AdBadgeCases() {}
}
