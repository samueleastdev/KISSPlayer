import Foundation

/// The ad badge's wording. A port of `src/web/adbadge.js`, and it must stay
/// one.
///
/// One line of text with a file of its own because FOUR clients draw it and
/// the words have to match. `contracts/demo-layout` holds the definition and
/// that folder's `badge-cases.json` pins it: `./build.sh conformance` runs
/// those cases against the JavaScript and the Java port, and this file is
/// held to them by reading, the same way `TimeBase.swift` is. Change one and
/// change all four.
///
/// It knows nothing about WHERE the state came from, which is the point: a
/// server-stitched title derives it from the break list on the content
/// timeline, and a client-side one gets it from the ad SDK because its
/// content timeline has no breaks at all. Same words either way.
public enum AdBadge {

    /// What a client knows at the moment it draws. Indexes are 1-based for
    /// display; 0 means "not known", and what is not known is left out
    /// rather than guessed at.
    public struct State: Equatable {
        public let kind: String?        // preroll / midroll / postroll
        public let remaining: Double    // seconds left in THIS AD
        public let podIndex: Int        // the ad's position within its pod
        public let podCount: Int
        public let breakIndex: Int      // which break of the programme
        public let breakCount: Int
        public let skippable: Bool

        public init(kind: String?, remaining: Double,
                    podIndex: Int = 0, podCount: Int = 0,
                    breakIndex: Int = 0, breakCount: Int = 0,
                    skippable: Bool = false) {
            self.kind = kind
            self.remaining = remaining
            self.podIndex = podIndex
            self.podCount = podCount
            self.breakIndex = breakIndex
            self.breakCount = breakCount
            self.skippable = skippable
        }
    }

    /// m:ss, or h:mm:ss past an hour. Rounded UP, so the badge never reads
    /// 0:00 over an ad that is still playing.
    public static func clock(_ secs: Double) -> String {
        guard secs.isFinite else { return "0:00" }
        var t = Int(secs.rounded(.up))
        if t < 0 { t = 0 }
        let hrs = t / 3600
        let mins = (t - hrs * 3600) / 60
        let rest = t - hrs * 3600 - mins * 60
        if hrs > 0 {
            return String(format: "%d:%02d:%02d", hrs, mins, rest)
        }
        return String(format: "%d:%02d", mins, rest)
    }

    public static func label(_ s: State) -> String {
        var out = "Ad " + clock(s.remaining)

        if s.kind == "preroll" { out += " · before" }
        if s.kind == "postroll" { out += " · after" }

        if s.breakIndex > 0 {
            var where_ = "break \(s.breakIndex)"
            if s.breakCount > 0 { where_ += " of \(s.breakCount)" }
            // The pod counter and the break counter are DIFFERENT NUMBERS,
            // and contracts/client-side-ads is explicit that conflating them
            // is the expensive mistake. The preposition is what stops them
            // reading as one. Only shown for a real pod: "1 of 1 in" is
            // noise on a stitched stream.
            if s.podCount > 1 && s.podIndex > 0 {
                where_ = "\(s.podIndex) of \(s.podCount) in " + where_
            }
            out += " · " + where_
        }

        if s.skippable { out += " · skippable" }
        return out
    }
}
