package com.kissplayer.player;

import java.util.ArrayList;
import java.util.List;

/**
 * Turning what Media3 measured into what DeviceProfile can learn.
 *
 * A port of DeviceProfileObserver.swift, held to THE SAME cases.json section
 * the Swift one is - contracts/device-profile's observerCases. The frameworks
 * know different amounts about the same thing and the Event shape is shared
 * anyway, which is the only reason one set of fixtures can hold both.
 *
 * ## What Media3 knows that AVFoundation does not, and the reverse
 *
 * MEDIA3 KNOWS THE RENDITION BETTER. Every onVideoInputFormatChanged hands
 * over a Format carrying bitrate, width, height AND frameRate, so an
 * observation can name its own frame rate and its own resolution rather than
 * borrowing the session's. Apple's access-log event carries neither - which is
 * why the Event below has per-event overrides that default to the
 * session-level arguments.
 *
 * MEDIA3 DOES NOT ATTRIBUTE THE DROP. onDroppedVideoFrames(EventTime, count,
 * elapsedMs) says how many frames were lost and over how long, and NOT which
 * rendition lost them. Verified against media3-exoplayer 1.11.0 on
 * 2026-12-28, and it is the question that gated this phase. So the caller has
 * to do the attributing: hold the Format that onVideoInputFormatChanged last
 * reported, accumulate drops against it, and close the window when the format
 * changes. That is the same thing the web client does by resetting its
 * baseline at every rendition change, in a different idiom.
 *
 * The consequence worth stating: ON THIS STACK THE ATTRIBUTION IS THE
 * CLIENT'S, NOT THE FRAMEWORK'S, so it is only as good as the listener. A
 * client that forgets to close a window attributes one rendition's drops to
 * another - which is precisely the mistake a sum makes, arrived at by a
 * different route.
 *
 * PURE, over plain values, so contracts/device-profile can check it. The
 * Media3 types are mapped into Event at the boundary by whoever owns the
 * listener.
 */
public final class DeviceProfileObserver {

    private DeviceProfileObserver() { }

    /**
     * One rendition's span. Named for the AVFoundation access-log properties
     * because that is where the shape came from, and a Media3 caller fills the
     * same fields from a Format plus an accumulated drop count - so the
     * fixtures do not have to know which framework produced them.
     */
    public static final class Event {
        public double durationWatched;
        public int numberOfStalls;
        public int numberOfDroppedVideoFrames;
        /** The rendition this span played, as the manifest declared it. */
        public double indicatedBitrate;
        /** What the line actually delivered during the span. */
        public double observedBitrate;

        /**
         * PER-EVENT OVERRIDES, zero meaning "use the session-level argument".
         * Media3 fills these in from Format; AVFoundation leaves them zero.
         */
        public double frameRate;
        public double height;

        public Event() { }

        public static Event span(double durationWatched, int droppedFrames,
                                 double indicatedBitrate, double frameRate, double height) {
            Event e = new Event();
            e.durationWatched = durationWatched;
            e.numberOfDroppedVideoFrames = droppedFrames;
            e.indicatedBitrate = indicatedBitrate;
            e.frameRate = frameRate;
            e.height = height;
            return e;
        }
    }

    /**
     * Everything one session taught, in the order it should be folded.
     *
     * `nominalFrameRate` and `height` are the session-level fallbacks, used
     * only where an event does not carry its own. Pass 0 for either when it is
     * not known: the decode observations are then omitted rather than invented,
     * because a guessed denominator becomes a ceiling nothing can ever raise
     * again - the same rule that forbids deriving bytes from a default
     * bitrate.
     */
    public static List<DeviceProfile.Observation> observations(List<Event> events,
                                                               double nominalFrameRate,
                                                               double height) {
        List<DeviceProfile.Observation> out = new ArrayList<DeviceProfile.Observation>();
        if (events == null || events.isEmpty()) return out;

        for (Event e : events) {
            /* A DECODE OBSERVATION PER EVENT, attributed to that event's own
               rendition. The profile applies the 120-frame floor and discards
               anything built from too few; nothing is filtered here, so the
               two rules live in one place.

               The event's own frame rate and height win where it has them, and
               the session-level ones apply where it does not. A client that
               knows per rendition is more precise than one that knows per
               session, and neither is allowed to guess. */
            double fps = e.frameRate > 0 ? e.frameRate : nominalFrameRate;
            double h = e.height > 0 ? e.height : height;
            if (fps > 0 && e.durationWatched > 0 && e.indicatedBitrate > 0) {
                out.add(DeviceProfile.Observation.decode(
                        Math.max(0, e.numberOfDroppedVideoFrames),
                        e.durationWatched * fps,
                        e.indicatedBitrate,
                        h));
            }

            /* ONE OBSERVATION PER STALL, because the fold counts calls rather
               than reading a number. An event reporting three stalls is three
               stalls, and handing it over as one would under-count a set that
               is struggling in precisely the way this is meant to notice. */
            for (int i = 0; i < Math.max(0, e.numberOfStalls); i++) {
                out.add(DeviceProfile.Observation.stall());
            }
        }

        /* THE LAST EVENT'S OBSERVED BITRATE, not a mean across the ramp-up.
           The last span is where adaptation settled, and an average across the
           climb describes a moment nobody watched. */
        Event last = events.get(events.size() - 1);
        if (last.observedBitrate > 0) {
            out.add(DeviceProfile.Observation.throughput(last.observedBitrate));
        }

        return out;
    }

    /**
     * Fold a whole session into a profile. The caller supplies the profile it
     * loaded and stores whatever comes back - the player never touches
     * storage, which is contracts/player-api's one concession.
     */
    public static DeviceProfile learn(DeviceProfile profile, List<Event> events,
                                      double nominalFrameRate, double height,
                                      DeviceProfile.Platform platform) {
        List<DeviceProfile.Observation> obs = observations(events, nominalFrameRate, height);
        if (obs.isEmpty()) return profile;
        DeviceProfile p = profile;
        for (DeviceProfile.Observation o : obs) {
            p = DeviceProfile.learn(p, o, platform);
        }
        return p;
    }
}
