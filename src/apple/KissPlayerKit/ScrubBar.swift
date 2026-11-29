import SwiftUI

/// The seek bar: one block per period, chapter marks, and a drag that
/// reports where it is going before it commits.
///
/// Ads are drawn rather than hidden. A viewer who can see that the amber
/// block is 79 seconds understands why the bar is not moving the way they
/// expected, and a viewer who cannot see it thinks the player is broken --
/// which is the reason contracts/demo-layout asks every client to draw them.
struct ScrubBar: View {

    let duration: Double
    let position: Double
    let breaks: [TimeBase.Break]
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
            #endif
        }
    }

    private func time(at x: Double, width: Double) -> Double {
        guard width > 0, duration > 0 else { return 0 }
        return min(max(0, x / width), 1) * duration
    }
}
