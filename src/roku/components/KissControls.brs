' The player's controls, on the Roku stack. See KissControls.xml.
'
' A port of KissControlsView.java. The colours, the wording and the block
' geometry are the contract's, not this stack's preferences - a difference
' you notice between a Roku and a Fire TV should be the device.
'
' BrightScript traps this file was written around, each documented in
' platforms/docs/roku.md:
'   - there is NO line continuation character
'   - do not chain a method onto a builtin's result; assign first
'   - BUILTIN NAMES COLLIDE SILENTLY and the error never names the culprit,
'     so there is no variable here called left, right, mid, len, abs, int,
'     str, val, pos, tab or log. Hence barX0, barX1, playPos and say().

' The bar's geometry. A television crops the edges of what it is sent, so
' nothing is drawn in the outer 5% - 96px across, 54px down, at fhd. The
' video underneath stays full bleed.
sub init()
    m.SAFE_X = 96
    m.BAR_X0 = 96
    m.BAR_X1 = 1824
    m.BAR_W  = 1728
    m.BAR_Y  = 900
    ' Where the title sits, so the scrub frame can be put ABOVE it rather
    ' than over it.
    m.TITLE_Y = 742
    m.BAR_H  = 16
    ' Gaps are cut from each block's RIGHT edge, never added between blocks,
    ' so every block's left edge stays true to its real position on the
    ' timeline. contracts/demo-layout.
    m.GAP    = 3
    ' The block being played lifts, which the contract asks for. Kept to 2px
    ' and paired with a brighter track below: at 3px on a single block the
    ' offset read as a misaligned rectangle rather than as emphasis, so the
    ' "you are here" signal is carried by COLOUR first and the lift is only a
    ' reinforcement. It never changes the bar's height, so nothing reflows.
    m.LIFT   = 2

    m.AD      = "0xF2B01EFF"    ' amber, ads
    m.AD_NOW  = "0xFFC94AFF"    ' the ad block being played
    m.CONTENT = "0xFFFFFF3A"    ' content, unplayed
    m.NOW     = "0xFFFFFF6E"    ' the content block being played
    m.PLAYED  = "0xE8365DFF"    ' the played portion
    ' An ad block that has been watched. The played fill was ONE colour for
    ' every block, so the moment the playhead passed a break the block went
    ' red and became indistinguishable from watched programme - a bar an hour
    ' into a stitched stream showed no ads at all, which is the one thing it
    ' exists to show. contracts/demo-layout.
    m.AD_PLAYED = "0x8A6210FF"
    m.WHITE   = "0xFFFFFFFF"
    m.AMBER   = "0xF2B01EFF"
    m.CHAPTER = "0xFFFFFFCC"   ' chapter marks

    m.bar      = m.top.findNode("bar")
    m.title    = m.top.findNode("title")
    m.meta     = m.top.findNode("meta")
    m.timeNow  = m.top.findNode("timeNow")
    m.timeLeft = m.top.findNode("timeLeft")
    m.state    = m.top.findNode("state")
    m.marks    = m.top.findNode("marks")
    m.head     = m.top.findNode("head")
    m.scrub      = m.top.findNode("scrub")
    m.scrubPlate = m.top.findNode("scrubPlate")
    m.badge    = m.top.findNode("badge")
    m.badgeBg  = m.top.findNode("badgeBg")
    m.badgeTxt = m.top.findNode("badgeText")

    m.title.color    = m.WHITE
    m.meta.color     = m.WHITE
    m.timeNow.color  = m.WHITE
    m.timeLeft.color = m.WHITE
    m.state.color    = m.WHITE
    m.badgeTxt.color = m.AMBER

    ' blocks[] holds one entry per period: its start, its duration, whether
    ' it is an ad, and the two nodes that draw it.
    m.blocks = []
    m.markNodes = []
    m.currentAd = -1
end sub

' The chrome, up or down. Everything except the ad badge, which stays.
sub onChrome()
    up = m.top.chrome
    m.title.visible = up
    m.meta.visible = up
    m.timeNow.visible = up
    m.timeLeft.visible = up
    m.state.visible = up
    m.bar.visible = up
    m.marks.visible = up
    m.head.visible = up
    ' A preview belongs to a seek in progress, and a seek cannot be in
    ' progress with the chrome down - every key that starts one raises it
    ' first.
    if not up
        m.scrub.visible = false
        m.scrubPlate.visible = false
    end if
end sub

' Chapter marks. `at` arrives in stitched seconds, already converted.
sub onChapters()
    for each node in m.markNodes
        m.marks.removeChild(node)
    end for
    m.markNodes = []

    chapters = m.top.chapters
    if chapters = invalid then return
    for each ch in chapters
        if ch <> invalid and ch.at <> invalid
            tick = m.marks.CreateChild("Rectangle")
            tick.width = 2
            ' Taller than the bar at both edges, so a mark that lands on a
            ' block boundary is still distinguishable from the gap there.
            tick.height = m.BAR_H + 12
            tick.color = m.CHAPTER
            m.markNodes.Push({ node: tick, at: ch.at })
        end if
    end for
    placeMarks()
