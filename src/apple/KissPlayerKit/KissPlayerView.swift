import AVFoundation
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// A full-screen player an application can embed and ship.
///
/// The probe under platforms/ answers "does this device do X". This answers
/// "does this look like a player", and it is the thing an end project is
/// expected to use: full-bleed video, controls that get out of the way, a
/// seek bar that knows where the ads are, scrub thumbnails, subtitles and
/// chapters.
///
/// It owns no playback behaviour. Everything it does goes through KissPlayer,
/// so an application gets the same seek tolerance, audio session and media
/// selection decisions as every other Apple client.
public struct KissPlayerView: View {

    @ObservedObject private var kiss: KissPlayer
    private let title: String?
    private let onDone: (() -> Void)?

    @State private var controlsVisible = true
    @State private var scrubbing: Double?
    @State private var hideWork: DispatchWorkItem?
    @State private var showSubtitles = false
    @State private var showChapters = false

    public init(player: KissPlayer, title: String? = nil, onDone: (() -> Void)? = nil) {
        self.kiss = player
        self.title = title
        self.onDone = onDone
    }

    private var shown: Double { scrubbing ?? kiss.position }

    public var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            if let player = kiss.player {
                VideoSurface(player: player).ignoresSafeArea()
            }

            VStack {
                Spacer()
                if !kiss.activeCue.isEmpty {
                    Text(kiss.activeCue)
                        .font(.title3.weight(.medium))
                        .multilineTextAlignment(.center)
                        .foregroundStyle(.white)
                        .shadow(color: .black, radius: 3)
                        .padding(.horizontal, 24)
                        .padding(.bottom, controlsVisible ? 190 : 48)
                }
            }
            .allowsHitTesting(false)

            if controlsVisible { controls }
        }
        #if os(iOS)
        .contentShape(Rectangle())
        .onTapGesture { toggleControls() }
        .statusBarHidden(!controlsVisible)
        #endif
        .onAppear { scheduleHide() }
    }

    // MARK: - Controls

    private var controls: some View {
        VStack(spacing: 0) {
            header
            Spacer()
            ZStack(alignment: .bottom) {
                LinearGradient(colors: [.clear, .black.opacity(0.75)],
                               startPoint: .top, endPoint: .bottom)
                    .frame(height: 220)
                    .allowsHitTesting(false)
                transport
            }
        }
        .transition(.opacity)
    }

    private var header: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 4) {
                if let title { Text(title).font(.headline) }
                if let ad = currentAd {
                    Text(adLabel(ad)).font(.caption).foregroundStyle(.yellow)
                }
            }
            Spacer()
            if let onDone {
                Button("Done", action: onDone).buttonStyle(.bordered)
            }
        }
        .padding()
        .background(LinearGradient(colors: [.black.opacity(0.7), .clear],
                                   startPoint: .top, endPoint: .bottom))
        .foregroundStyle(.white)
    }

    private var transport: some View {
        VStack(spacing: 10) {
            if let preview = previewImage {
                Image(uiImage: preview)
                    .resizable().scaledToFit()
                    .frame(height: 90)
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                    .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(.white.opacity(0.4)))
            }

            ScrubBar(duration: kiss.duration,
                     position: shown,
                     breaks: kiss.adBreaks,
                     chapters: kiss.chapters,
                     onScrub: { scrubbing = $0; keepVisible() },
                     onCommit: { target in
                         scrubbing = nil
                         kiss.seek(to: target)
                         scheduleHide()
                     })
                .frame(height: 26)

            HStack {
                Text(clock(shown))
                Spacer()
                Text(clock(kiss.duration))
            }
            .font(.caption.monospacedDigit())
            .foregroundStyle(.white.opacity(0.75))

            HStack(spacing: 28) {
                button("gobackward.10") { kiss.skip(by: -10); keepVisible() }
                button(kiss.isPlaying ? "pause.fill" : "play.fill") {
                    kiss.togglePlay(); keepVisible()
                }
                button("goforward.10") { kiss.skip(by: 10); keepVisible() }
                Spacer()
                if !kiss.subtitleTracks.isEmpty {
                    button("captions.bubble") { showSubtitles = true; keepVisible() }
                }
                if !kiss.chapters.isEmpty {
                    button("list.bullet") { showChapters = true; keepVisible() }
                }
            }
            .foregroundStyle(.white)
        }
        .padding(.horizontal)
        .padding(.bottom, 24)
        #if os(iOS)
        .confirmationDialog("Subtitles", isPresented: $showSubtitles, titleVisibility: .visible) {
            Button("Off") { kiss.selectSubtitle(nil) }
            ForEach(kiss.subtitleTracks) { track in
                Button(track.label) { kiss.selectSubtitle(track) }
            }
        }
        .confirmationDialog("Chapters", isPresented: $showChapters, titleVisibility: .visible) {
            ForEach(kiss.chapters) { chapter in
                Button("\(clock(chapter.start))  \(chapter.title)") { kiss.seek(to: chapter.start) }
            }
        }
        #endif
    }

    private func button(_ symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.title2)
        }
        .buttonStyle(.plain)
    }

    // MARK: - Derived

    #if canImport(UIKit)
    private var previewImage: UIImage? {
        guard let scrubbing else { return nil }
        return kiss.thumbnails?.image(atStitched: scrubbing, breaks: kiss.adBreaks)
    }
    #else
    private var previewImage: UIImage? { nil }
    #endif

    private var currentAd: TimeBase.Break? {
        TimeBase.adAt(kiss.position, breaks: kiss.adBreaks).map { kiss.adBreaks[$0] }
    }

    private func adLabel(_ ad: TimeBase.Break) -> String {
        let left = max(0, Int((ad.at + ad.dur - kiss.position).rounded(.up)))
        return "Ad · \(left)s left"
    }

    private func clock(_ s: Double) -> String {
        guard s.isFinite, s >= 0 else { return "0:00" }
        let t = Int(s)
        return t >= 3600
            ? String(format: "%d:%02d:%02d", t / 3600, (t % 3600) / 60, t % 60)
            : String(format: "%d:%02d", t / 60, t % 60)
    }

    // MARK: - Chrome visibility

    private func toggleControls() {
        withAnimation(.easeInOut(duration: 0.2)) { controlsVisible.toggle() }
        if controlsVisible { scheduleHide() } else { hideWork?.cancel() }
    }

    private func keepVisible() { scheduleHide() }

    /// Controls disappear on their own, but never while a finger is on the
    /// bar and never while paused -- a viewer who paused is looking at them.
    private func scheduleHide() {
        hideWork?.cancel()
        let work = DispatchWorkItem {
            guard scrubbing == nil, kiss.isPlaying else { return }
            withAnimation(.easeInOut(duration: 0.2)) { controlsVisible = false }
        }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.5, execute: work)
    }
}

/// AVPlayerLayer as a SwiftUI view. `VideoPlayer` brings its own transport
/// bar, which would sit underneath this one.
struct VideoSurface: UIViewRepresentable {
    let player: AVPlayer

    func makeUIView(context: Context) -> PlayerLayerView {
        let v = PlayerLayerView()
        v.playerLayer.player = player
        v.playerLayer.videoGravity = .resizeAspect
        return v
    }

    func updateUIView(_ view: PlayerLayerView, context: Context) {
        if view.playerLayer.player !== player { view.playerLayer.player = player }
    }

    final class PlayerLayerView: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
        var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    }
}
