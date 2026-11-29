import AVFoundation
import Foundation

/// The probe's measurement and its launch-argument automation.
///
/// Split out of DemoModel, which had grown to own the demo catalogue, the
/// OTNet mint, the player, subtitles, the ad timeline, the transport AND
/// this. None of what follows is part of the demo surface that
/// contracts/demo-layout describes: it is how the probe watches itself and
/// how a device run is made repeatable without somebody standing over the
/// phone pressing buttons.
///
/// It reads the player and emits log lines. The one thing it drives is the
/// seek, through the closure it is handed, so the demo keeps ownership of
/// what a seek means.
@MainActor
final class DemoHarness {

    private let kiss: KissPlayer
    private let skip: (Double) -> Void

    init(kiss: KissPlayer, skip: @escaping (Double) -> Void) {
    self.kiss = kiss
    self.skip = skip
    }

    private var position: Double { kiss.position }
    private var duration: Double { kiss.duration }

    /// Called on every clock update.
    func tick(_ p: AVPlayer) {
    applyAutoSeek(p)
    heartbeat(p)
    }

    /// A line every ten seconds saying where the playhead is and what the
    /// player thinks it is doing. On a television in another room this is the
    /// difference between "it is playing" and "it has been frozen for three
    /// minutes and nothing said so".
    var lastHeartbeat: Double = -99
    var previousHeartbeat: Double = -99

    /// `-kissSeek <seconds>` on the command line: jump there once, as soon as
    /// playback is genuinely running. The device harness equivalent of the
    /// web targets' `#play=` hook -- without it, reproducing anything past a
    /// 79-second preroll needs somebody standing over the phone pressing a
    /// button, which is not a test.
    lazy var autoSeekTarget: Double? = {
            let args = ProcessInfo.processInfo.arguments
            guard let i = args.firstIndex(of: "-kissSeek"), i + 1 < args.count,
                  let v = Double(args[i + 1]), v > 0 else { return nil }
            return v
    }()
    var autoSeekDone = false

    /// `-kissTap <n>`: n successive +10s seeks about two seconds apart, which
    /// is what a person jabbing the skip button actually produces. The freeze
    /// being chased did not reproduce from one large seek but did from seven
    /// small ones, so the pattern is part of the repro and belongs in the
    /// harness rather than in somebody's thumb.
    lazy var autoTapCount: Int? = {
            let args = ProcessInfo.processInfo.arguments
            guard let i = args.firstIndex(of: "-kissTap"), i + 1 < args.count,
                  let v = Int(args[i + 1]), v > 0 else { return nil }
            return v
    }()
    var autoTapsFired = 0
    var autoTapLast = Date.distantPast

    /// Where the last seek was aimed, so the backwards-jump detector can tell
    /// "the seek landed" from "the player moved on its own". Suppressing the
    /// detector for the whole duration of a seek -- which is what this used
    /// to do -- hid a real reset to 0.0s that happened while one was in
    /// flight. The window a seek excuses is the seek's own target, nothing
    /// else.
    var lastSeekTarget: Double? = nil

    /// The audible selection and whether the item actually has an enabled
    /// audio track. The symptom being chased is video continuing into the
    /// content with no sound, so "which audio track, and is it on" is the
    /// question -- a stalled splice and a dropped audio rendition look the
    /// same from the sofa and are not the same bug.
    func audioDescription(_ p: AVPlayer) -> String {
            guard let item = p.currentItem else { return "" }
            var bits: [String] = []
            if let group = item.asset.mediaSelectionGroup(forMediaCharacteristic: .audible) {
                let chosen = item.currentMediaSelection.selectedMediaOption(in: group)
                bits.append("audio=" + (chosen?.displayName ?? "none")
                            + " of \(group.options.count)")
            } else {
                bits.append("audio=nogroup")
            }
            if let ev = item.accessLog()?.events.last {
                bits.append("stalls=\(ev.numberOfStalls)")
            }
            // Everything between the decoder and the speaker, because "no sound"
            // has several boring causes and they should be eliminated before any
            // interesting one is proposed.
            bits.append("playerVol=\(p.volume)")
            bits.append("muted=\(p.isMuted)")
            #if os(iOS)
            let sess = AVAudioSession.sharedInstance()
            bits.append("deviceVol=\(String(format: "%.2f", sess.outputVolume))")
            bits.append("cat=\(sess.category.rawValue.replacingOccurrences(of: "AVAudioSessionCategory", with: ""))")
            bits.append("route=\(sess.currentRoute.outputs.map { $0.portType.rawValue }.joined(separator: "+"))")
            bits.append("otherAudio=\(sess.isOtherAudioPlaying)")
            #endif
            return " " + bits.joined(separator: " ")
    }

