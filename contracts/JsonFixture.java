import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * A recursive-descent JSON reader for the conformance fixtures, shared by
 * every Java case runner in contracts/.
 *
 * WHY THIS EXISTS AT ALL. Java has no JSON reader in its standard library and
 * this repository has no dependencies, so a Java runner either hand-writes one
 * or pattern-matches with a regex. TimeBaseCases.java takes the regex route
 * and is right to: its fixture is a flat list of two-number records. The
 * device-profile and resilience fixtures are nested - objects inside arrays
 * inside objects, with expectations of mixed types - and a regex over that
 * shape is a gate that passes for the wrong reason the first time somebody
 * reorders a field.
 *
 * WHY IT IS SHARED RATHER THAN COPIED. It was written inside
 * DeviceProfileCases.java and the second runner that needed it would have made
 * two copies of a parser - a second thing to keep honest, for no benefit. This
 * repository tolerates deliberate duplication where a verified integration
 * would be disturbed by refactoring it (see countShape in otnet.js and
 * s3bubble.js, which says so); a parser two gates read the same files with is
 * not that case.
 *
 * Enough of the grammar for fixtures this repository owns: objects, arrays,
 * strings with the escapes JSON requires, numbers as doubles, and the three
 * literals. Not a general parser and not trying to be - every file it reads is
 * also read by a JavaScript gate and a Swift one, so a misparse here shows up
 * as a disagreement rather than as a silent pass.
 */
public final class JsonFixture {

    private final String s;
    private int i;

    public JsonFixture(String s) { this.s = s; }

    public Object value() {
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

    // ---- the accessors every runner needs, so none of them casts ---------

    @SuppressWarnings("unchecked")
    public static Map<String, Object> asMap(Object v) {
        return v instanceof Map ? (Map<String, Object>) v : null;
    }

    @SuppressWarnings("unchecked")
    public static List<Object> asList(Object v) {
        return v instanceof List ? (List<Object>) v : new ArrayList<Object>();
    }

    /** A missing number is zero, exactly as the reference's `|| 0` makes it. */
    public static double num(Object v) { return v instanceof Double ? (Double) v : 0; }

    /** A missing flag is false, exactly as the reference's `!!` makes it. */
    public static boolean bool(Object v) {
        return v instanceof Boolean ? (Boolean) v : false;
    }

    public static String str(Object v, String dflt) {
        return v instanceof String ? (String) v : dflt;
    }

    /** Numbers printed the way the fixture writes them, so a diff is readable. */
    public static String show(Object v) {
        if (v instanceof Double) {
            double d = (Double) v;
            if (d == Math.rint(d) && Math.abs(d) < 1e15) return String.valueOf((long) d);
            return String.valueOf(d);
        }
        return String.valueOf(v);
    }
}
