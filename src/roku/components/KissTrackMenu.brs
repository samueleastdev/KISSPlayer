' Audio and subtitle selection. See KissTrackMenu.xml.
'
' The key model is fixed and total, and that is deliberate: while this panel
' is open it answers for EVERY key, so nothing falls through to the player's
' transport underneath. Up/Down move, OK applies, Back and * close, and
' anything else is swallowed rather than passed on.
'
' Rows are built once when the tracks arrive and only re-labelled afterwards.
' Headers are rows too, so the geometry is one list, but they are skipped
' when moving - a focus that can land on the word "AUDIO" is the kind of
' thing that makes a D-pad feel broken.

sub init()
    ' Geometry. Padding lives INSIDE the panel, which is flush to the screen
    ' edge, so none of it sits in the overscan a television crops.
    m.PANEL_X = 1320
    m.ROW_X   = 1376
    m.ROW_W   = 488
    m.ROW_Y   = 214
    m.ROW_H   = 58
    m.HEAD_H  = 46          ' a section heading is shorter than a row

    m.ACCENT   = "0xE8365DFF"   ' the focused row's leading bar
    m.ON_BG    = "0xFFFFFF14"   ' the focused row's wash
    m.SEL_BAR  = "0xF2B01EFF"   ' amber: the row that is actually selected
    m.TEXT     = "0xFFFFFFFF"
    m.TEXT_DIM = "0xFFFFFFB0"
    m.HEAD     = "0xFFFFFF7A"

    m.rows    = []
    m.focus   = -1

    m.panelRows = m.top.findNode("rows")
    m.heading   = m.top.findNode("heading")
    m.current   = m.top.findNode("current")
    m.hint      = m.top.findNode("hint")

    m.heading.color = m.TEXT
    m.heading.text = "Audio & Subtitles"
    m.current.color = m.TEXT_DIM
    m.hint.color = m.HEAD
    ' Single-spaced, because the generous version ran off the end of the
    ' label and the last word rendered as "Bac...". The panel's inner column
    ' is 488px and this is what fits in it at this size.
    m.hint.text = "Up/Down move   OK select   Back close"
end sub

' A language name, not a code.
'
' contracts/subtitles: "Never guess a language label. Use the manifest's
' lang, and show the language, not the filename." The code IS the manifest's
' - this only renders it in words, and anything unrecognised is shown as the
' code itself rather than as a guess.
function languageName(code as string) as string
    if code = invalid or code = "" then return "Unknown"
    key = LCase(code)
    ' Region suffixes (en-GB) name the same language.
    dash = Instr(1, key, "-")
    if dash > 1 then key = Left(key, dash - 1)

    names = {
        en: "English", es: "Spanish",    fr: "French"
        de: "German",  it: "Italian",    pt: "Portuguese"
        nl: "Dutch",   sv: "Swedish",    no: "Norwegian"
        da: "Danish",  fi: "Finnish",    pl: "Polish"
        ru: "Russian", ja: "Japanese",   ko: "Korean"
        zh: "Chinese", ar: "Arabic",     hi: "Hindi"
        tr: "Turkish", cs: "Czech",      el: "Greek"
    }
    hit = names[key]
    if hit <> invalid then return hit
    return UCase(code)
end function

sub onOpen()
    if m.top.open
        m.top.visible = true
        ' Focus the first selectable row every time the panel opens, so the
        ' starting point is never wherever it was left last time.
        m.focus = firstSelectable()
        paint()
        m.top.setFocus(true)
    else
        m.top.visible = false
    end if
end sub

' Build the rows: a header per section, then its options.
sub onTracks()
    for each r in m.rows
        m.panelRows.removeChild(r.bg)
        m.panelRows.removeChild(r.bar)
        m.panelRows.removeChild(r.node)
    end for
    m.rows = []
    ' Rows advance by their OWN height - a section heading is shorter than an
    ' option - so the cursor is carried rather than computed from the index.
    m.nextY = 0

    audio = m.top.audioTracks
    text = m.top.textTracks

    if audio <> invalid and audio.Count() > 0
        addRow("head", 0, "AUDIO")
        for i = 0 to audio.Count() - 1
            addRow("audio", i, languageName(audio[i].language))
        end for
    end if

    if text <> invalid and text.Count() > 0
        ' A gap before the second section, so the two lists read as two
        ' lists rather than one long one with a word in the middle.
        m.nextY = m.nextY + 18
        addRow("head", 0, "SUBTITLES")
        ' Off is a selectable state, not the absence of one.
        ' contracts/subtitles.
        addRow("text", -1, "Off")
        for i = 0 to text.Count() - 1
            addRow("text", i, languageName(text[i].language))
        end for
    end if

    if m.rows.Count() = 0
        m.heading.text = "No selectable tracks"
    else
        m.heading.text = "Audio & Subtitles"
    end if

    if m.focus < 0 then m.focus = firstSelectable()
    paint()
end sub

