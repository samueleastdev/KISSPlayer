package com.kissplayer.player;

/**
 * The ad badge's wording. A port of src/web/adbadge.js, and it must stay one.
 *
 * One line of text with a file of its own because FOUR clients draw it and
 * the words have to match. contracts/demo-layout holds the definition and
 * contracts/demo-layout/badge-cases.json pins it; ./build.sh conformance
 * runs those cases against this class as well as the JavaScript.
 *
 * It knows nothing about WHERE the state came from, which is the point: a
 * server-stitched title derives it from the break list on the content
 * timeline, and a client-side one gets it from the ad SDK because its
 * content timeline has no breaks at all. Same words either way.
 */
public final class AdBadge {

    /** What a client knows at the moment it draws. Indexes are 1-based for
     *  display; 0 means "not known", and what is not known is left out
     *  rather than guessed at. */
    public static final class State {
        public final String kind;        // preroll / midroll / postroll, or null
        public final double remaining;   // seconds left in THIS AD
        public final int podIndex;       // the ad's position within its pod
        public final int podCount;
        public final int breakIndex;     // which break of the programme
        public final int breakCount;
        public final boolean skippable;

        public State(String kind, double remaining, int podIndex, int podCount,
                     int breakIndex, int breakCount, boolean skippable) {
            this.kind = kind;
            this.remaining = remaining;
            this.podIndex = podIndex;
            this.podCount = podCount;
            this.breakIndex = breakIndex;
            this.breakCount = breakCount;
            this.skippable = skippable;
        }
    }

    /** m:ss, or h:mm:ss past an hour. Rounded UP, so the badge never reads
     *  0:00 over an ad that is still playing. */
    public static String clock(double secs) {
        long t = (long) Math.ceil(secs);
        if (t < 0) t = 0;
        long hrs = t / 3600;
        long mins = (t - hrs * 3600) / 60;
        long rest = t - hrs * 3600 - mins * 60;
        if (hrs > 0) {
            return String.format(java.util.Locale.UK, "%d:%02d:%02d", hrs, mins, rest);
        }
        return String.format(java.util.Locale.UK, "%d:%02d", mins, rest);
    }

    public static String label(State s) {
        if (s == null) return "";
        StringBuilder out = new StringBuilder("Ad ").append(clock(s.remaining));

        if ("preroll".equals(s.kind)) out.append(" · before");
        if ("postroll".equals(s.kind)) out.append(" · after");

        if (s.breakIndex > 0) {
            StringBuilder where = new StringBuilder("break ").append(s.breakIndex);
            if (s.breakCount > 0) where.append(" of ").append(s.breakCount);
            // The pod counter and the break counter are DIFFERENT NUMBERS,
            // and contracts/client-side-ads is explicit that conflating them
            // is the expensive mistake. The preposition is what stops them
            // reading as one. Only shown for a real pod: "1 of 1 in" is
            // noise on a stitched stream.
            if (s.podCount > 1 && s.podIndex > 0) {
                where.insert(0, s.podIndex + " of " + s.podCount + " in ");
            }
            out.append(" · ").append(where);
        }

        if (s.skippable) out.append(" · skippable");
        return out.toString();
    }

    private AdBadge() {}
}