end sub

sub placeMarks()
    totalDur = m.top.totalDur
    if totalDur <= 0 then return
    for each mk in m.markNodes
        x = m.BAR_X0 + (mk.at / totalDur) * m.BAR_W
        mk.node.translation = [x - 1, m.BAR_Y - 6]
    end for
end sub

' The scrub frame. Shown where the seek is going, not where the playhead is,
' so the preview matches the thing about to happen.
sub onScrub()
    uri = m.top.scrubUri
    if uri = invalid or uri = ""
        m.scrub.visible = false
        m.scrubPlate.visible = false
        return
    end if
    m.scrub.uri = uri
    placeScrub()
    m.scrub.visible = true
    m.scrubPlate.visible = true
end sub

sub placeScrub()
    totalDur = m.top.totalDur
    if totalDur <= 0 then return
    at = m.top.scrubAt
    if at < 0 then at = 0
    x = m.BAR_X0 + (at / totalDur) * m.BAR_W - 160
    ' Clamped to the bar so a preview near either end stays on screen and
    ' inside the overscan safe area rather than half off the panel.
    if x < m.BAR_X0 then x = m.BAR_X0
    if x > m.BAR_X1 - 320 then x = m.BAR_X1 - 320
    y = m.TITLE_Y - 16 - 180
    m.scrub.translation = [x, y]
    m.scrubPlate.translation = [x - 4, y - 4]
end sub

sub onLabels()
    m.title.text = m.top.titleText
    m.meta.text = m.top.metaText
end sub

' The periods, derived from the ad breaks.
'
' The mint gives the BREAKS; the blocks the contract asks for are the breaks
' AND the content between them. Walking the sorted breaks and filling the
' holes is what turns four breaks into the seven blocks the manifest really
' has, without this file needing to parse anything.
sub onBreaks()
    for each blk in m.blocks
        m.bar.removeChild(blk.base)
        m.bar.removeChild(blk.fill)
    end for
    m.blocks = []
    m.currentAd = -1

    totalDur = m.top.totalDur
    if totalDur <= 0 then return

    breaks = sortedBreaks(m.top.adBreaks)

    cursor = 0.0
    for each b in breaks
        startAt = b.startTime
        if startAt > cursor + 0.001
            addBlock(cursor, startAt - cursor, false, invalid)
        end if
        addBlock(startAt, b.duration, true, b)
        cursor = startAt + b.duration
    end for
    if totalDur > cursor + 0.001
        addBlock(cursor, totalDur - cursor, false, invalid)
    end if

    layoutBlocks()
    placeMarks()
    onTick()
end sub

' Breaks in time order. The mint returns them ordered today; a bar drawn from
' an unordered list is wrong rather than untidy, so it is not assumed.
function sortedBreaks(raw as dynamic) as object
    out = []
    if raw = invalid then return out
    for each b in raw
        if b <> invalid and b.startTime <> invalid and b.duration <> invalid
            out.Push(b)
        end if
    end for
    ' Insertion sort: this list is four long on the demo items and never
    ' large enough for anything cleverer to be worth reading.
    for i = 1 to out.Count() - 1
        held = out[i]
        j = i - 1
        while j >= 0 and out[j].startTime > held.startTime
            out[j + 1] = out[j]
            j = j - 1
        end while
        out[j + 1] = held
    end for
    return out
end function

sub addBlock(startAt as float, dur as float, isAd as boolean, info as dynamic)
    base = m.bar.CreateChild("Rectangle")
    base.height = m.BAR_H
    if isAd
        base.color = m.AD
    else
        base.color = m.CONTENT
    end if

    ' The played portion, drawn over its own block rather than as one bar
    ' across the whole timeline, so the fill stops at a block's edge instead
    ' of painting over the gap after it.
    fill = m.bar.CreateChild("Rectangle")
    fill.height = m.BAR_H
    if isAd
        fill.color = m.AD_PLAYED
    else
        fill.color = m.PLAYED
    end if
    fill.width = 0

    m.blocks.Push({ startAt: startAt, dur: dur, isAd: isAd, info: info, base: base, fill: fill })
end sub

sub layoutBlocks()
    totalDur = m.top.totalDur
    if totalDur <= 0 then return

    for each blk in m.blocks
        x0 = m.BAR_X0 + (blk.startAt / totalDur) * m.BAR_W
        widthPx = (blk.dur / totalDur) * m.BAR_W - m.GAP
        if widthPx < 2 then widthPx = 2
        blk.base.width = widthPx
        blk.base.translation = [x0, m.BAR_Y]
        blk.fill.translation = [x0, m.BAR_Y]
        blk.widthPx = widthPx
        blk.x0 = x0
    end for
end sub