sub addRow(kind as string, idx as integer, label as string)
    rowY = m.ROW_Y + m.nextY

    ' Three nodes per row: the focus wash, the leading bar, and the label.
    ' A solid filled block for the focused row - the first attempt - read as
    ' a button rather than a cursor, so a list of six looked like six buttons
    ' with one pressed.
    bg = m.panelRows.CreateChild("Rectangle")
    bg.width = m.ROW_W + 56
    bg.height = m.ROW_H - 6
    bg.translation = [m.PANEL_X + 28, rowY - 2]
    bg.color = m.ON_BG
    bg.visible = false

    bar = m.panelRows.CreateChild("Rectangle")
    bar.width = 5
    bar.height = m.ROW_H - 18
    bar.translation = [m.PANEL_X + 28, rowY + 6]
    bar.visible = false

    node = m.panelRows.CreateChild("Label")
    node.width = m.ROW_W
    node.height = m.ROW_H
    font = CreateObject("roSGNode", "Font")
    font.uri = "font:MediumSystemFont"
    if kind = "head"
        font.size = 22
        node.color = m.HEAD
        node.translation = [m.ROW_X, rowY + 14]
        m.nextY = m.nextY + m.HEAD_H
    else
        font.size = 31
        node.color = m.TEXT
        ' Indented past the accent bar so the bar never crowds the text.
        node.translation = [m.ROW_X + 26, rowY]
        m.nextY = m.nextY + m.ROW_H
    end if
    node.font = font

    m.rows.Push({ kind: kind, index: idx, label: label, node: node, bg: bg, bar: bar })
end sub

' Labels, the selected marker and the focus cursor.
'
' Two different states shown two different ways, because they are usually on
' different rows: AMBER = the track that is playing; WASH plus PINK bar =
' where the cursor is. One colour for both made it impossible to tell what
' was selected while moving around.
sub paint()
    for i = 0 to m.rows.Count() - 1
        r = m.rows[i]
        r.node.text = r.label
        if r.kind = "head"
            r.bg.visible = false
            r.bar.visible = false
        else
            selected = false
            if r.kind = "audio" and r.index = m.top.audioIndex then selected = true
            if r.kind = "text" and r.index = m.top.textIndex then selected = true
            focused = (i = m.focus)

            r.bg.visible = focused
            if focused
                r.bar.color = m.ACCENT
                r.bar.visible = true
            else if selected
                r.bar.color = m.SEL_BAR
                r.bar.visible = true
            else
                r.bar.visible = false
            end if

            ' The playing track stays identifiable under the cursor: it is
            ' the only row drawn in amber.
            if selected
                r.node.color = m.SEL_BAR
            else if focused
                r.node.color = m.TEXT
            else
                r.node.color = m.TEXT_DIM
            end if
        end if
    end for
    paintCurrent()
end sub

' The summary under the heading, so the panel answers "what am I listening
' to" without anybody scrolling to hunt for the marker.
sub paintCurrent()
    audio = m.top.audioTracks
    text = m.top.textTracks

    aName = "-"
    if audio <> invalid and m.top.audioIndex >= 0 and m.top.audioIndex < audio.Count()
        aName = languageName(audio[m.top.audioIndex].language)
    end if

    tName = "Off"
    if text <> invalid and m.top.textIndex >= 0 and m.top.textIndex < text.Count()
        tName = languageName(text[m.top.textIndex].language)
    end if

    m.current.text = "Audio  " + aName + "        Subtitles  " + tName
end sub

function firstSelectable() as integer
    for i = 0 to m.rows.Count() - 1
        if m.rows[i].kind <> "head" then return i
    end for
    return -1
end function

' Move the focus, skipping headers. Stops at the ends rather than wrapping:
' a list that wraps makes it impossible to tell you have reached the bottom
' without reading it.
' `step` is a RESERVED WORD (`for i = 0 to n step 2`), so the parameter is
' `by`. Third reserved-word collision in this port today, after `to` and
' `from` - the compiler names neither the word nor the cause, only the line.
sub moveFocus(by as integer)
    if m.rows.Count() = 0 then return
    i = m.focus
    while true
        i = i + by
        if i < 0 or i >= m.rows.Count() then return
        if m.rows[i].kind <> "head"
            m.focus = i
            paint()
            return
        end if
    end while
end sub

' Total, by design: every key is answered while the panel is open.
function onKeyEvent(key as string, press as boolean) as boolean
    if not press then return true
    print "KissRoku: key: " + key + "  surface=menu"

    if key = "up"
        moveFocus(-1)
        return true
    end if
    if key = "down"
        moveFocus(1)
        return true
    end if
    if key = "OK"
        if m.focus >= 0 and m.focus < m.rows.Count()
            r = m.rows[m.focus]
            if r.kind <> "head"
                ' The panel asks; the scene acts. Nothing here touches the
                ' Video node, so there is one place a track is selected.
                m.top.selection = { kind: r.kind, index: r.index }
            end if
        end if
        return true
    end if
    if key = "back" or key = "options"
        m.top.open = false
        return true
    end if

    ' Everything else is swallowed. Letting an unhandled key through would
    ' seek or pause the player underneath a menu that is on screen.
    return true
end function
