import Foundation
#if canImport(AVFoundation)
import AVFoundation
#endif

/// Turning what AVFoundation measured into what `DeviceProfile` can learn.
///
/// `AVPlayerItemAccessLog` already carries every number the profile wants, and
/// `StreamProbe.swift` has been summing three of them for the probe report and
/// then throwing them away — *"printed for a human to read and thrown away
/// every time"*, which is the exact loop `contracts/device-profile` closed for
/// the memory cliff, one stack over. This is where they go instead.
///
/// ## The summing was the bug
///
/// > **One observation per access-log EVENT, never a sum across them.**
///
/// The probe reports `events.reduce(0) { $0 + $1.numberOfDroppedVideoFrames }`,
/// which is the right number for *"did this device drop frames"* and destroys
/// the only thing that makes a decode ceiling possible: **each event is a
/// different rendition**, named by its own `indicatedBitrate`. Summing turns
/// "1080p dropped 400 frames and 720p dropped none" into "400 frames dropped",
/// which cannot be acted on and would, if it were acted on, retire whichever
/// rendition happened to be playing last.
///
/// ## The denominator is derived, and says so
///
/// The access log has no decoded-frame count — `numberOfDroppedVideoFrames`
/// arrives without a total. So the denominator is
/// `durationWatched × nominalFrameRate`: a measured duration and the asset's
/// declared frame rate.
///
/// **If the frame rate is unknown, no decode observation is produced at all.**
/// Guessing 30fps would manufacture a ratio, and `contracts/device-profile`
/// turns a decode ratio into a ceiling that nothing can ever raise again. The
/// rule is the same one that forbids deriving bytes from a default bitrate:
/// *never guessed, because a wrong number here looks measured.*
///
/// PURE, over plain values. The AVFoundation types are mapped into `Event` at
/// the boundary so the translation itself can be held to
/// `contracts/device-profile/cases.json` like everything else here.
public enum DeviceProfileObserver {

    /// One access-log event, reduced to the fields that teach us something.
    /// Named for the AVFoundation properties they come from, so the mapping
    /// below is checkable against the SDK header rather than against memory.
    public struct Event {
        public var durationWatched: Double = 0
        public var numberOfStalls: Int = 0
        public var numberOfDroppedVideoFrames: Int = 0
        /// The rendition this event played, as the playlist declared it. This
        /// is the field that makes a decode ceiling attributable.
        public var indicatedBitrate: Double = 0
        /// What the line actually delivered during the event.
        public var observedBitrate: Double = 0

        /// PER-EVENT OVERRIDES, zero meaning "use the session-level argument".
        ///
        /// AVFoundation never fills these in: an access-log event carries no
        /// frame rate and no resolution, so on this stack they stay zero and
        /// the session-level values apply. Media3 DOES — every
        /// `onVideoInputFormatChanged` hands over a `Format` with its own
        /// `frameRate`, `height` and `bitrate` — so the field exists here to
        /// keep ONE shape, and therefore one set of fixtures, across two
        /// frameworks that know different amounts about the same thing.
        public var frameRate: Double = 0
        public var height: Double = 0

        public init(durationWatched: Double = 0, numberOfStalls: Int = 0,
                    numberOfDroppedVideoFrames: Int = 0,
                    indicatedBitrate: Double = 0, observedBitrate: Double = 0,
                    frameRate: Double = 0, height: Double = 0) {
            self.durationWatched = durationWatched
            self.numberOfStalls = numberOfStalls
            self.numberOfDroppedVideoFrames = numberOfDroppedVideoFrames
            self.indicatedBitrate = indicatedBitrate
            self.observedBitrate = observedBitrate
            self.frameRate = frameRate
            self.height = height
        }
    }

