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
                VideoSurface(player: player)
                    .ignoresSafeArea()
                    // Hidden, not detached, until content actually starts -
                    // see KissPlayer.contentVisible. A paused AVPlayer still
                    // draws its first frame, so without this a preroll was
                    // preceded by a frame of the programme.
                    .opacity(kiss.contentVisible ? 1 : 0)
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

            #if canImport(GoogleInteractiveMediaAds)
            // Where IMA draws. It must be on screen and the size of the
            // video, and it must sit ABOVE the video surface and BELOW the
            // controls: an ad renders into it, and a transport drawn
            // underneath an ad is a transport nobody can see.
            AdContainer { container, viewController in
                kiss.startPendingAds(container: container,
                                     viewController: viewController)
            }
            .allowsHitTesting(kiss.isPlayingAd)
            #endif

            if controlsVisible { controls }
        }
        #if os(iOS)
        .contentShape(Rectangle())
        .onTapGesture { toggleControls() }
        .statusBarHidden(!controlsVisible)
        #else
        // The Siri Remote. The transport buttons below are ordinary
        // focusable SwiftUI Buttons, so the D-pad navigates them natively;
        // these two are the hardware keys that have no button to land on.
        .onPlayPauseCommand { kiss.togglePlay() }
        .onExitCommand { onDone?() }
        #endif
        .onAppear { scheduleHide() }
    }

    // MARK: - Controls

    /// A television crops the edges of what it is sent, so nothing is drawn in
    /// the outer 5% - 96 x 54 points at 1080p. The same inset the Fire TV and
    /// the Roku use, so the three look like one app on three devices
    /// (contracts/demo-layout), and the reason the clock used to be clipped in
    /// half at the left edge while the title sat in the corner.
    ///
    /// On iOS the system safe area is already correct and this would be a
    /// large wasted border, so it stays at the default padding there.
    #if os(iOS)
    private let safeX: CGFloat = 16
    private let safeY: CGFloat = 16
    #else
    private let safeX: CGFloat = 96
    private let safeY: CGFloat = 54
    #endif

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
        // tvOS ALREADY insets content to its title-safe area, so the explicit
        // 96 x 54 above was being ADDED to Apple's and the controls sat a long
        // way off the bottom of the picture. Ignoring the safe area here means
        // the inset is measured from the real panel edge, which is both what
        // the comment on safeX/safeY claims and the same geometry the Fire TV
        // and the Roku use. On iOS the system inset is the correct one and is
        // left alone.
        #if !os(iOS)
        .ignoresSafeArea()
        #endif
        .transition(.opacity)
    }

    private var header: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 4) {
                if let title {
                    #if os(iOS)
                    Text(title).font(.headline)
                    #else
                    Text(title).font(.title2.weight(.semibold))
                    #endif
                }
                if let badge = adBadge {
                    #if os(iOS)
                    Text(badge).font(.caption).foregroundStyle(.yellow)
                    #else
                    // Amber, and on a plate: over a bright ad creative, yellow
                    // text alone was unreadable.
                    Text(badge)
                        .font(.callout.weight(.medium))
                        .foregroundStyle(Color(red: 0.95, green: 0.69, blue: 0.12))
                        .padding(.horizontal, 16)
                        .padding(.vertical, 8)
                        .background(.black.opacity(0.65), in: Capsule())
                    #endif
                }
            }
            Spacer()
            // On tvOS the Menu button already closes the player
            // (.onExitCommand), so a Done button is a focus stop that steals
            // the D-pad from the transport for no gain.
            #if os(iOS)
            if let onDone {
                Button("Done", action: onDone).buttonStyle(.bordered)
            }
            #endif
        }
        .padding(.horizontal, safeX)
        .padding(.top, safeY)
        .padding(.bottom, 24)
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
                     cuePoints: kiss.cuePoints,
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
        .padding(.horizontal, safeX)
        .padding(.bottom, safeY)
        // confirmationDialog does not exist on tvOS, so the two controls had
        // no presentation there at all: the buttons were on screen and opened
        // nothing. A sheet is available on both, but iOS keeps the dialog it
        // already shipped with rather than being churned for symmetry.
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
        #else
        .sheet(isPresented: $showSubtitles) {
            trackSheet(title: "Subtitles") {
                // "Off is a state, not the absence of one." contracts/subtitles
                Button("Off") { kiss.selectSubtitle(nil); showSubtitles = false }
                ForEach(kiss.subtitleTracks) { track in
                    Button(track.label) { kiss.selectSubtitle(track); showSubtitles = false }
                }
            }
        }
        .sheet(isPresented: $showChapters) {
            trackSheet(title: "Chapters") {
                ForEach(kiss.chapters) { chapter in
                    Button("\(clock(chapter.start))  \(chapter.title)") {
                        kiss.seek(to: chapter.start)
                        showChapters = false
                    }
                }
            }
        }
        #endif
    }

    #if !os(iOS)
    /// A focusable list for the Siri Remote. tvOS has no confirmationDialog
    /// and no pointer, so the options are rows in a sheet rather than an
    /// action sheet, and the sheet says what it is for - a list of languages
    /// with no heading is indistinguishable from a list of chapters.
    @ViewBuilder
    private func trackSheet<Content: View>(title: String,
                                           @ViewBuilder rows: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 24) {
            Text(title).font(.title2).foregroundStyle(.secondary)
            ScrollView { VStack(alignment: .leading, spacing: 12) { rows() } }
        }
        .padding(60)
    }
    #endif

    private func button(_ symbol: String, action: @escaping () -> Void) -> some View {
        #if os(iOS)
        return Button(action: action) {
            Image(systemName: symbol).font(.title2)
        }
        .buttonStyle(.plain)
        #else
        return TransportButton(symbol: symbol, action: action)
        #endif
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

    /// The break the PLAYHEAD is inside, on a server-stitched title. Named
    /// for its source, because there are two and the other one is
    /// `kiss.sdkAd`: a client-side title has no breaks on this timeline at
    /// all, so this is permanently nil for it and a badge built only from
    /// here never appears. contracts/demo-layout.
    private var stitchedAd: TimeBase.Break? {
        TimeBase.adAt(kiss.position, breaks: kiss.adBreaks).map { kiss.adBreaks[$0] }
    }

    /// The badge's wording is the CONTRACT'S, identical on every client, and
    /// built by the shared `AdBadge` so it cannot drift from them:
    ///
    ///     Ad 1:19 · before · break 1 of 4
    ///
    /// THE SDK WINS when it has something to say. That is the client-side
    /// case, where the content timeline knows nothing about the advert on
    /// screen; everything else comes from the stitch.
    private var adBadge: String? {
        if let sdk = kiss.sdkAd { return AdBadge.label(sdk) }
        guard let index = TimeBase.adAt(kiss.position, breaks: kiss.adBreaks),
              let ad = stitchedAd else { return nil }
        return AdBadge.label(AdBadge.State(
            kind: ad.kind,
            remaining: ad.at + ad.dur - kiss.position,
            // A stitched break is one ad as far as this client can tell, so
            // there is no pod counter to show.
            podIndex: 1, podCount: 1,
            breakIndex: index + 1, breakCount: kiss.adBreaks.count,
            skippable: ad.skippable == true))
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
        // ON A TELEVISION THE CONTROLS DO NOT HIDE.
        //
        // Auto-hide is a touch idiom: you tap the picture to get it back. On
        // tvOS the only caller of toggleControls() was that tap gesture, and
        // it is compiled out - so the controls hid themselves 3.5s into
        // playback and NOTHING could ever bring them back. No progress bar,
        // no scrub preview, no subtitle or chapter button, for the rest of
        // the programme.
        //
        // The fix is not a reveal gesture, it is matching the other two TV
        // clients: the Fire TV and the Roku both keep their controls on
        // screen for the life of the player, and contracts/demo-layout
        // exists so the difference you notice is the device and not the app.
        #if !os(iOS)
        return
        #else
        hideWork?.cancel()
        let work = DispatchWorkItem {
            guard scrubbing == nil, kiss.isPlaying else { return }
            withAnimation(.easeInOut(duration: 0.2)) { controlsVisible = false }
        }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.5, execute: work)
        #endif
    }
}

