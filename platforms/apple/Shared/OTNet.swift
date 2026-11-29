// OTNet source for the Apple stack.
//
// Same job as platforms/harness/otnet.js, same contract, different language:
// a content id becomes a stitched manifest URL plus its DRM block and ad
// breaks. Everything else about OTNet — entitlement, viewer tokens, paywalls,
// analytics — is deliberately absent.
//
// The protocol sent is a hint, not a decision. The server holds both the
// device declaration and the asset's variants; this client holds one of them.
// Read `proto` back off the result and load that. See
// contracts/playback-negotiation.
//
// The API key is a credential. It lives in local-config.json, which is
// gitignored and copied into the bundle at build time. It is never logged,
// never reported, and goes nowhere but the request header.

import Foundation

struct OTNetConfig: Decodable {
    let apiKey: String?
    let baseUrl: String?
    let contentId: String?

    static func load() -> OTNetConfig? {
        guard let url = Bundle.main.url(forResource: "local-config", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let cfg = try? JSONDecoder().decode(OTNetConfig.self, from: data),
              let key = cfg.apiKey, !key.isEmpty
        else { return nil }
        return cfg
    }

    var base: String { baseUrl ?? "https://otnet.io" }
}

struct OTNetSession {
    let title: String?
    let url: URL
    let proto: String
    let adBreaks: [AdBreak]
    let scheme: String?
    let provider: String?
    let keyCount: Int
    /// Gates the licence exchange. Never logged, never put in a report.
    let sessionToken: String?
    let fairplayCertificateURL: URL?
    /// Scrub thumbnails, when the mint built a BIF for this title. Keyed by
    /// SOURCE time -- see contracts/thumbnail-scrubbing.
    let bifURL: URL?
    /// Sidecar metadata: sections, each holding the items that become
    /// chapters. Also keyed by SOURCE time.
    let metadataURL: URL?

    struct AdBreak: Decodable {
        let type: String
        let startTime: Double
        let duration: Double
        let skippable: Bool?
    }

    /// The per-system licence endpoint.
    ///
    /// OTNet's session DRM does not ship a licence URL in the mint response:
    /// the client synthesises it from the session token, which is what keeps
    /// the publisher's API key server-side.
    ///
    /// The returned URL contains a session token in its query string, so it
    /// is a credential. Hand it to the key loader and nowhere else.
    func licenceURL(base: String, system: String = "fairplay") -> URL? {
        guard let token = sessionToken,
              let encoded = token.addingPercentEncoding(withAllowedCharacters: .alphanumerics)
        else { return nil }
        return URL(string: "\(base)/api/v1/playback/drm/license?token=\(encoded)&system=\(system)")
    }
}

enum OTNet {

    /// Mint a playback session. `protocol` is "hls" on this stack.
    /// `contentId` comes from the demo catalogue, not from local config: one
    /// list means every platform demos the same title. `protocol` is a hint
    /// the server may override, and the caller must read `proto` back off the
    /// result rather than assuming it got what it asked for.
    static func resolve(contentId explicitId: String? = nil,
                        protocol proto: String = "hls",
                        completion: @escaping (Result<OTNetSession, Error>) -> Void) {

        guard let cfg = OTNetConfig.load(), let key = cfg.apiKey,
              let contentId = explicitId ?? cfg.contentId else {
            completion(.failure(Err("no OTNet config: add apiKey and contentId to "
                                    + "platforms/appletv/local-config.json (gitignored)")))
            return
        }
        guard let url = URL(string: cfg.base + "/api/v1/playback/vod/mint") else {
            completion(.failure(Err("bad baseUrl"))); return
        }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(key, forHTTPHeaderField: "X-Api-Key")
        request.httpBody = try? JSONSerialization.data(
            withJSONObject: ["contentId": contentId, "protocol": proto])
        request.timeoutInterval = 25

        URLSession.shared.dataTask(with: request) { data, response, error in
            if let error { completion(.failure(error)); return }
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard (200..<300).contains(code), let data else {
                // The body explains a refusal far better than the status:
                // 402 paywall, 403 rating, 422 playback-unsupported.
                var detail = ""
                if let data,
                   let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    detail = " " + ((obj["error"] as? String) ?? "")
                        + ((obj["reason"] as? String).map { " (\($0))" } ?? "")
                }
                completion(.failure(Err("mint HTTP \(code)\(detail)")))
                return
            }

            guard let doc = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let playback = doc["playback"] as? [String: Any],
                  let masterURLString = playback["masterUrl"] as? String,
                  let masterURL = URL(string: masterURLString)
            else { completion(.failure(Err("mint response has no masterUrl"))); return }

            let drm = playback["drm"] as? [String: Any]
            let decision = playback["decision"] as? [String: Any]
            let fairplay = drm?["fairplay"] as? [String: Any]

            var breaks: [OTNetSession.AdBreak] = []
            if let adbreaks = playback["adbreaks"] as? [String: Any],
               let list = adbreaks["breaks"] as? [[String: Any]] {
                breaks = list.compactMap { b in
                    guard let type = b["type"] as? String,
                          let start = b["startTime"] as? Double,
                          let dur = b["duration"] as? Double else { return nil }
                    return .init(type: type, startTime: start, duration: dur,
                                 skippable: b["skippable"] as? Bool)
                }
            }

            completion(.success(OTNetSession(
                title: doc["title"] as? String,
                url: masterURL,
                proto: (playback["protocol"] as? String) ?? proto,
                adBreaks: breaks.sorted { $0.startTime < $1.startTime },
                scheme: decision?["scheme"] as? String,
                provider: drm?["provider"] as? String,
                // A count. Never the key ids themselves.
                keyCount: (drm?["kids"] as? [Any])?.count ?? 0,
                sessionToken: playback["sessionToken"] as? String,
                fairplayCertificateURL: (fairplay?["certificateUrl"] as? String).flatMap(URL.init(string:)),
                // resources sits inside playback, not at the document root.
                bifURL: ((playback["resources"] as? [String: Any])?["bif"] as? String)
                    .flatMap(URL.init(string:)),
                metadataURL: ((playback["resources"] as? [String: Any])?["metadata"] as? String)
                    .flatMap(URL.init(string:))
            )))
        }.resume()
    }

    /// Chapters from the sidecar metadata.
    ///
    /// The file describes the ORIGINAL asset, so every `time` in it is
    /// source time while the bar a mark is drawn on counts the ads too.
    /// Converted on the way out, which is the opposite direction to
    /// thumbnails and the reason TimeBase has both.
    ///
    /// Shape: sections[] each with items[] of { title, time, duration }.
    /// Sections are the grouping; the items are the chapters.
    static func chapters(metadata url: URL,
                         breaks: [TimeBase.Break],
                         completion: @escaping ([KissPlayer.Chapter]) -> Void) {
        URLSession.shared.dataTask(with: url) { data, response, _ in
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard let data, (200..<300).contains(code),
                  let doc = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let sections = doc["sections"] as? [[String: Any]]
            else { completion([]); return }

            var out: [KissPlayer.Chapter] = []
            for section in sections {
                for item in (section["items"] as? [[String: Any]]) ?? [] {
                    guard let title = item["title"] as? String,
                          let source = item["time"] as? Double,
                          let stitched = TimeBase.sourceToStitched(source, breaks: breaks)
                    else { continue }
                    out.append(.init(title: title, start: stitched))
                }
            }
            completion(out.sorted { $0.start < $1.start })
        }.resume()
    }

    struct Err: LocalizedError {
        let message: String
        init(_ m: String) { message = m }
        var errorDescription: String? { message }
    }
}
