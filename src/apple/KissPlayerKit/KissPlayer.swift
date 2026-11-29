import AVFoundation
import Foundation

/// KissPlayer, AVPlayer stack.
///
/// One player to rule them all means one API with a native implementation
/// behind it per stack. This is the `avplayer` one: Apple TV, iPhone, iPad.
/// tvOS has no WebKit, so on that platform this is the only option there is.
///
/// An app embeds this and calls it. It does not create an `AVPlayer`, choose
/// seek tolerances, configure an audio session or touch media selection --
/// every one of those is a playback decision, every one of them was learned
/// the hard way, and every one of them belongs here where all Apple clients
/// get it. See contracts/playback-negotiation.
@MainActor
public final class KissPlayer: ObservableObject {

    /// What a host needs to play one protected stream. The player knows
    /// nothing about where these came from -- a mint, a config file, a
    /// hard-coded URL -- which is what keeps content sources out of it.
    public struct DRM {
        public let certificateURL: URL
        public let licenceURL: URL
        public init(certificateURL: URL, licenceURL: URL) {
            self.certificateURL = certificateURL
            self.licenceURL = licenceURL
        }
    }

    @Published public private(set) var player: AVPlayer?
    @Published public private(set) var position: Double = 0
    @Published public private(set) var duration: Double = 0
    @Published public private(set) var isPlaying = false
    @Published public private(set) var subtitleOptions: [AVMediaSelectionOption] = []
    /// Scrub thumbnails, once the BIF has loaded. nil means this title has
    /// none, or it has not arrived yet.
    @Published public private(set) var thumbnails: ThumbnailIndex?

    /// The ad breaks this stream was stitched with. The player needs them for
    /// the thumbnail time-base conversion; a host that has none passes none
    /// and gets straight source-time lookups, which is the unstitched case.
    public var adBreaks: [TimeBase.Break] = []

    /// Every state change worth seeing, as a line of text. The host decides
    /// where it goes: a beacon on a television, a console on a phone.
    public var onLog: ((String) -> Void)?
    /// Fired when the stream's own duration changes underneath playback,
    /// which a server-stitched timeline does. Anything the host derived from
    /// the old duration -- ad break positions above all -- is now stale.
    public var onDurationChanged: ((Double, Double) -> Void)?

    private var keySession: AVContentKeySession?
    private var keyLoader: FairPlayKeyLoader?
    private var timeObserver: Any?
    private var legibleGroup: AVMediaSelectionGroup?
    private let queue = DispatchQueue(label: "kissplayer.fairplay")

    public init() {}

    // MARK: - Loading

    /// Load a stream. `drm` nil plays it clear. `thumbnails` is a BIF keyed
    /// by source time; `breaks` is what converts the playhead into it.
    public func load(url: URL,
                     drm: DRM? = nil,
                     thumbnails bif: URL? = nil,
                     breaks: [TimeBase.Break] = []) {
        stop()
        adBreaks = breaks
        if let bif { loadThumbnails(bif) }
        let asset = AVURLAsset(url: url)
        guard let drm else { attach(asset); return }

        keySession = AVContentKeySession(keySystem: .fairPlayStreaming)
        FairPlayKeyLoader.make(certificateURL: drm.certificateURL,
                               licenceURL: drm.licenceURL,
                               onLog: { [weak self] line in
            Task { @MainActor in self?.onLog?(line) }
        }) { [weak self] loader in
            Task { @MainActor in
                guard let self, let loader, let keySession = self.keySession else {
                    self?.onLog?("FairPlay certificate unavailable; cannot play protected content")
                    return
                }
                self.keyLoader = loader
                keySession.setDelegate(loader, queue: self.queue)
                keySession.addContentKeyRecipient(asset)
                self.attach(asset)
            }
        }
    }

    /// Fetch and parse the BIF off the main actor. A miss is not an error:
    /// plenty of titles have no thumbnails and the seek bar simply shows none.
    private func loadThumbnails(_ url: URL) {
        Task { [weak self] in
            var request = URLRequest(url: url)
            request.cachePolicy = .returnCacheDataElseLoad
            guard let (data, response) = try? await URLSession.shared.data(for: request),
                  (200..<300).contains((response as? HTTPURLResponse)?.statusCode ?? 0),
                  let index = ThumbnailIndex(data: data)
            else {
                await MainActor.run { self?.onLog?("thumbnails: none for this title") }
                return
            }
            await MainActor.run {
                self?.thumbnails = index
                self?.onLog?("thumbnails: \(index.count) frame(s), "
                             + "\(String(format: "%.1f", index.interval))s apart")
            }
        }
    }

    /// The scrub frame for a position on the playhead's own timeline. Returns
    /// nil inside an ad break, because an ad is not in the programme's BIF.
    public func thumbnailJPEG(atStitched stitched: Double) -> Data? {
        thumbnails?.jpeg(atStitched: stitched, breaks: adBreaks)
    }

