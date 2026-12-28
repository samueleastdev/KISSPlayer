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
    m.controls = m.top.findNode("controls")
    m.video.observeField("state", "onState")
    m.video.observeField("position", "onPosition")
    ' The meta line says who chose the rendition, which on this stack is
    ' always Roku - it owns the ABR. contracts/demo-layout.
    m.video.observeField("streamInfo", "onStreamInfo")
    ' Text tracks appear once the manifest is parsed, not when play is
    ' called, so they are observed rather than read after load.
    m.video.observeField("availableSubtitleTracks", "onTextTracks")
    m.video.observeField("availableAudioTracks", "onAudioTracks")
    m.textTracks = []
    m.audioTracks = []
    m.subIndex = -1
    m.audioIndex = 0

    ' THE VIEWER'S CAPTION SETTING LIVES ABOVE THE APP ON THIS PLATFORM.
    ' Measured on a Roku Express 4K, Roku OS 16.0.4: with the box set to
    ' captions On, cues were drawn over the picture while this channel's own
    ' label said "Subtitles: off" - the platform renders them whatever the
    ' app thinks, and Roku expects an app to respect the setting rather than
    ' fight it. So it is read once and honoured: captions On means the first
    ' track is selected at discovery, and if the viewer then turns them off
    ' in here the label says that the TV still has them on rather than
    ' claiming a silence it cannot deliver.
    dev = CreateObject("roDeviceInfo")
    m.captionsMode = dev.GetCaptionsMode()
    m.captionsHonoured = false
    ' Which language to honour it WITH. The first track in the manifest is an
    ' arbitrary answer - on this title it is German - so the box's own locale
    ' decides, and the first track is only the fallback.
    loc = dev.GetCurrentLocale()
    m.prefLang = "en"
    if loc <> invalid and Len(loc) >= 2 then m.prefLang = LCase(Left(loc, 2))

    m.menu = m.top.findNode("menu")
    m.menu.observeField("selection", "onMenuPick")
    m.menu.observeField("open", "onMenuOpen")

    m.lastBeat = 0
    m.lastPos = -1
    m.currentAd = -1
    m.breaks = []

    m.library = m.top.findNode("library")
    m.library.observeField("itemSelected", "onPick")

    ' Scrub thumbnails. The task does the ranged reads; the conversion from
    ' playhead to source time happens here, before every lookup, because
    ' that is the whole of contracts/thumbnail-scrubbing.
    m.bifUrl = invalid
    m.bif = CreateObject("roSGNode", "KissBifTask")
    m.bif.observeField("result", "onBif")
    m.scrubTimer = m.top.findNode("scrubTimer")
    m.scrubTimer.observeField("fire", "onScrubDone")

    ' Where a run of seek presses is heading. -1 means "not seeking", and
    ' while it is set it - NOT video.position - is what the next press adds
    ' to. During a reload the Video node reports position 0, so basing a
    ' second press on it threw the viewer back to the start of the
    ' programme: press right then left and you were at 0:00.
    m.pendingSeek = -1
    m.seekTimer = m.top.findNode("seekTimer")
    m.seekTimer.observeField("fire", "onSeekFire")

    ' The chrome comes down on a timer and any key brings it back.
    m.chromeTimer = m.top.findNode("chromeTimer")
    m.chromeTimer.observeField("fire", "onChromeFade")

    ' Chapters, from the OTNet metadata sidecar.
    m.meta = CreateObject("roSGNode", "KissMetaTask")
    m.meta.observeField("result", "onChapters")

    m.items = loadCatalogue()
    m.library.content = listContent(m.items)

    showLibrary()
    say("status: ready — " + num(m.items.Count()) + " item(s). OTNet first.")
    say("play: captions mode at the TV is " + m.captionsMode)
    ' The contract's conversion cases, on the device. ./build.sh conformance
    ' cannot run BrightScript, so the port is checked here rather than
    ' trusted - and a failure is printed in the same console column as
    ' everything else. contracts/thumbnail-scrubbing.
    say(KissTimeBase_conformance())
    ' And the badge's wording, for the same reason: node and a JDK gate the
    ' JavaScript and Java ports on a developer's machine, and BrightScript
    ' has no runner there. contracts/demo-layout.
    say(KissAdBadge_conformance())

    ' If the harness flag arrived before init(), act on it now.
    if m.top.autoPlay >= 0 then onAutoPlay()