' Everything that changes while playing: the fill, the lift, the clocks, the
' badge and its countdown.
sub onTick()
    totalDur = m.top.totalDur
    if totalDur <= 0 then return
    playPos = m.top.playPos

    for each blk in m.blocks
        ' The played width of THIS block, which is zero before it and its
        ' full width after it.
        covered = playPos - blk.startAt
        if covered < 0 then covered = 0
        if covered > blk.dur then covered = blk.dur
        fillW = (covered / blk.dur) * blk.widthPx
        if fillW < 0 then fillW = 0
        blk.fill.width = fillW

        here = (playPos >= blk.startAt and playPos < blk.startAt + blk.dur)
        if here
            blk.base.translation = [blk.x0, m.BAR_Y - m.LIFT]
            blk.fill.translation = [blk.x0, m.BAR_Y - m.LIFT]
            if blk.isAd
                blk.base.color = m.AD_NOW
            else
                blk.base.color = m.NOW
            end if
        else
            blk.base.translation = [blk.x0, m.BAR_Y]
            blk.fill.translation = [blk.x0, m.BAR_Y]
            if blk.isAd
                blk.base.color = m.AD
            else
                blk.base.color = m.CONTENT
            end if
        end if
    end for

    ' The playhead itself. Without it the only cue to the exact position is
    ' where the fill happens to stop, which inside a gap between blocks is
    ' nowhere at all.
    headX = m.BAR_X0 + (playPos / totalDur) * m.BAR_W
    if headX < m.BAR_X0 then headX = m.BAR_X0
    if headX > m.BAR_X1 then headX = m.BAR_X1
    m.head.translation = [headX - 2, m.BAR_Y - 8]

    m.timeNow.text = clock(playPos)
    remaining = totalDur - playPos
    if remaining < 0 then remaining = 0
    m.timeLeft.text = "-" + clock(remaining)

    ' The controls row. These platforms have no pointer and no buttons to
    ' draw, so the row says which key does what - the same three actions the
    ' other clients put in buttons. Plain ASCII: the system font here is not
    ' guaranteed to carry arrow glyphs, and a missing glyph draws a box that
    ' reads as a bug.
    if m.top.playing
        line = "Playing"
    else
        line = "Paused "
    end if
    line = line + "   ·   OK play/pause   ·   Left/Right 10s"
    ' The subtitle control only announces itself when the stream has tracks -
    ' offering a control that cannot do anything is worse than omitting it.
    if m.top.subsLabel <> invalid and m.top.subsLabel <> ""
        line = line + "   ·   Up: " + m.top.subsLabel
    end if
    line = line + "   ·   Back exit"
    m.state.text = line

    updateBadge(playPos)
end sub

' The badge, over the picture, only while inside a break.
'
' Wording is the contract's and is identical on every client:
'   Ad 1:19 · before · break 1 of 4
' built by KissAdBadge_label, which is the shared port. The countdown is
' real, from the break's own duration.
'
' Roku has no client-side ads at all - Google ships IMA DAI for it and no
' client-side SDK, contracts/client-side-ads - so there is only ever one
' source for this badge here, unlike the other three clients.
sub updateBadge(playPos as float)
    breaks = sortedBreaks(m.top.adBreaks)
    hit = -1
    for i = 0 to breaks.Count() - 1
        b = breaks[i]
        if playPos >= b.startTime and playPos < b.startTime + b.duration then hit = i
    end for

    if hit < 0
        m.badge.visible = false
        return
    end if

    b = breaks[hit]
    ' The wording is the SHARED one, built by the port every other client
    ' also uses. It was assembled here by hand, which is how four clients
    ' ended up saying four slightly different things. contracts/demo-layout.
    lbl = KissAdBadge_label({
        kind: b.type,
        remaining: b.startTime + b.duration - playPos,
        podIndex: 1,
        podCount: 1,
        breakIndex: hit + 1,
        breakCount: breaks.Count(),
        skippable: (b.skippable = true)
    })

    m.badgeTxt.text = lbl
    ' The background is sized to the text rather than left at a width that
    ' fits the longest string, so a midroll's shorter badge does not trail a
    ' bar of empty black across the picture - and THE LABEL IS SIZED WITH IT.
    ' Only the background grew, so a preroll's longer wording ran past the
    ' Label's fixed 520px and was ellipsised to "19s left - s...", which is
    ' the skippable flag cut in half inside a box with room to spare.
    boxW = 48 + Len(lbl) * 16
    m.badgeBg.width = boxW
    m.badgeTxt.width = boxW - 48
    m.badge.visible = true
end sub

' m:ss, or h:mm:ss past an hour.
function clock(secs as float) as string
    if secs < 0 then secs = 0
    t = Int(secs)
    hrs = t \ 3600
    mins = (t - hrs * 3600) \ 60
    rest = t - hrs * 3600 - mins * 60
    if hrs > 0
        return num(hrs) + ":" + pad2(mins) + ":" + pad2(rest)
    end if
    return num(mins) + ":" + pad2(rest)
end function

function pad2(n as integer) as string
    s = num(n)
    if Len(s) < 2 then return "0" + s
    return s
end function

' Str() pads with a leading space and its result cannot be chained, so the
' trim happens here once. Same helper, same reason, as MainScene.brs.
function num(v as dynamic) as string
    s = Str(v)
    return s.Trim()
end function
