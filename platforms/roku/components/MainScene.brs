' The scene: mint, then hand the stream to Roku's Video node.
'
' The Video node is the whole reason this port is small. It parses DASH
' itself, handles the multi-period stitch, and does Widevine through
' drmParams — so there is no loader here, no SourceBuffer, no timestampOffset
' arithmetic and no gap jumping. Everything this repo had to learn the hard
' way on MSE is somebody else's problem on this stack.
'
' Which makes it the sharpest test of contracts/: if the same stitched title
' plays here with none of that code, then the contracts were describing the
' STREAM correctly rather than describing the web client's habits.
'
' Two BrightScript notes, both learned by getting them wrong:
'   - there is NO line-continuation character. `_` is Visual Basic, and the
'     compiler reports it as a plain syntax error with no hint.
'   - do not chain a method onto a builtin's result: Str(n).Trim() raises
'     "Builtin function call expected". Assign first. num() below does that
'     once so nothing else has to think about it.
'   - BUILTIN NAMES COLLIDE SILENTLY, and the message never names the
'     culprit. `pos` is Pos(), the print cursor, and using it as a variable
'     gives "Builtin function call expected" on every line that mentions
'     it. `log` is Log(), the natural logarithm, and defining a sub with
'     that name gives a runtime "Type Mismatch" pointing at the call site.
'     Hence playPos and say(). Three of these cost a deploy each.

sub init()
    m.video = m.top.findNode("video")
    m.status = m.top.findNode("status")
    m.video.observeField("state", "onState")
    m.video.observeField("position", "onPosition")

    m.lastBeat = 0
    m.lastPos = -1
    m.currentAd = -1
    m.breaks = []

    m.library = m.top.findNode("library")
    m.library.observeField("itemSelected", "onPick")

    m.items = loadCatalogue()
    titles = CreateObject("roArray", m.items.Count(), true)
    for i = 0 to m.items.Count() - 1
        titles.Push(m.items[i].title)
    end for
    m.library.content = listContent(titles)

    showLibrary()
    say("status: ready — " + num(m.items.Count()) + " item(s). OTNet first.")
end sub

' The shared catalogue, read from the same demo-items.json every other
' client reads. An item this stack cannot play is not offered: the Video
' node here is pointed at DASH, so an HLS entry is absent rather than
' offered and failing. contracts/demo-layout.
function loadCatalogue() as object
    out = []
    raw = ReadAsciiFile("pkg:/demo-items.json")
    if raw = "" then return out
    doc = ParseJson(raw)
    if doc = invalid or doc.items = invalid then return out

    byId = {}
    sraw = ReadAsciiFile("pkg:/streams.json")
    if sraw <> ""
        sdoc = ParseJson(sraw)
        if sdoc <> invalid and sdoc.streams <> invalid
            for each st in sdoc.streams
                byId[st.id] = st
            end for
        end if
    end if

    for each it in doc.items
        if it.title <> invalid
        if it.source = "otnet"
            out.Push({ title: it.title, otnet: true, contentId: it.contentId, url: invalid })
        else
            st = byId[it.streamId]
            if st <> invalid and st.type = "dash"
                out.Push({ title: it.title, otnet: false, contentId: invalid, url: st.url })
            end if
        end if
        end if
    end for
    return out
end function

function listContent(titles as object) as object
    root = CreateObject("roSGNode", "ContentNode")
    for each t in titles
        row = root.CreateChild("ContentNode")
        row.title = t
    end for
    return root
end function

sub showLibrary()
    m.library.visible = true
    m.video.visible = false
    m.library.setFocus(true)
end sub

sub showPlayer()
    m.library.visible = false
    m.video.visible = true
    m.video.setFocus(true)
end sub

' Nothing plays until a row is chosen.
sub onPick()
    i = m.library.itemSelected
    if i < 0 or i >= m.items.Count() then return
    item = m.items[i]
    showPlayer()

    if item.otnet <> true
        say("status: " + item.title)
        KissPlayer_load(m.video, KissPlayer_content(item.url, item.title, invalid))
        return
    end if

    say("status: minting OTNet session…")
    m.mint = CreateObject("roSGNode", "MintTask")
    if item.contentId <> invalid then m.mint.contentId = item.contentId
    m.mint.observeField("result", "onMint")
    m.mint.control = "RUN"
end sub