end sub

' The harness flag. Set before the scene is shown, so init() has not
' necessarily run when it arrives - hence the guard rather than assuming the
' catalogue is loaded.
sub onAutoPlay()
    idx = m.top.autoPlay
    if idx < 0 then return
    if m.items = invalid then return
    if idx >= m.items.Count() then return
    say("harness: auto-playing row " + num(idx + 1) + " of " + num(m.items.Count()))
    m.library.itemSelected = idx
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
        ' A client-side-ads item is NOT offered here. Google ships no
        ' client-side IMA SDK for Roku - only IMA DAI, which is server-side
        ' insertion and is the OTNet path above - so this stack would play the
        ' content with no ads at all and call it an ad demo.
        ' contracts/client-side-ads. It was already absent by luck, because
        ' this title's content stream is HLS and the filter below drops HLS;
        ' luck is not a filter.
        if it.source = "csai"
            ' skipped
        else if it.source = "otnet"
            out.Push({ title: it.title, subtitle: it.subtitle, otnet: true, contentId: it.contentId, url: invalid })
        else
            st = byId[it.streamId]
            if st <> invalid and st.type = "dash"
                out.Push({ title: it.title, subtitle: it.subtitle, otnet: false, contentId: invalid, url: st.url })
            end if
        end if
        end if
    end for
    return out
end function

' Title and what the item is for, which is what a row carries on every other
' client. `description` is a ContentNode field already, so the row component
' needs no custom interface to read it.
function listContent(items as object) as object
    root = CreateObject("roSGNode", "ContentNode")
    for each it in items
        row = root.CreateChild("ContentNode")
        row.title = it.title
        if it.subtitle <> invalid then row.description = it.subtitle
    end for
    return root
end function

sub showLibrary()
    m.library.visible = true
    m.video.visible = false
    m.controls.visible = false
    m.status.visible = true
    m.library.setFocus(true)
end sub

sub showPlayer()
    m.library.visible = false
    m.video.visible = true
    m.controls.visible = true
    ' The status line belongs to the LIST. Over the picture it is a second
    ' caption competing with the controls' own title, which is the clutter
    ' the demo contract's single layout exists to avoid.
    m.status.visible = false
    pokeChrome()
    ' Focus goes to the CONTROLS group, not to the scene and not to the
    ' Video node. Three attempts at this, so it is worth stating why:
    '
    '   - the Video node consumes OK and the arrows for its own trick-play
    '   - setFocus on the Scene does NOT take. Focus stayed on the hidden
    '     LabelList, which consumes up/down as list navigation and lets
    '     left/right bubble - so seeking worked while Up and Down "did
    '     nothing", and the viewer was really navigating an invisible list
    '   - a plain Group consumes NOTHING, so every key bubbles from it up to
    '     this scene's onKeyEvent, which is the one place keys are handled
    m.controls.setFocus(true)
end sub

' Bring the chrome up and start the clock on it again.
'
' A television CAN fade its chrome, which the demo contract first said it
' could not: the worry was that chrome which vanished would be unreachable
' with no tap to bring it back. On this stack every key reaches
' onKeyEvent, so any press raises it - and unlike a tap, a key that raises
' it also ACTS, because there is no stray-finger problem on a remote.
sub pokeChrome()
    m.controls.chrome = true
    m.chromeTimer.control = "stop"
    m.chromeTimer.control = "start"
end sub

sub onChromeFade()
    ' Never while the track menu is up: the menu is the chrome at that
    ' moment, and the bar under it going dark mid-choice reads as a crash.
    if m.menu <> invalid and m.menu.open = true
        m.chromeTimer.control = "start"
        return
    end if
    m.controls.chrome = false
end sub

