// KissProbe for Apple TV.
//
// The same job as the web harness, on the stack Apple actually gives you:
// find out what this device does, with the streams in platforms/streams.json,
// and report it in the shape every other probe uses.
//
// It is NOT a port of the web harness and shares no code with it. tvOS has no
// WebKit — there is no WebKit.framework in the tvOS SDK — so there is nothing
// to port it onto. What the two share is contracts/.

import AVFoundation
import SwiftUI

@main
struct KissProbeTVApp: App {
    /// The catalogue and the playback it drives. Media lists it,
    /// KissPlayerView plays it; there is no separate demo surface, because
    /// the player already draws the segmented timeline and the ad badge
    /// that contracts/demo-layout asks for.
    @StateObject private var demo = DemoModel()

    var body: some Scene {
        WindowGroup {
            TabView {
                MediaLibraryView(model: demo)
                    .tabItem { Label("Media", systemImage: "play.rectangle.on.rectangle") }
                ContentView()
                    .tabItem { Label("Probe", systemImage: "chart.bar.doc.horizontal") }
            }
        }
    }
}

/// The test stream catalogue, copied in at build time from
/// platforms/streams.json so both harnesses test the same list.
struct Catalogue: Decodable {
    struct Stream: Decodable {
        let id: String
        let name: String
        let url: String
        let type: String
        let properties: [String]?
        let tests: String?
    }
    let streams: [Stream]

    static func load() -> Catalogue? {
        guard let url = Bundle.main.url(forResource: "streams", withExtension: "json"),
              let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(Catalogue.self, from: data)
    }
}

/// Where to send the report. `./build.sh collect` prints the URL, and the
/// build passes it in as KISS_BEACON exactly as it does for the TVs.
///
/// Absent, the probe still runs and prints to screen — it just has nowhere to
/// post. Nothing here is a credential, so it ships in Info.plist.
enum Beacon {
    static var url: URL? {
        guard let s = Bundle.main.object(forInfoDictionaryKey: "KISSBeacon") as? String,
              !s.isEmpty, let u = URL(string: s) else { return nil }
        return u
    }

    /// Which platform this build is, for the log prefix. It used to be the
    /// literal "tvos" on every build, which was true until the iOS target
    /// existed and silently wrong afterwards -- two devices posting to one
    /// collector both claiming to be the television.
    static let platform: String = {
        #if os(tvOS)
        return "tvos"
        #elseif os(iOS)
        return "ios"
        #else
        return "macos"
        #endif
    }()

    /// A log line, as a GET, mirroring the web harness's image beacon. On a
    /// television with no console this is the only way to see anything.
    ///
    /// It also goes to stdout. A TV has no console, but a phone plugged into
    /// a Mac does -- Xcode's, or `devicectl ... --console` -- and without
    /// this the whole diagnostic trail below (timeControlStatus,
    /// reasonForWaitingToPlay, the item's error log) was reachable only by
    /// standing up a collector and rebuilding with KISS_BEACON pointed at it.
    /// Printing costs nothing and makes the device self-describing.
    /// Seconds since the first log line, to 2dp.
    ///
    /// Ad bugs are ORDERING bugs: "content resumed" after "ad 1 of 1" is
    /// either correct (the ad ended) or the whole bug (content playing under
    /// the advert), and the only thing that separates them is how long
    /// elapsed between the two lines. Without this the log says what happened
    /// and never when. contracts/client-side-ads.
    private static let started = Date()

    static func log(_ message: String) {
        let at = String(format: "%7.2f", Date().timeIntervalSince(started))
        let line = platform + " " + at + "s: " + String(message.prefix(880))
        print(line)
        guard let base = url,
              var comps = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return }
        comps.queryItems = [URLQueryItem(name: "m", value: line)]
        guard let u = comps.url else { return }
        URLSession.shared.dataTask(with: u).resume()
    }

    /// The report, as a POST. No CORS to worry about off the web, so this is
    /// the simple path the browser probes cannot always take.
    static func send(_ report: ProbeReport, done: @escaping (String) -> Void) {
        guard let url else { done("no beacon configured"); return }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let body = try? encoder.encode(report) else { done("encode failed"); return }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body

        URLSession.shared.dataTask(with: request) { _, response, error in
            if let error {
                done("POST failed: \(error.localizedDescription)")
            } else {
                let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                done("POST \(code), \(body.count) bytes")
            }
        }.resume()
    }
}
