// FairPlay key delivery, the minimum that plays one stream.
//
// The Apple counterpart to platforms/harness/drm-min.js: fetch the
// certificate, let the CDM build a request, post it to the licence server,
// hand back the response. One key, one session, no persistence, no renewal.
//
// This is the half of the DRM story the LG cannot do. OTNet packages HLS as
// cbcs/FairPlay, and webOS refuses cbcs — so the same title reaches an Apple
// TV through FairPlay and a webOS set through Widevine, from the same mint.
//
// NOTHING HERE IS EVER LOGGED: not the licence URL (its query string carries
// a session token), not the SPC, not the CKC, not a key identifier. Sizes and
// status codes only, which is the rule in docs/architecture/errors.md §3.

import AVFoundation
import Foundation

/// The module's own error type. This used to borrow `OTNet.Err`, which tied
/// the player to one content source; a player does not know what OTNet is.
struct KissPlayerError: LocalizedError {
    let errorDescription: String?
    static func message(_ m: String) -> KissPlayerError {
        KissPlayerError(errorDescription: m)
    }
}

final class FairPlayKeyLoader: NSObject, AVContentKeySessionDelegate {

    private let certificate: Data
    private let licenceURL: URL
    private let onLog: (String) -> Void

    init(certificate: Data, licenceURL: URL, onLog: @escaping (String) -> Void) {
        self.certificate = certificate
        self.licenceURL = licenceURL
        self.onLog = onLog
    }

    /// Fetch the application certificate, then build a loader.
    /// Without it there is no way to form a key request at all.
    static func make(certificateURL: URL,
                     licenceURL: URL,
                     onLog: @escaping (String) -> Void,
                     completion: @escaping (FairPlayKeyLoader?) -> Void) {
        URLSession.shared.dataTask(with: certificateURL) { data, response, error in
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard let data, !data.isEmpty, error == nil, (200..<300).contains(code) else {
                onLog("DRM certificate fetch failed (HTTP \(code))")
                completion(nil); return
            }
            onLog("DRM certificate \(data.count) bytes")
            completion(FairPlayKeyLoader(certificate: data, licenceURL: licenceURL, onLog: onLog))
        }.resume()
    }

    func contentKeySession(_ session: AVContentKeySession,
                           didProvide keyRequest: AVContentKeyRequest) {
        handle(keyRequest)
    }

    /// A renewal request. Treated identically: this probe holds one key for
    /// the length of a demo, so there is nothing to do differently.
    func contentKeySession(_ session: AVContentKeySession,
                           didProvideRenewingContentKeyRequest keyRequest: AVContentKeyRequest) {
        handle(keyRequest)
    }

    func contentKeySession(_ session: AVContentKeySession,
                           contentKeyRequest keyRequest: AVContentKeyRequest,
                           didFailWithError err: Error) {
        onLog("DRM key request failed: \(err.localizedDescription)")
    }

    private func handle(_ keyRequest: AVContentKeyRequest) {
        // The identifier arrives as skd://<content-id>. The CDM needs the
        // content id as UTF-8 bytes, not the URL.
        guard let identifier = keyRequest.identifier as? String,
              let contentId = identifier.components(separatedBy: "skd://").last,
              let contentIdData = contentId.data(using: .utf8)
        else {
            onLog("DRM key request with no usable identifier")
            keyRequest.processContentKeyResponseError(
                KissPlayerError.message("no skd identifier on the key request"))
            return
        }

        // Deliberately not logging `contentId`: it is a key identifier, and
        // key ids are on the never-log list.
        onLog("DRM key requested")

        keyRequest.makeStreamingContentKeyRequestData(
            forApp: certificate,
            contentIdentifier: contentIdData,
            // nil, not [AVContentKeyRequestProtocolVersionsKey: [1]].
            //
            // Pinning protocol version 1 is the legacy FairPlay handshake.
            // OTNet's own iOS client passes nil here and gets sound from this
            // same stream, and this was the last remaining difference between
            // its key path and this one.
            options: nil
        ) { [weak self] spc, error in
            guard let self else { return }
            if let error {
                self.onLog("DRM SPC failed: \(error.localizedDescription)")
                keyRequest.processContentKeyResponseError(error)
                return
            }
            guard let spc else {
                keyRequest.processContentKeyResponseError(KissPlayerError.message("no SPC produced"))
                return
            }
            self.onLog("DRM challenge \(spc.count) bytes -> licence server")
            self.fetchKey(spc: spc, for: keyRequest)
        }
    }

    private func fetchKey(spc: Data, for keyRequest: AVContentKeyRequest) {
        var request = URLRequest(url: licenceURL)
        request.httpMethod = "POST"
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        request.httpBody = spc
        request.timeoutInterval = 20

        URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
            guard let self else { return }
            if let error {
                self.onLog("DRM licence network error")
                keyRequest.processContentKeyResponseError(error)
                return
            }
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard (200..<300).contains(code), let data, !data.isEmpty else {
                self.onLog("DRM licence HTTP \(code)")
                keyRequest.processContentKeyResponseError(KissPlayerError.message("licence HTTP \(code)"))
                return
            }

            // Servers differ on whether the CKC comes back raw or base64, and
            // the difference is invisible until playback silently fails. Try
            // base64 first and fall back to raw, rather than assuming.
            let ckc: Data
            if let text = String(data: data, encoding: .utf8)?
                .trimmingCharacters(in: .whitespacesAndNewlines),
               let decoded = Data(base64Encoded: text), !decoded.isEmpty {
                ckc = decoded
                self.onLog("DRM licence \(data.count) bytes (base64), key set")
            } else {
                ckc = data
                self.onLog("DRM licence \(data.count) bytes (raw), key set")
            }

            keyRequest.processContentKeyResponse(
                AVContentKeyResponse(fairPlayStreamingKeyResponseData: ckc))
        }.resume()
    }
}