' Nothing plays until a row is chosen.
sub onPick()
    i = m.library.itemSelected
    if i < 0 or i >= m.items.Count() then return
    item = m.items[i]
    showPlayer()

    m.bifUrl = invalid
    m.controls.scrubUri = ""
    m.controls.chapters = []
    m.textTracks = []
    m.audioTracks = []
    m.subIndex = -1
    m.audioIndex = 0
    m.captionsHonoured = false
    m.pendingSeek = -1
    m.controls.subsLabel = ""

    ' THE TITLE IS THE ROW'S, not the mint's. A list saying "KISSPlayer SSAI
    ' Demo Video" opening a player saying "KISSPlayer Demo Video" reads as
    ' having played the wrong thing - it was reported as exactly that on the
    ' ExoPlayer client. The server's own title is evidence and stays in the
    ' log. contracts/demo-layout.
    m.controls.titleText = item.title
    ' And a CATALOGUE item set no title or meta at all, so a clear stream
    ' played under whatever the last OTNet title happened to be.
    m.metaPrefix = invalid
    m.controls.metaText = ""
    m.controls.adBreaks = []

    if item.otnet <> true
        say("status: " + item.title)
        m.metaPrefix = "clear · no ads"
        m.controls.metaText = m.metaPrefix + " · rendition chosen by Roku"
        m.content = KissPlayer_content(item.url, item.title, invalid)
        KissPlayer_load(m.video, m.content)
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

    ' The controls draw the blocks the stream is really made of, so they get
    ' the breaks and nothing else needs to know how the bar is shaped.
    ' Held so the bitrate can be folded in when Roku reports it, rather than
    ' replacing what the stream is with what its bitrate is.
    m.metaPrefix = kind + " · " + num(m.breaks.Count()) + " ad break(s)"
    m.controls.metaText = m.metaPrefix + " · rendition chosen by Roku"
    m.controls.adBreaks = m.breaks

    ' "Never assume a BIF exists." A seek bar with no previews is fine; one
    ' that errors is not. Said out loud so a missing preview is explained
    ' rather than looking broken.
    m.bifUrl = r.bifUrl
    if m.bifUrl = invalid or m.bifUrl = ""
        say("status: no BIF for this title, so no scrub previews")
    else
        m.bif.bifUrl = m.bifUrl
        say("play: BIF available, previews on")
    end if

    if r.metadataUrl <> invalid and r.metadataUrl <> ""
        m.meta.metadataUrl = r.metadataUrl
        m.meta.control = "RUN"
    end if

    ' Playback is the player's. This scene supplies a url and a licence
    ' endpoint and owns the surface; it does not build a ContentNode or
    ' decide a key system. src/roku/KissPlayer.brs.
    m.content = KissPlayer_content(r.url, title, licence)
    KissPlayer_load(m.video, m.content)
end sub

sub onState()
    s = m.video.state
    say("play: state " + s)

    ' A REBUFFER, NOT A STARTUP BUFFER. Every stream buffers before its first
    ' frame; that is not a stall. Counting it only once something has played is
    ' the same rule the Media3 listener applies, written here independently
    ' because the two frameworks report state differently and the RULE is what
    ' they share. contracts/device-profile.
    if s = "buffering" and m.kissHasPlayed = true
        if m.kissStalls = invalid then m.kissStalls = 0
        m.kissStalls = m.kissStalls + 1
    end if
    if s = "playing" then m.kissHasPlayed = true

    if s = "playing"
        if m.video.duration > 0
            say("play: ready, duration " + num(Int(m.video.duration)) + "s")
            ' The bar cannot be laid out until the duration is known, and on
            ' this stack that is not until the first frame. Setting it here
            ' rather than at mint time is why the blocks appear with the
            ' picture instead of a moment before it.
            m.controls.totalDur = m.video.duration
        end if
    end if

    m.controls.playing = (s = "playing")

    if s = "error"
        ' errorMsg is the useful half and carries nothing secret.
        msg = m.video.errorMsg
        if msg = invalid then msg = "(no message)"
        say("play: FAIL " + num(m.video.errorCode) + " — " + msg)
    end if
end sub