    func heartbeat(_ p: AVPlayer) {
            guard position - lastHeartbeat >= 10 || position < lastHeartbeat else { return }
            lastHeartbeat = position
            let state: String
            switch p.timeControlStatus {
            case .playing: state = "playing"
            case .paused: state = "paused"
            case .waitingToPlayAtSpecifiedRate:
                state = "waiting(" + (p.reasonForWaitingToPlay?.rawValue ?? "?") + ")"
            @unknown default: state = "?"
            }
            var extra = ""
            if let err = p.currentItem?.error { extra = " error=" + err.localizedDescription }
            if let log = p.currentItem?.errorLog()?.events.last, let c = log.errorComment {
                extra += " errorLog=" + c
            }
            // A backwards jump nobody asked for. Measured on an iPhone crossing
            // the preroll splice of the OTNet stitch: 91.8s -> 79.0s, with 79.0s
            // exactly the preroll duration, and no seek in the log before it. The
            // player crossed the discontinuity, played on, then snapped back to
            // the splice and stalled. Worth shouting about, because from the
            // outside it is indistinguishable from a frozen picture and the clock
            // keeps moving the whole time.
            let explainedBySeek = lastSeekTarget.map { abs(position - $0) < 2.0 } ?? false
            if previousHeartbeat > 0, position < previousHeartbeat - 1, !explainedBySeek {
                Beacon.log("demo: PLAYHEAD WENT BACKWARDS "
                           + "\(String(format: "%.1f", previousHeartbeat))s -> "
                           + "\(String(format: "%.1f", position))s with no seek"
                           + (lastSeekTarget.map { " (last seek aimed at \(String(format: "%.1f", $0))s)" } ?? "")
                           + audioDescription(p))
            }
            previousHeartbeat = position

            Beacon.log("demo: at \(String(format: "%.1f", position))s / "
                       + "\(String(format: "%.0f", duration))s \(state)\(extra)"
                       + audioDescription(p))
    }

    /// Ad boundary events. The contract makes these first-class: a player
    /// driving SSAI has to say when a break starts and ends, not merely play
    /// across it. Here they go to the beacon; in a real player they would be
    /// a typed event a host application subscribes to.

    func applyAutoSeek(_ p: AVPlayer) {
            if let n = autoTapCount {
                // Wait for playback to actually resume before the next tap. The
                // first version fired on a timer regardless, so each seek
                // cancelled the one before it (finished=false) -- which no
                // person does, and which was provoking failures the harness had
                // manufactured rather than found.
                guard autoTapsFired < n, duration > 0, position > 0.5,
                      p.timeControlStatus == .playing,
                      Date().timeIntervalSince(autoTapLast) > 2.0 else { return }
                autoTapLast = Date()
                autoTapsFired += 1
                Beacon.log("demo: -kissTap \(autoTapsFired)/\(n)")
                skip(10)
                return
            }
            guard !autoSeekDone, let target = autoSeekTarget,
                  duration > 0, position > 0.5, p.timeControlStatus == .playing else { return }
            autoSeekDone = true
            Beacon.log("demo: -kissSeek \(String(format: "%.0f", target))s, "
                       + "jumping from \(String(format: "%.1f", position))s")
            skip(target - position)
    }

}