    /// Everything one session taught, in the order it should be folded.
    ///
    /// `nominalFrameRate` is the asset's declared rate; pass 0 when it is not
    /// known and the decode observations are omitted rather than invented.
    /// `height` is the rendition's pixel height where the client knows it, and
    /// 0 otherwise — a height of 0 simply means the ceiling is learned in
    /// bitrate alone, which `contracts/abr` handles.
    public static func observations(from events: [Event],
                                    nominalFrameRate: Double,
                                    height: Double = 0) -> [DeviceProfile.Observation] {
        var out: [DeviceProfile.Observation] = []

        for e in events {
            /// A DECODE OBSERVATION PER EVENT, attributed to that event's own
            /// rendition. The profile applies the 120-frame floor and discards
            /// anything built from too few; nothing is filtered here, so the
            /// two rules live in one place.
            ///
            /// The event's own frame rate and height win where it has them,
            /// and the session-level ones apply where it does not. A client
            /// that knows per rendition is more precise than one that knows
            /// per session, and neither is allowed to guess.
            let fps = e.frameRate > 0 ? e.frameRate : nominalFrameRate
            let h = e.height > 0 ? e.height : height
            if fps > 0 && e.durationWatched > 0 && e.indicatedBitrate > 0 {
                out.append(DeviceProfile.Observation(
                    kind: .decode,
                    bitrateBps: e.indicatedBitrate,
                    droppedFrames: Double(max(0, e.numberOfDroppedVideoFrames)),
                    totalFrames: e.durationWatched * fps,
                    height: h))
            }

            /// ONE OBSERVATION PER STALL, because the fold counts calls rather
            /// than reading a number. An event reporting three stalls is three
            /// stalls, and handing it over as one would under-count a set that
            /// is struggling in precisely the way this is meant to notice.
            for _ in 0..<max(0, e.numberOfStalls) {
                out.append(DeviceProfile.Observation(kind: .stall))
            }
        }

        /// THE LAST EVENT'S OBSERVED BITRATE, not a mean across the ramp-up.
        /// The same choice `StreamProbe` already makes for the report, and for
        /// the same reason: the last event is where adaptation settled, and an
        /// average across the climb describes a moment nobody watched.
        if let last = events.last, last.observedBitrate > 0 {
            out.append(DeviceProfile.Observation(kind: .throughput, bps: last.observedBitrate))
        }

        return out
    }

    /// Fold a whole session into a profile. The caller supplies the profile it
    /// loaded and stores whatever comes back — the player never touches
    /// storage, which is `contracts/player-api`'s one concession.
    public static func learn(_ profile: DeviceProfile?,
                             from events: [Event],
                             nominalFrameRate: Double,
                             height: Double = 0,
                             platform: DeviceProfile.Platform?) -> DeviceProfile? {
        let obs = observations(from: events, nominalFrameRate: nominalFrameRate, height: height)
        guard !obs.isEmpty else { return profile }
        var p = profile
        for o in obs { p = DeviceProfile.learn(p, o, platform) }
        return p
    }

#if canImport(AVFoundation)
    /// The AVFoundation boundary, and the only part of this file that is not
    /// pure. Every field is read straight across; nothing is combined here,
    /// because combining is what lost the attribution in the first place.
    ///
    /// Verified against the tvOS SDK header on 2026-12-28: `indicatedBitrate`,
    /// `numberOfDroppedVideoFrames`, `numberOfStalls`, `durationWatched` and
    /// `observedBitrate` are all properties of a single
    /// `AVPlayerItemAccessLogEvent`, so a drop IS attributable to a rendition
    /// on this stack. That question gated this whole phase.
    public static func events(from log: AVPlayerItemAccessLog) -> [Event] {
        log.events.map { e in
            Event(durationWatched: e.durationWatched,
                  numberOfStalls: e.numberOfStalls,
                  numberOfDroppedVideoFrames: e.numberOfDroppedVideoFrames,
                  indicatedBitrate: e.indicatedBitrate,
                  observedBitrate: e.observedBitrate)
        }
    }
#endif
}