' FOLD WHAT THIS SESSION OBSERVED AND KEEP IT.
'
' One event, because there is nothing per-rendition to split it by: the Video
' node reports measuredBitrate once and names no rendition. The decode fields
' stay zero and the fold discards the decode observation for want of a
' denominator - by the same rule that discards one on Apple when the frame rate
' is unknown, so the omission is enforced rather than remembered.
sub kissRememberWhatWeLearned()
    observed = 0
    if m.kissObservedBitrate <> invalid then observed = m.kissObservedBitrate
    stalls = 0
    if m.kissStalls <> invalid then stalls = m.kissStalls
    if observed <= 0 and stalls <= 0 then return

    platform = KissProfileStorePlatform()
    before = KissProfileStoreLoad(platform)
    events = [{
        durationWatched: 0
        numberOfStalls: stalls
        numberOfDroppedVideoFrames: 0
        indicatedBitrate: 0
        observedBitrate: observed
        frameRate: 0
        height: 0
    }]
    after = KissProfileObserveLearn(before, events, 0, 0, platform)
    if after = invalid then return
    KissProfileStoreSave(after, platform)

    ' Said out loud, because a channel that quietly remembers something about a
    ' television is the least debuggable thing it could do.
    facts = KissProfileFacts(after, platform, invalid)
    line = "device: learned from this session"
    if facts.stalls > 0 then line = line + "; " + num(facts.stalls) + " stall(s) remembered"
    if facts.startupBps > 0
        line = line + "; startup estimate " + num(Int(facts.startupBps / 1000)) + "kbps from "
        line = line + num(facts.sessions) + " session(s)"
    end if
    say(line)
end sub

sub onPosition()
    playPos = m.video.position

    ' While a seek is pending the controls already read the target, so the
    ' stream's own position must not overwrite it - otherwise the bar snaps
    ' back to the old place for the length of the reload.
    if m.pendingSeek >= 0
        gap = playPos - m.pendingSeek
        if gap < 0 then gap = -gap
        if gap <= 3 and playPos > 0
            m.pendingSeek = -1          ' arrived
        else
            return
        end if
    end if

    ' Every tick goes to the controls. The bar, the clocks and the badge
    ' countdown are all downstream of this one field.
    m.controls.playPos = playPos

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
    '
    ' The lookup is the ported one rather than a loop written again here:
    ' "which break am I in" is part of the shared time-base definition, and
    ' two copies of it is how the answer starts differing between the badge
    ' and the events. contracts/thumbnail-scrubbing.
    hit = KissTimeBase_adAt(playPos, m.breaks)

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

' Text tracks, as they are discovered.
'
' Logged with their languages and counted, because contracts/subtitles turns
' on two things no manifest reading can settle: whether the cues land at the
' right time across a splice, and whether a track SURVIVES an ad period
' whose payload is an empty VTT. A count that drops at a break is the bug
' the contract calls "the subtitle menu flickering mid-ad".
sub onTextTracks()
    found = KissPlayer_textTracks(m.video)

    ' A SEEK ON THIS STACK IS A RELOAD, and a reload re-announces the text
    ' tracks - briefly as an EMPTY list, before the manifest is parsed again.
    ' Taking that at face value wiped the track list, so subtitles died at
    ' the first seek and Up then reported "no subtitles" on a stream carrying
    ' six. An empty announcement is therefore ignored once a real one has
    ' been seen; only a new item clears it (onPick).
    if found.Count() = 0
        if m.textTracks.Count() > 0
            say("play: text tracks re-announced empty mid-reload, keeping " + num(m.textTracks.Count()))
            return
        end if
        say("status: this stream carries no subtitles")
        m.controls.subsLabel = ""
        return
    end if

    m.textTracks = found
    m.menu.textTracks = m.textTracks

    ' The TV's own setting, honoured once per item, in the box's language.
    if m.subIndex < 0 and m.captionsHonoured = false and m.captionsMode <> "Off"
        m.captionsHonoured = true
        m.subIndex = 0
        for i = 0 to m.textTracks.Count() - 1
            lang = LCase(m.textTracks[i].language)
            if Left(lang, 2) = m.prefLang then m.subIndex = i
        end for
        say("status: captions are On at the TV, so " + m.textTracks[m.subIndex].language + " is selected")
    end if

    langs = ""
    for each t in m.textTracks
        if langs <> "" then langs = langs + ", "
        langs = langs + t.language
    end for
    say("play: " + num(m.textTracks.Count()) + " text track(s): " + langs)

    ' Selection must survive a period boundary. The tracks are rediscovered
    ' at every period on this stack, so a re-announcement is NOT a reason to
    ' reset the viewer's choice - it is re-applied instead.
    if m.subIndex >= 0 and m.subIndex < m.textTracks.Count()
        KissPlayer_selectText(m.video, m.textTracks, m.subIndex)
        m.controls.subsLabel = "Subtitles: " + m.textTracks[m.subIndex].language
    else
        m.controls.subsLabel = subsOffLabel()
    end if