sub onMint()
    r = m.mint.result
    if r = invalid then return

    if r.ok <> true
        say("status: mint failed: " + r.error)
        return
    end if

    ' The mint decides the protocol. Obeyed, not assumed.
    if r.protocol <> invalid and r.protocol <> "dash"
        say("status: the mint chose " + r.protocol + ", and this client only plays DASH")
        return
    end if

    m.breaks = r.breaks
    title = r.title
    if title = invalid then title = "OTNet"
    kind = "clear"
    if r.encrypted then kind = "encrypted"
    say("status: " + title + " — " + num(m.breaks.Count()) + " ad break(s), " + kind)

    total = num(m.breaks.Count())
    for i = 0 to m.breaks.Count() - 1
        b = m.breaks[i]
        line = "ad break " + num(i + 1) + "/" + total + ": " + b.type
        line = line + " at " + num(Int(b.startTime)) + "s"
        line = line + " for " + num(Int(b.duration)) + "s"
        say(line)
    end for

    licence = invalid
    if r.encrypted
        if r.licenceUrl = invalid
            say("status: encrypted but the mint returned no session token")
            return
        end if
        say("play: DRM requesting widevine")
        licence = r.licenceUrl
    end if

    ' Playback is the player's. This scene supplies a url and a licence
    ' endpoint and owns the surface; it does not build a ContentNode or
    ' decide a key system. src/roku/KissPlayer.brs.
    KissPlayer_load(m.video, KissPlayer_content(r.url, title, licence))
end sub

sub onState()
    s = m.video.state
    say("play: state " + s)

    if s = "playing"
        if m.video.duration > 0
            say("play: ready, duration " + num(Int(m.video.duration)) + "s")
        end if
    else if s = "error"
        ' errorMsg is the useful half and carries nothing secret.
        msg = m.video.errorMsg
        if msg = invalid then msg = "(no message)"
        say("play: FAIL " + num(m.video.errorCode) + " — " + msg)
    end if
end sub

sub onPosition()
    playPos = m.video.position

    ' The same heartbeat every other client emits, in the same shape, so a
    ' frozen clock looks identical whichever stack produced it.
    if playPos - m.lastBeat >= 10 or m.lastPos < 0
        moved = "first"
        if m.lastPos >= 0 then moved = num(playPos - m.lastPos) + "s"
        line = "beat t=" + num(playPos) + " moved=" + moved
        line = line + " state=" + m.video.state
        say(line)
        m.lastBeat = playPos
        m.lastPos = playPos
    end if

    ' Ad break events, the thing a real player must emit. Stood in for by a
    ' log line here, exactly as in the web demo.
    hit = -1
    for i = 0 to m.breaks.Count() - 1
        b = m.breaks[i]
        if playPos >= b.startTime and playPos < b.startTime + b.duration then hit = i
    end for

    if hit <> m.currentAd
        if m.currentAd >= 0
            say("ad break ended (" + m.breaks[m.currentAd].type + ")")
        end if
        if hit >= 0
            b = m.breaks[hit]
            line = "ad break started: " + b.type + " " + num(hit + 1)
            line = line + "/" + num(m.breaks.Count())
            line = line + " at " + num(Int(b.startTime)) + "s"
            line = line + " for " + num(Int(b.duration)) + "s"
            say(line)
        end if
        m.currentAd = hit
    end if
end sub

' Str() pads numbers with a leading space and its result cannot be chained,
' so the trim happens here once.
function num(v as dynamic) as string
    s = Str(v)
    return s.Trim()
end function

sub say(line as string)
    ' The debug console on port 8085 is the only console a sideloaded
    ' channel has. Prefixed so the output can be filtered.
    print "KissRoku: " + line
    ' Status also goes on screen. Somebody watching the television should
    ' not have to telnet to the box to find out what it is doing.
    if m.status <> invalid and Left(line, 7) = "status:"
        m.status.text = Mid(line, 9)
    end if
end sub

' Back exits the channel.
'
' Without this the Video node keeps focus, swallows Back, and the only way
' out is the Home button - which is how this looked like a wedged Roku
' rather than a channel with no exit handling.
function onKeyEvent(key as string, press as boolean) as boolean
    if press and key = "back"
        ' Back closes the player and stops it, rather than leaving audio
        ' behind a list with nothing on screen to pause it. Only when the
        ' player is up; from the list, back still closes the channel.
        if m.video <> invalid and m.video.visible = true
            KissPlayer_stop(m.video)
            showLibrary()
            say("status: pick a stream")
            return true
        end if
    end if
    if press and key = "home"
        if m.video <> invalid then m.video.control = "stop"
    end if
    return false      ' false lets Roku close the channel
end function