/// AVPlayerLayer as a SwiftUI view. `VideoPlayer` brings its own transport
/// bar, which would sit underneath this one.
#if os(tvOS)
/// A transport control for a television.
///
/// `.buttonStyle(.plain)` is NOT enough on tvOS: the system still draws its
/// own focus plate behind the glyph, which on a dark translucent control bar
/// is a large pale lozenge sitting over the picture. focusEffectDisabled()
/// removes it, and focus is then shown the way the scrub bar shows it - the
/// focused control brightens and grows, everything else stays dimmed - so
/// there is exactly one focus idiom on this screen.
private struct TransportButton: View {
    let symbol: String
    let action: () -> Void
    @FocusState private var focused: Bool

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.title2)
                .foregroundStyle(focused ? .white : .white.opacity(0.55))
                .scaleEffect(focused ? 1.25 : 1.0)
                .animation(.easeOut(duration: 0.15), value: focused)
                .frame(width: 54, height: 54)
        }
        .buttonStyle(.plain)
        .focused($focused)
        .focusEffectDisabled()
    }
}
#endif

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

#if canImport(GoogleInteractiveMediaAds)
/// A plain UIView for IMA to render into, plus the view controller it needs.
///
/// SwiftUI has neither to offer, which is the whole reason this exists: the
/// SDK's IMAAdDisplayContainer takes a UIView and a UIViewController, and a
/// SwiftUI view is not either. The callback fires once the view is in a window
/// and therefore actually has a controller - asking earlier returns nil and
/// the ad request silently never happens.
struct AdContainer: UIViewControllerRepresentable {
    let onReady: (UIView, UIViewController) -> Void

    func makeUIViewController(context: Context) -> UIViewController {
        let controller = UIViewController()
        controller.view.backgroundColor = .clear
        // Not user-interactive by default: while no ad is playing this is an
        // invisible sheet over the video, and it must not eat remote presses
        // meant for the transport.
        controller.view.isUserInteractionEnabled = false
        return controller
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {
        guard controller.view.window != nil, !context.coordinator.started else { return }
        context.coordinator.started = true
        onReady(controller.view, controller)
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator {
        /// One request per presentation. Without this, every SwiftUI update
        /// while the view is on screen asks IMA for ads again, and the viewer
        /// gets a preroll per redraw.
        var started = false
    }
}
#endif