end sub

' What "off" honestly reads as, which depends on the box and not on us.
function subsOffLabel() as string
    if m.captionsMode <> invalid and m.captionsMode <> "Off"
        return "Subtitles: off here, On at the TV"
    end if
    return "Subtitles: off"
end function

' Audio renditions, discovered the same way as text tracks and with the same
' reload guard: a reload re-announces them empty before the manifest is
' parsed again.
sub onAudioTracks()
    found = KissPlayer_audioTracks(m.video)
    if found.Count() = 0
        if m.audioTracks.Count() > 0 then return
        return
    end if
    m.audioTracks = found

    ' Re-applied, not just remembered. A seek on this stack is a reload, and
    ' a reload re-runs the framework's automatic selection - which picks the
    ' manifest default, not the viewer's language. Without this, choosing
    ' Spanish and then seeking puts you back in English.
    ' parity.json audio.select, and the same rule as playback.stableSelection.
    if m.audioIndex > 0 and m.audioIndex < m.audioTracks.Count()
        KissPlayer_selectAudio(m.video, m.audioTracks, m.audioIndex)
        say("play: re-applied audio " + m.audioTracks[m.audioIndex].language + " after reload")
    end if

    langs = ""
    for each t in m.audioTracks
        if langs <> "" then langs = langs + ", "
        langs = langs + t.language
    end for
    say("play: " + num(m.audioTracks.Count()) + " audio track(s): " + langs)
    m.menu.audioTracks = m.audioTracks
    m.menu.audioIndex = m.audioIndex
end sub

sub openMenu()
    if m.audioTracks.Count() = 0 and m.textTracks.Count() = 0
        say("status: this stream offers no audio or subtitle choices")
        return
    end if
    m.menu.audioTracks = m.audioTracks
    m.menu.textTracks = m.textTracks
    m.menu.audioIndex = m.audioIndex
    m.menu.textIndex = m.subIndex
    m.menu.open = true
    pokeChrome()
    say("status: tracks menu open")
end sub

' Focus has to come BACK when the menu closes, or the player keeps the menu's
' key model and the transport stays dead.
sub onMenuOpen()
    if m.menu.open = false
        ' Back to the controls group, for the same reason as above - the
        ' scene cannot hold focus itself.
        m.controls.setFocus(true)
        pokeChrome()
        say("status: tracks menu closed")
    end if
end sub

' The menu asks, the scene acts. One place selects a track.
sub onMenuPick()
    pick = m.menu.selection
    if pick = invalid or pick.kind = invalid then return

    if pick.kind = "audio"
        m.audioIndex = pick.index
        KissPlayer_selectAudio(m.video, m.audioTracks, m.audioIndex)
        say("status: audio " + m.audioTracks[m.audioIndex].language)
        m.menu.audioIndex = m.audioIndex
        return
    end if

    m.subIndex = pick.index
    KissPlayer_selectText(m.video, m.textTracks, m.subIndex)
    if m.subIndex < 0
        m.controls.subsLabel = subsOffLabel()
        say("status: subtitles off")
    else
        m.controls.subsLabel = "Subtitles: " + m.textTracks[m.subIndex].language
        say("status: subtitles " + m.textTracks[m.subIndex].language)
    end if
    m.menu.textIndex = m.subIndex
end sub

