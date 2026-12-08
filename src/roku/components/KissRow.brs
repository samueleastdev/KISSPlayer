' One row of the library list. See KissRow.xml.

sub init()
    m.ground = m.top.findNode("ground")
    m.edge   = m.top.findNode("edge")
    m.title  = m.top.findNode("title")
    m.sub    = m.top.findNode("sub")
    m.title.color = "0xEDF1F5FF"
    m.sub.color   = "0x8A94A0FF"
end sub

sub onContent()
    c = m.top.itemContent
    if c = invalid then return
    m.title.text = c.title
    ' A row with nothing to say in its second line says nothing, rather than
    ' leaving an empty line the eye still has to account for.
    if c.description <> invalid and c.description <> ""
        m.sub.text = c.description
        m.sub.visible = true
    else
        m.sub.text = ""
        m.sub.visible = false
    end if
end sub

' Focus, drawn as a lighter ground and a bar down the leading edge. The
' MarkupList animates focusPercent from 0 to 1, so a half-focused row during
' a scroll is a real state and is drawn as one.
sub onFocus()
    f = m.top.focusPercent
    if f > 0.5
        m.ground.color = "0x1E2630FF"
        m.edge.visible = true
    else
        m.ground.color = "0x141A20FF"
        m.edge.visible = false
    end if
end sub
