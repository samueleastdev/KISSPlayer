import SwiftUI

/// The catalogue, as the first thing the app shows: pick something, and it
/// opens in the full-screen player.
///
/// It used to be a row of buttons at the bottom of the Demo screen, below
/// the instrumentation, which is backwards -- choosing what to watch is the
/// first thing a person does and the measurement surface is the specialist
/// one. contracts/demo-layout: one catalogue, every platform, led by the
/// OTNet SSAI titles because they are the hardest thing the player does.
struct MediaLibraryView: View {
    @ObservedObject var model: DemoModel

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if model.items.isEmpty {
                        Text(model.status)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .padding(.top, 40)
                    }
                    // Catalogue order. The three DASH entries are absent
                    // rather than disabled: AVFoundation has no MPD parser,
                    // so this stack genuinely cannot play them, and the
                    // contract says a client shows only what it can play.
                    ForEach(model.items) { item in
                        DemoItemRow(item: item, playing: model.playingID == item.id) {
                            // play() raises the player itself, so a row tap
                            // and the -kissPlay harness flag take the same
                            // path. See DemoModel.presentPlayer.
                            model.play(item)
                        }
                    }
                }
                .padding()
            }
            .navigationTitle("KissPlayer")
        }
        .onAppear {
            // Tabs re-appear; the catalogue only needs reading once.
            if model.items.isEmpty { model.load() }
        }
        // NOT guarded to iOS. It was, and the effect on the Apple TV was that
        // picking a row ran model.play(item), set fullScreen = true, and then
        // presented nothing at all - a list with no player behind it, which
        // looks exactly like a dead remote. contracts/demo-layout asks every
        // client for "a list, and a full-screen player you get to by picking
        // one", and parity.json claimed avplayer had it while tvOS compiled
        // it out. fullScreenCover is available on tvOS; there was never a
        // platform reason for the guard.
        .fullScreenCover(isPresented: $model.presentPlayer) {
            ZStack(alignment: .topLeading) {
                KissPlayerView(player: model.kiss,
                               title: model.currentTitle,
                               onDone: {
                                   // Closing the player stops it. Leaving it
                                   // running means audio from behind a list with
                                   // nothing on screen to pause it.
                                   model.dismissPlayer()
                               })
                AdStatusPill(status: model.adStatus,
                             cuePoints: model.kiss.cuePoints)
            }
        }
    }
}

struct DemoItemRow: View {
    let item: DemoModel.Item
    let playing: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: playing ? "play.circle.fill" : "play.circle")
                    .font(.title3)
                    .foregroundStyle(playing ? Color.accentColor : .secondary)
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.title).font(.subheadline.weight(.semibold))
                    if !item.subtitle.isEmpty {
                        Text(item.subtitle)
                            .font(.caption).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if !item.showcases.isEmpty {
                        Text(item.showcases.joined(separator: " · "))
                            .font(.caption2).foregroundStyle(.tertiary)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(10)
            .background(playing ? Color.accentColor.opacity(0.15) : Color.white.opacity(0.06),
                        in: RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(.plain)
    }
}

// MARK: - the segmented timeline

/// One pill per block of the timeline, sized by its real duration.
///
/// A server-stitched stream genuinely IS a sequence of blocks, so the bar
/// says so. Gaps are cut from each block's right edge rather than added
/// between them, which keeps every block's offset true to the timeline.

/// Whether client-side ads are in this build, ON SCREEN.
///
/// `adStatus` was computed and published for a week and rendered nowhere, so
/// the one fact that mattered - whether the ad SDK is compiled into this
/// binary at all - was only ever visible by attaching a console to the
/// device. An iPhone build that linked no IMA package played a client-side
/// title silently and looked identical to an ad server returning nothing:
/// three rebuilds were spent on that. contracts/client-side-ads.
///
/// The player is told what the ad state IS; this says whether anything is
/// listening. It is diagnostics over the player rather than part of it, which
/// is why it lives in the app: CLAUDE.md puts playback decisions in
/// src/<stack> and measurement here.
struct AdStatusPill: View {
    let status: String
    let cuePoints: [Double]

    /// Armed is the only good state. Anything else is a build that cannot
    /// play an ad however healthy the stream looks, so it is drawn as a
    /// failure rather than as information.
    private var armed: Bool { status.contains("armed") }

    var body: some View {
        if status.isEmpty {
            EmptyView()
        } else {
            HStack(spacing: 6) {
                Image(systemName: armed ? "checkmark.seal.fill" : "exclamationmark.triangle.fill")
                Text(label)
            }
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.white)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(
                Capsule().fill((armed ? Color.green : Color.red).opacity(0.85))
            )
            .padding(.leading, 20)
            // Clear of the title line the player draws at the top.
            .padding(.top, 56)
            .allowsHitTesting(false)
        }
    }

    /// Cue points are the proof the tag actually resolved, so they are shown
    /// as soon as there are any: "armed" only means the SDK was asked.
    private var label: String {
        guard armed else { return status }
        if cuePoints.isEmpty { return "ads armed — waiting for the tag" }
        let marks = cuePoints.map { $0 < 0 ? "end" : "\(Int($0))s" }
        return "ads armed — \(cuePoints.count) break(s): " + marks.joined(separator: ", ")
    }
}