' Move the seek target by `delta`, and show it at once.
'
' The bar, the clock and the scrub frame all move on the KEYPRESS; the stream
' is only reloaded when the presses stop. That is both what a viewer expects
' - a control that does not respond instantly reads as a dropped keypress -
' and what keeps three taps from costing three licence fetches.
sub nudgeSeek(delta as integer)
    base = m.video.position
    if m.pendingSeek >= 0 then base = m.pendingSeek

    target = base + delta
    if target < 0 then target = 0
    if m.video.duration > 0
        ceiling = m.video.duration - 1
        if target > ceiling then target = ceiling
    end if

    m.pendingSeek = target
    ' Immediate feedback: the playhead and the clocks read the target, not
    ' the stream's current position.
    m.controls.playPos = target
    showScrub(target)

    m.seekTimer.control = "stop"
    m.seekTimer.control = "start"
end sub

sub onSeekFire()
    if m.pendingSeek < 0 then return
    if m.content = invalid then return
    say("play: seek to " + num(Int(m.pendingSeek)) + "s")
    KissPlayer_seekTo(m.video, m.content, m.pendingSeek)
end sub

' A preview of where the seek is going.
'
' THE CONVERSION IS THE POINT. A BIF is indexed by SOURCE time and the
' playhead is in stitched time; those are different numbers the moment an ad
' is inserted, and on the demo stitch they differ by 79s immediately and by
' another 79s after every break. Handing the playhead value straight to the
' lookup is correct on every clear asset and wrong on every stitched one.
' contracts/thumbnail-scrubbing.
sub showScrub(target as float)
    if m.bifUrl = invalid or m.bifUrl = "" then return

    srcT = KissTimeBase_stitchedToSource(target, m.breaks)
    if srcT = invalid
        ' Inside an ad break there is no source frame, and showing none is
        ' the correct answer - a frame from the feature here would tell the
        ' viewer the ad is skippable when it is not.
        m.controls.scrubUri = ""
        m.scrubTimer.control = "start"
        return
    end if

    m.controls.scrubAt = target
    m.bif.sourceSecs = srcT
    m.bif.control = "RUN"
    m.scrubTimer.control = "start"
end sub

' Chapter marks arrive in SOURCE time and the bar counts ads, so every one
' is converted on the way in - the opposite direction to a scrub frame.
' Marks derived from the ad breaks and labelled "chapters" would be invented
' data; these come from the stream's own sidecar or there are none.
sub onChapters()
    r = m.meta.result
    if r = invalid or r.chapters = invalid then return

    out = []
    for each ch in r.chapters
        at = KissTimeBase_sourceToStitched(ch.sourceTime, m.breaks)
        if at <> invalid
            out.Push({ title: ch.title, at: at })
        end if
    end for

    m.controls.chapters = out
    if out.Count() = 0
        say("status: this title carries no chapters")
    else
        say("play: " + num(out.Count()) + " chapter(s), converted to stitched time")
    end if
end sub

sub onBif()
    r = m.bif.result
    if r = invalid then return
    if r.ok = true
        m.controls.scrubUri = r.path
    else
        ' A failed frame is a missing preview, never an error on screen.
        m.controls.scrubUri = ""
        say("play: scrub preview unavailable: " + r.error)
    end if
end sub

sub onScrubDone()
    m.controls.scrubUri = ""
end sub

