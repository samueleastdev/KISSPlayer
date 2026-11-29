// The probe's one screen. Read from across a room, driven by a Siri remote.
//
// Same shape as the web harness on purpose: capabilities first and
// automatically, streams on demand, then send the report. Someone who has
// used one should recognise the other.

import SwiftUI

struct ContentView: View {
    @StateObject private var model = ProbeModel()
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var widthClass
    private var narrow: Bool { widthClass == .compact }
    #else
    private var narrow: Bool { false }
    #endif

    var body: some View {
        // Side by side on a television or an iPad, stacked on a phone. The
        // first version was the TV layout everywhere: a fixed 520pt column
        // plus 60pt padding each side is 640pt of content on a 390pt screen,
        // so on an iPhone the controls sat off the edge and the screen read
        // as blank.
        Group {
            if narrow {
                VStack(alignment: .leading, spacing: 18) {
                    controls
                    log
                }
            } else {
                HStack(alignment: .top, spacing: 40) {
                    controls.frame(width: 520)
                    log
                }
            }
        }
        .padding(narrow ? 20 : 60)
        .onAppear {
            model.probeCapabilities()
            #if os(tvOS)
            // Run without being asked. A television has no keyboard and the
            // person who installed this is usually at a laptop in another
            // room, so a probe that waits for a remote press is a probe that
            // does not get run.
            //
            // Not on a phone: the person holding it can press the button,
            // and autostarting means a screen full of nothing while audio
            // plays from a stream nobody asked for.
            model.runStreams()
            #endif
        }
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: 18) {
                Text("KissPlayer Device Probe")
                    .font(narrow ? .title2.bold() : .largeTitle.bold())
                Text(model.deviceLine)
                    .font(.headline).foregroundStyle(.secondary)

                Button(model.running ? "Running…" : "Run the catalogue") {
                    model.runStreams()
                }
                .disabled(model.running)

                Button("Send report") { model.send() }
                    .disabled(model.running)

                Text(model.status)
                    .font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var log: some View {
        ScrollView {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(model.lines.enumerated()), id: \.offset) { _, line in
                        Text(line)
                            .font(.system(.footnote, design: .monospaced))
                            .foregroundStyle(line.hasPrefix("FAIL") || line.contains("unsupported")
                                             ? .orange : .primary)
                    }
                }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

@MainActor
final class ProbeModel: ObservableObject {
    @Published var lines: [String] = []
    @Published var status = "probing capabilities…"
    @Published var deviceLine = "detecting…"
    @Published var running = false

    private var capabilities: Capabilities?
    private var probes: [StreamProbe] = []
    private let runner = StreamProbeRunner()

    func log(_ s: String) {
        lines.append(s)
        if lines.count > 400 { lines.removeFirst() }
        Beacon.log(s)
    }

    func probeCapabilities() {
        let device = Capabilities_.device()
        deviceLine = [device.platform, device.osVersion, device.model]
            .compactMap { $0 }.joined(separator: " · ")

        let caps = Capabilities(
            codecs: Capabilities_.codecSupport(),
            keySystems: Capabilities_.keySystems(),
            protocols: Capabilities_.protocols(),
            hdr: Capabilities_.hdr(),
            platformSpecific: Capabilities_.platformSpecific()
        )
        capabilities = caps

        let yes = caps.codecs.filter { $0.supported == true }.count
        log("capabilities: \(yes)/\(caps.codecs.count) codecs playable")
        for c in caps.codecs where c.supported == true {
            log("  \(c.label ?? c.codec)")
        }
        log("HDR: hdr10=\(caps.hdr.hdr10.map(String.init) ?? "n/a") "
            + "dolbyVision=\(caps.hdr.dolbyVision.map(String.init) ?? "n/a")")
        log("protocols: hls=true dash=false (no MPD parser on this stack)")
        status = "capabilities done. Run the catalogue, then send the report."
    }

    /// Walks the catalogue in order, one stream at a time. Sequential because
    /// two AVPlayers competing for bandwidth measures the network, not the
    /// device.
    func runStreams() {
        guard let catalogue = Catalogue.load() else {
            log("FAIL could not load streams.json from the bundle")
            status = "no catalogue"
            return
        }
        running = true
        probes = []
        status = "playing the catalogue…"

        let requests: [StreamProbeRunner.Request] = catalogue.streams.compactMap { s in
            guard let u = URL(string: s.url) else { return nil }
            return .init(id: s.id, url: u, proto: s.type)
        }
        next(requests, 0)
    }

    private func next(_ requests: [StreamProbeRunner.Request], _ i: Int) {
        guard i < requests.count else {
            running = false
            status = "catalogue finished: \(probes.count) probes. Sending…"
            log("catalogue finished")
            send()
            return
        }
        let request = requests[i]

        // HLS only gets a manifest inspection, because only HLS has one we
        // can read. Done before playback so the shape is recorded even when
        // the stream refuses to play.
        if request.proto == "hls" {
            ManifestShape.inspect(request.url) { [weak self] disc, ranges in
                Task { @MainActor in
                    if let disc {
                        self?.log("manifest: \(disc) discontinuities, \(ranges ?? 0) DATERANGE")
                    }
                    self?.play(request, requests, i)
                }
            }
        } else {
            play(request, requests, i)
        }
    }

    private func play(_ request: StreamProbeRunner.Request,
                      _ requests: [StreamProbeRunner.Request], _ i: Int) {
        runner.run(request, seconds: 12) { [weak self] line in
            Task { @MainActor in self?.log(line) }
        } completion: { [weak self] probe in
            Task { @MainActor in
                self?.probes.append(probe)
                self?.next(requests, i + 1)
            }
        }
    }

    func send() {
        guard let capabilities else { status = "no capabilities yet"; return }
        let report = ProbeReport(
            schema: ProbeReport.schemaVersion,
            generatedAt: ISO8601DateFormatter().string(from: Date()),
            note: ProbeReport.noteText,
            device: Capabilities_.device(),
            capabilities: capabilities,
            conformance: nil,          // nil, not []: there is no MSE to conform to
            streamProbes: probes.isEmpty ? nil : probes
        )
        status = "sending…"
        Beacon.send(report) { [weak self] result in
            Task { @MainActor in
                self?.status = result
                self?.log("report: " + result)
            }
        }
    }
}
