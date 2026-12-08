import SwiftUI

/// The seek bar: one block per period, chapter marks, and a drag that
/// reports where it is going before it commits.
///
/// Ads are drawn rather than hidden. A viewer who can see that the amber
/// block is 79 seconds understands why the bar is not moving the way they
/// expected, and a viewer who cannot see it thinks the player is broken --
/// which is the reason contracts/demo-layout asks every client to draw them.
struct ScrubBar: View {
    #if !os(iOS)
    @State private var isFocused = false
    @State private var pending: Double?
    @State private var commitWork: DispatchWorkItem?
    #endif


    let duration: Double
    let position: Double
    /// Server-stitched breaks: SPANS inside the content timeline, drawn as
    /// blocks because the programme really is that long.
    let breaks: [TimeBase.Break]
    /// Client-side breaks: POSITIONS on the content timeline, not spans.
    /// Drawn as marks rather than blocks because they are not part of the
    /// duration - a 30s ad at 15s on a 662s programme does not make the
    /// programme 692s long. contracts/client-side-ads. `-1` is IMA's postroll,
    /// whose position is "the end" rather than a number.
    ///
    /// The two are never both populated. Sitting next to each other here is
    /// the point: one bar, two insertion modes, two honest pictures.
    var cuePoints: [Double] = []
    let chapters: [KissPlayer.Chapter]
    let onScrub: (Double) -> Void
    let onCommit: (Double) -> Void

    private struct Block: Identifiable {
        let id = UUID()
        let start: Double
        let end: Double
        let isAd: Bool
    }

    /// The timeline split into what it is actually made of: the breaks, and
    /// the content between them. With no breaks it collapses to one block
    /// and the bar looks ordinary.
    private var blocks: [Block] {
        guard duration > 0 else { return [] }
        var out: [Block] = []
        var cursor = 0.0
        for b in breaks.sorted(by: { $0.at < $1.at }) {
            if b.at > cursor + 0.5 { out.append(Block(start: cursor, end: b.at, isAd: false)) }
            out.append(Block(start: b.at, end: min(b.at + b.dur, duration), isAd: true))
            cursor = b.at + b.dur
        }
        if duration > cursor + 0.5 { out.append(Block(start: cursor, end: duration, isAd: false)) }
        return out.isEmpty ? [Block(start: 0, end: duration, isAd: false)] : out
    }

    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width
            let span = max(duration, 0.001)

            ZStack(alignment: .leading) {
                ForEach(blocks) { block in
                    Capsule()
                        .fill(block.isAd ? Color.orange.opacity(0.85) : Color.white.opacity(0.25))
                        .frame(width: max(2, w * (block.end - block.start) / span), height: 6)
                        .offset(x: w * block.start / span)
                }

                Capsule()
                    .fill(.white.opacity(0.9))
                    .frame(width: max(0, w * min(position, span) / span), height: 6)
                    .allowsHitTesting(false)

                // Cue marks sit UNDER the chapter ticks and over the track,
                // amber like the stitched ad blocks so "amber means an ad"
                // holds whichever insertion mode a title uses.
                ForEach(Array(cuePoints.enumerated()), id: \.offset) { _, cue in
                    let at = cue < 0 ? span : min(cue, span)
                    Capsule()
                        .fill(Color(red: 0.95, green: 0.69, blue: 0.12))
                        .frame(width: 6, height: 18)
                        .offset(x: max(0, w * at / span - 3))
                        .allowsHitTesting(false)
                }

                ForEach(chapters) { chapter in
                    Rectangle()
                        .fill(.white.opacity(0.9))
                        .frame(width: 2, height: 12)
                        .offset(x: w * min(chapter.start, span) / span)
                        .allowsHitTesting(false)
                }

                Circle()
                    .fill(.white)
                    .frame(width: 16, height: 16)
                    .offset(x: w * min(position, span) / span - 8)
                    .shadow(radius: 2)
            }
            .frame(height: geo.size.height, alignment: .center)
            #if os(iOS)
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { g in onScrub(time(at: g.location.x, width: w)) }
                    .onEnded { g in onCommit(time(at: g.location.x, width: w)) }
            )
            #else
            // A DRAG GESTURE IS THE ONLY INPUT THIS BAR HAD, and it is
            // compiled out here - so on a television the bar could not be
            // focused, could not be scrubbed, and therefore never produced a
            // BIF preview, because the preview only renders while scrubbing.
            //
            // The remote equivalent: focus the bar, left/right move a pending
            // target in 10s steps and publish it (which is what shows the
            // thumbnail), and Select commits the seek. Menu/Back leaves it
            // where it was. Matching the 10s step the transport buttons and
            // every other client use.
            .focusable(true) { focused in
                isFocused = focused
                // Losing focus commits what was pending rather than throwing
                // it away: having moved the playhead and watched the preview
                // follow it, nothing happening is the surprising outcome.
                if !focused { commit() }
            }
            .onMoveCommand { direction in
                switch direction {
                case .left:  nudge(-10)
                case .right: nudge(10)
                default:     break
                }
            }
            // Select, by both handlers that can carry it. A Button would be
            // the obvious choice and is the wrong one: with a Button focused,
            // left and right move focus to the next control instead of
            // scrubbing. Which of tap and long-press fires for Select on a
            // bare focusable view varies, commit() is idempotent, and the
            // cost of registering both is nothing.
            .onTapGesture { commit() }
            .onLongPressGesture(minimumDuration: 0) { commit() }
            .scaleEffect(y: isFocused ? 1.6 : 1.0, anchor: .center)
            .animation(.easeOut(duration: 0.15), value: isFocused)
            #endif
        }
    }

    #if !os(iOS)
    /// Where a run of presses is heading, or nil when not scrubbing. The same
    /// shape as the Roku client: the bar and the preview move on the
    /// keypress, and the stream is only seeked when the viewer confirms.
    private func nudge(_ delta: Double) {
        guard duration > 0 else { return }
        let base = pending ?? position
        let target = min(max(0, base + delta), duration)
        pending = target
        onScrub(target)

        // Commit shortly after the presses stop, exactly as the Roku client
        // does. Select confirms immediately, but a seek that only ever
        // happens on Select is a seek that silently does nothing the moment
        // that one key is unreliable - which is how this shipped the first
        // time. Two ways to land the same seek, and the slow one always works.
        commitWork?.cancel()
        let work = DispatchWorkItem { commit() }
        commitWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6, execute: work)
    }

    private func commit() {
        commitWork?.cancel()
        commitWork = nil
        guard let target = pending else { return }
        pending = nil
        onCommit(target)
    }
    #endif

    private func time(at x: Double, width: Double) -> Double {
        guard width > 0, duration > 0 else { return 0 }
        return min(max(0, x / width), 1) * duration
    }
}