' The rendition, and who picked it - which on this stack is a smaller answer
' than the contract asks for, and the number that was there was wrong.
'
' MEASURED on a Roku Express 4K, Roku OS 16.0.4: streamInfo fires ONCE for
' this title and carries {measuredBitrate: 39634944, streamBitrate: 128000}.
' measuredBitrate agrees with ECP's own bandwidth report to within a few
' KB/s, so it is bits per second and it is THROUGHPUT. streamBitrate is
' 128000 against a 1080p ladder on a 39 Mbit/s link, so it is either the
' audio rendition's rate or a bits-per-second value - and in NEITHER case is
' it "the video rendition in kbps", which is what the meta line claimed when
' it printed "128000 kbps". There is no field here that names the video
' rendition, so none is shown. parity.json records demo.rendition as a
' cannot for this client rather than printing a number that is wrong.
sub onStreamInfo()
    info = m.video.streamInfo
    if info = invalid then return

    ' AND NOW IT IS KEPT, not only printed.
    '
    ' measuredBitrate was read, shown in the meta line and discarded every
    ' run - the same loop contracts/device-profile closed for the memory cliff
    ' on the web, for the access log on Apple and for the analytics listener on
    ' Android. This is the Roku end of it.
    '
    ' THROUGHPUT ONLY. There is no per-rendition field here and no
    ' dropped-frame count, measured on a Roku Express 4K, so a decode ceiling
    ' is not learnable on this stack at all - not deferred, absent. Stalls come
    ' from the playback state below.
    if info.measuredBitrate <> invalid and info.measuredBitrate > 0
        m.kissObservedBitrate = info.measuredBitrate
    end if

    bits = ""
    if info.measuredBitrate <> invalid and info.measuredBitrate > 0
        mbps = Int(info.measuredBitrate / 100000.0 + 0.5) / 10.0
        bits = num(mbps) + " Mbit/s measured · "
    end if
    prefix = ""
    if m.metaPrefix <> invalid then prefix = m.metaPrefix + " · "
    m.controls.metaText = prefix + bits + "rendition chosen by Roku"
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
    ' The transport. Same keys, same amounts, as every other D-pad client:
    ' OK toggles play, left and right seek ten seconds. contracts/demo-layout.
    '
    ' State is pushed to the controls on the PRESS rather than waiting for the
    ' Video node's next state change. On a television a control that does not
    ' respond instantly reads as a dropped keypress, and the state field
    ' arrives a tick late.
    ' Every press is logged WITH the guard state, because "the key arrived"
    ' and "the key arrived and was allowed to act" are different failures and
    ' they look identical otherwise.
    '
    ' A key that does not appear here at all never reached this function: on
    ' the LIST screen the LabelList owns up/down and consumes them, so only
    ' the player screen sees all four directions.
    if press
        surface = "list"
        if m.video <> invalid and m.video.visible = true then surface = "player"
        hasContent = "no"
        if m.content <> invalid then hasContent = "yes"
        say("key: " + key + "  surface=" + surface + " content=" + hasContent + " tracks=" + num(m.textTracks.Count()))
    end if

    if press and m.video <> invalid and m.video.visible = true and m.content <> invalid
        ' Any key raises the chrome, including the one that is about to act.
        pokeChrome()
        if key = "OK" or key = "play"
            KissPlayer_togglePlay(m.video)
            m.controls.playing = (m.video.state <> "playing")
            return true
        end if
        ' The key NAMES, measured on the device rather than guessed - the
        ' guess cost a deploy in each direction. On a Roku Express 4K, Roku
        ' OS 16.0.4, the dedicated transport buttons arrive as "rewind" and
        ' "fastforward"; the short "rev"/"fwd" spellings appear in older
        ' notes and match NOTHING here. Both are accepted because the set
        ' differs across remotes and firmware, and an unmatched key falls
        ' through to the Video node and looks exactly like a dead button.
        '
        ' Whatever the spelling, every one of these does the SAME thing as
        ' the D-pad: one transport, several ways to reach it.
        if key = "left" or key = "rewind" or key = "rev" or key = "replay" or key = "instantreplay"
            nudgeSeek(-10)
            return true
        end if
        if key = "right" or key = "fastforward" or key = "fwd"
            nudgeSeek(10)
            return true
        end if
        ' Up, and the options key, open the track menu. Down does too, so
        ' both vertical presses reach the same place rather than one of them
        ' being dead.
        if key = "up" or key = "down" or key = "options"
            openMenu()
            return true
        end if
    end if

    if press and key = "back"
        ' Back closes the player and stops it, rather than leaving audio
        ' behind a list with nothing on screen to pause it. Only when the
        ' player is up; from the list, back still closes the channel.
        if m.video <> invalid and m.video.visible = true
            kissRememberWhatWeLearned()
            KissPlayer_stop(m.video)
            showLibrary()
            say("status: pick a stream")
            return true
        end if
    end if
    if press and key = "home"
        ' Last chance: Home closes the channel, so anything not written here is
        ' lost. Written before the stop rather than after, because a stopped
        ' Video node reports nothing and the session's figures live on m.
        kissRememberWhatWeLearned()
        if m.video <> invalid then m.video.control = "stop"
    end if
    return false      ' false lets Roku close the channel
end function