    private func attach(_ asset: AVURLAsset) {
        activateAudioSession()
        let item = AVPlayerItem(asset: asset)
        let p = AVPlayer(playerItem: item)

        // Take media selection off AVFoundation.
        //
        // Left on -- the default -- automatic selection re-runs from the
        // system's language and accessibility preferences every time a new
        // item loads. A server-stitched stream changes init segment at every
        // ad splice, so that re-selection fires mid-programme: measured on an
        // iPhone, audio was present through the preroll and silent for the
        // rest of the programme afterwards. With selection off, audio stays
        // the rendition the manifest marks DEFAULT and nothing re-picks it.
        p.appliesMediaSelectionCriteriaAutomatically = false

        player = p
        isPlaying = true
        observe(p)
        deselectSubtitles(item)
        p.play()
    }

    // MARK: - The audio session
    //
    // iOS will not give a video app sound until it asks for it. The default
    // category is `.soloAmbient`: silenced by the Ring/Silent switch, and
    // handed to any other app that wants audio without being handed back.
    // tvOS has neither a silent switch nor that default, which is why an
    // Apple TV plays with sound without this and an iPhone does not.
    private func activateAudioSession() {
        #if os(iOS)
        let s = AVAudioSession.sharedInstance()
        do {
            try s.setCategory(.playback, mode: .moviePlayback, options: [])
            try s.setActive(true)
        } catch {
            onLog?("audio session refused: \(error.localizedDescription)")
        }
        #endif
    }

    // MARK: - Transport

    public func play() { player?.play(); isPlaying = true }
    public func pause() { player?.pause(); isPlaying = false }

    public func togglePlay() {
        guard let p = player else { return }
        if p.timeControlStatus == .playing { pause() } else { play() }
    }

    public func skip(by delta: Double) {
        guard let p = player else { return }
        // Measured off the player, not off the published `position`, which is
        // a tick behind. Clamped only at zero: an upper clamp against
        // `duration` clamps to a number a stitched timeline rewrites.
        let now = p.currentTime().seconds.isFinite ? p.currentTime().seconds : position
        seek(to: max(0, now + delta))
    }

    /// Seek, exactly.
    ///
    /// Zero tolerance is load-bearing. `seek(to:)` on its own is the
    /// *approximate* variant and lets AVPlayer land wherever it finds
    /// convenient. Measured: while a server-stitched timeline was being
    /// rewritten at an ad splice, "convenient" became 0.0s -- the seek
    /// reported finished=true having silently restarted the programme.
    public func seek(to seconds: Double) {
        guard let p = player else { return }
        let wasPlaying = p.timeControlStatus == .playing
        p.seek(to: CMTime(seconds: seconds, preferredTimescale: 600),
               toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] finished in
            guard let self, let p = self.player else { return }
            // Only .paused is actually stopped. .waitingToPlayAtSpecifiedRate
            // is the player holding at rate 1.0 while it rebuffers and
            // resolves itself.
            if finished, wasPlaying, p.timeControlStatus == .paused { p.play() }
        }
    }

    // MARK: - Subtitles
    //
    // Deselected on load. AVFoundation otherwise auto-picks a legible track
    // from the system's language preferences, so a stream comes up with
    // subtitles nobody asked for in a language nobody chose.
    private func deselectSubtitles(_ item: AVPlayerItem) {
        Task { @MainActor in
            for _ in 0..<40 where item.status != .readyToPlay {
                try? await Task.sleep(nanoseconds: 250_000_000)
            }
            guard let group = try? await item.asset.loadMediaSelectionGroup(for: .legible),
                  !group.options.isEmpty else { return }
            item.select(nil, in: group)
            self.legibleGroup = group
            self.subtitleOptions = group.options.filter {
                !$0.hasMediaCharacteristic(.containsOnlyForcedSubtitles)
            }
        }
    }

    /// Pass nil for off.
    public func selectSubtitle(_ option: AVMediaSelectionOption?) {
        guard let group = legibleGroup else { return }
        player?.currentItem?.select(option, in: group)
    }

    // MARK: - Observation

    private func observe(_ p: AVPlayer) {
        timeObserver = p.addPeriodicTimeObserver(
            forInterval: CMTime(value: 1, timescale: 4), queue: .main
        ) { [weak self] t in
            guard let self else { return }
            self.position = t.seconds.isFinite ? t.seconds : 0
            self.isPlaying = p.timeControlStatus == .playing
            let d = p.currentItem?.duration.seconds ?? 0
            if d.isFinite, d > 0, d != self.duration {
                let was = self.duration
                self.duration = d
                if was > 0 { self.onDurationChanged?(was, d) }
            }
        }
    }

    public func stop() {
        if let timeObserver { player?.removeTimeObserver(timeObserver) }
        timeObserver = nil
        player?.pause()
        player = nil
        keySession = nil
        keyLoader = nil
        legibleGroup = nil
        subtitleOptions = []
        thumbnails = nil
        adBreaks = []
        position = 0
        duration = 0
        isPlaying = false
        #if os(iOS)
        try? AVAudioSession.sharedInstance()
            .setActive(false, options: [.notifyOthersOnDeactivation])
        #endif
    }
}
