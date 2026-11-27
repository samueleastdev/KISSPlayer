// What this Apple device will admit to, asked in AVFoundation's own terms.
//
// Deliberately narrow. AVFoundation has no equivalent of MediaSource, so every
// MSE question in the contract stays nil here rather than being answered
// false. The questions it CAN answer — container and codec playability,
// FairPlay availability, HDR — it answers properly.

import AVFoundation
import Foundation
#if canImport(UIKit)
import UIKit
#endif

enum Capabilities_ {

    /// The same codec list the web harness probes, so the two reports line up
    /// row for row. Expressed as the extended MIME types AVFoundation wants.
    private static let codecs: [(String, String)] = [
        ("video/mp4; codecs=\"avc1.42E01E\"",        "H.264 baseline"),
        ("video/mp4; codecs=\"avc1.4D401F\"",        "H.264 main"),
        ("video/mp4; codecs=\"avc1.640028\"",        "H.264 high 1080p"),
        ("video/mp4; codecs=\"avc1.640033\"",        "H.264 high 4K"),
        ("video/mp4; codecs=\"hvc1.1.6.L93.B0\"",    "HEVC main"),
        ("video/mp4; codecs=\"hev1.1.6.L93.B0\"",    "HEVC main (hev1)"),
        ("video/mp4; codecs=\"hvc1.2.4.L153.B0\"",   "HEVC main10 4K"),
        ("video/mp4; codecs=\"dvh1.05.06\"",         "Dolby Vision profile 5"),
        ("video/mp4; codecs=\"dvhe.08.07\"",         "Dolby Vision profile 8"),
        ("video/mp4; codecs=\"av01.0.08M.08\"",      "AV1 main"),
        ("video/mp4; codecs=\"vp09.00.10.08\"",      "VP9 profile 0"),
        ("audio/mp4; codecs=\"mp4a.40.2\"",          "AAC-LC"),
        ("audio/mp4; codecs=\"mp4a.40.5\"",          "HE-AAC"),
        ("audio/mp4; codecs=\"mp4a.40.29\"",         "HE-AACv2"),
        ("audio/mp4; codecs=\"ac-3\"",               "AC-3"),
        ("audio/mp4; codecs=\"ec-3\"",               "E-AC-3 / Atmos carriage"),
        ("audio/mp4; codecs=\"opus\"",               "Opus"),
        ("audio/mp4; codecs=\"fLaC\"",               "FLAC")
    ]

    static func codecSupport() -> [CodecSupport] {
        codecs.map { mime, label in
            CodecSupport(
                codec: mime,
                label: label,
                supported: AVURLAsset.isPlayableExtendedMIMEType(mime),
                method: "AVURLAsset.isPlayableExtendedMIMEType"
            )
        }
    }

    /// Key systems, as far as this platform can honestly be asked.
    ///
    /// FairPlay has no capability query. `AVContentKeySession` either exists
    /// or it does not, and whether a licence can actually be obtained is only
    /// knowable by obtaining one — which needs a certificate and a real
    /// asset. So `supported` reports availability of the mechanism and the
    /// note says exactly that, rather than implying a decode guarantee.
    ///
    /// Widevine and PlayReady are nil, not false: they are not absent because
    /// the device refused, they are absent because Apple ships no EME and no
    /// third-party CDM. "Cannot be asked" is the honest answer.
    static func keySystems() -> [KeySystemSupport] {
        // Construct the thing, rather than testing that its type exists.
        //
        // The first version of this read `AVContentKeySession.self is AnyClass`,
        // which the compiler rightly warned is always true: a tautology
        // dressed up as a probe result. Constructing a FairPlay session at
        // least exercises the API. It still does not prove a licence can be
        // obtained — only obtaining one does — and the note says so.
        let session = AVContentKeySession(keySystem: .fairPlayStreaming)
        let fairplayAvailable = session.keySystem == .fairPlayStreaming

        return [
            KeySystemSupport(
                system: "com.apple.fps",
                supported: fairplayAvailable,
                // FairPlay is cbcs. There is no cenc path on this platform.
                schemes: .init(cenc: false, cbcs: true),
                trustworthy: true,
                robustness: nil,
                note: "AVContentKeySession(keySystem: .fairPlayStreaming) "
                    + "constructs. Licence acquisition not attempted: that needs "
                    + "a certificate and a protected asset, so this is availability "
                    + "of the mechanism, not proof of playback."
            ),
            KeySystemSupport(
                system: "com.widevine.alpha", supported: nil, schemes: nil,
                trustworthy: nil, robustness: nil,
                note: "No EME on this platform; no third-party CDM. Not askable."
            ),
            KeySystemSupport(
                system: "com.microsoft.playready", supported: nil, schemes: nil,
                trustworthy: nil, robustness: nil,
                note: "No EME on this platform; no third-party CDM. Not askable."
            )
        ]
    }

    /// HLS is the platform protocol. DASH is `false` rather than `nil` here:
    /// the question is meaningful on Apple and the answer is a real no —
    /// AVFoundation has no MPD parser, and that is a fact worth recording
    /// because it is the whole reason the proposal has a native fallback path.
    static func protocols() -> Protocols {
        Protocols(hls: true, dash: false)
    }

    static func hdr() -> HDR {
        #if os(tvOS) || os(iOS)
        let dv = AVPlayer.availableHDRModes.contains(.dolbyVision)
        let h10 = AVPlayer.availableHDRModes.contains(.hdr10)
        let hlg = AVPlayer.availableHDRModes.contains(.hlg)
        return HDR(hdr10: h10 || hlg, dolbyVision: dv, p3: nil, rec2020: nil)
        #else
        return HDR(hdr10: nil, dolbyVision: nil, p3: nil, rec2020: nil)
        #endif
    }

    static func device() -> Device {
        var model: String? = nil
        var sysctlName = [CTL_HW, HW_MACHINE]
        var size = 0
        if sysctl(&sysctlName, 2, nil, &size, nil, 0) == 0, size > 0 {
            var bytes = [CChar](repeating: 0, count: size)
            if sysctl(&sysctlName, 2, &bytes, &size, nil, 0) == 0 {
                model = String(cString: bytes)
            }
        }

        #if os(tvOS)
        let platform = "tvos"
        #elseif os(iOS)
        let platform = "ios"
        #else
        let platform = "macos"
        #endif

        var screen: Device.Screen? = nil
        #if canImport(UIKit)
        let b = UIScreen.main.nativeBounds
        screen = .init(w: b.width, h: b.height)
        #endif

        return Device(
            platform: platform,
            stack: .avplayer,
            osVersion: ProcessInfo.processInfo.operatingSystemVersionString,
            model: model,
            engine: nil,       // no web engine here, and nil says so
            userAgent: nil,
            screen: screen
        )
    }

    /// Everything AVFoundation-shaped that has no counterpart on other stacks.
    /// Never compared across platforms, so it can be any shape.
    static func platformSpecific() -> [String: AnyCodable] {
        var out: [String: AnyCodable] = [
            "avContentKeySessionConstructs": AnyCodable(
                AVContentKeySession(keySystem: .fairPlayStreaming).keySystem == .fairPlayStreaming),
            "hasWebKit": AnyCodable(false),
            "mediaSource": AnyCodable(false)
        ]
        #if os(tvOS) || os(iOS)
        out["availableHDRModes"] = AnyCodable(AVPlayer.availableHDRModes.rawValue)
        #endif
        return out
    }
}
