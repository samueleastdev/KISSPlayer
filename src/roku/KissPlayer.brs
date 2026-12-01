' KissPlayer, Roku stack.
'
' One API with a native implementation per playback stack; this is the Roku
' one. Roku is a genuine port rather than a build: BrightScript, no MSE, no
' JavaScript, and its own player node.
'
' A channel calls this. It does not build a ContentNode, decide a key system
' or choose how a stitch is keyed -- those are playback decisions, and
' keeping them here is what stops every client learning them separately.
' See contracts/.

' Build the content node for a stream.
'
' `licenceUrl` invalid plays it clear. The licence url carries the session
' token, so it is set on the node and never printed -- the never-log rule in
' CLAUDE.md applies to every client.
function KissPlayer_content(url as string, title as string, licenceUrl as dynamic) as object
    content = CreateObject("roSGNode", "ContentNode")
    content.url = url
    content.streamFormat = "dash"
    content.title = title

    if licenceUrl <> invalid
        ' Widevine, one licence server, and no per-period re-keying. The
        ' whole stitch declares one key id; asking a CDM to re-key at each
        ' period is what froze a 2017 Samsung for thirty seconds.
        ' contracts/playback-negotiation.
        content.drmParams = { keySystem: "Widevine", licenseServerURL: licenceUrl }
    end if

    return content
end function

' Start playback of a content node on a Video node.
sub KissPlayer_load(video as object, content as object)
    ' Two separate switches, and conflating them cost a deploy.
    '
    ' enableTrickPlay gates SEEK ITSELF, not just the bar. Turning it off to
    ' hide Roku's built-in bar also made `video.seek` do nothing, so the
    ' D-pad appeared dead while the arrows still reached the Video node and
    ' paused playback. It stays ON.
    '
    ' enableUI is the one that hides Roku's own on-screen furniture - its
    ' plain trick-play bar and buffering indicator. That bar has no notion of
    ' a period, which is the wrong picture for a stitched stream
    ' (contracts/demo-layout wants one block per period), and two bars is
    ' worse than either. KissControls draws the real one.
    video.enableTrickPlay = true
    video.enableUI = false
    video.content = content
    video.control = "play"
end sub

sub KissPlayer_togglePlay(video as object)
    if video.state = "playing"
        video.control = "pause"
    else
        video.control = "resume"
    end if
end sub

' Text tracks, as the Video node reports them.
'
' Roku parses the text AdaptationSets itself, and on this stack that is the
' RIGHT answer rather than the lazy one. contracts/subtitles: the server
' emits cues already at stitched-playhead time, so a client must apply NO
' period shift - and a framework that applies none is correct by doing
' nothing. (Contrast the BIF, where the platform's own feature is wrong
' because it indexes by the playhead. Opposite rules, opposite conclusions.)
'
' Whether Roku re-anchors cues across a splice is a measurement, not an
' assumption - see the language and cue logging in the channel.
function KissPlayer_textTracks(video as object) as object
    out = []
    tracks = video.availableSubtitleTracks
    if tracks = invalid then return out
    for each t in tracks
        if t <> invalid and t.TrackName <> invalid
            lang = t.Language
            if lang = invalid or lang = "" then lang = t.Description
            if lang = invalid or lang = "" then lang = "unknown"
            out.Push({ name: t.TrackName, language: lang })
        end if
    end for
    return out
end function

' Audio renditions, as the Video node reports them.
'
' Roku names the field `availableAudioTracks` and keys selection on `Track`.
' Language first in the label because that is what a viewer is choosing;
' the codec name is not a choice anyone makes.
function KissPlayer_audioTracks(video as object) as object
    out = []
    tracks = video.availableAudioTracks
    if tracks = invalid then return out
    for each t in tracks
        if t <> invalid and t.Track <> invalid
            lang = t.Language
            if lang = invalid or lang = "" then lang = t.Name
            if lang = invalid or lang = "" then lang = "unknown"
            out.Push({ name: t.Track, language: lang })
        end if
    end for
    return out
end function

sub KissPlayer_selectAudio(video as object, tracks as object, idx as integer)
    if idx < 0 or tracks = invalid or idx >= tracks.Count() then return
    video.audioTrack = tracks[idx].name
end sub

' Select a text track by index, or -1 for off.
'
' "Off is a state, not the absence of one." globalCaptionMode is what makes
' the choice the CHANNEL'S rather than the television's: left alone, Roku
' honours the device-wide captions setting and a viewer who has captions off
' system-wide can never turn them on here.
sub KissPlayer_selectText(video as object, tracks as object, idx as integer)
    if idx < 0 or tracks = invalid or idx >= tracks.Count()
        video.globalCaptionMode = "Off"
        video.subtitleTrack = ""
        return
    end if
    video.globalCaptionMode = "On"
    video.subtitleTrack = tracks[idx].name
end sub

' Seek by reloading at a start position, clamped at both ends.
'
' MEASURED, Roku Express 4K / Roku OS 16.0.4, 2026-12-01: `video.seek` on the
' OTNet DASH stitch fails every time -
'
'   play: seek 29s -> 39s
'   play: state error
'   play: FAIL -5 - no valid bitrates
'   play: state finished
'
' - and takes the stream down with it. It is NOT the multi-period transition:
' the same stream plays straight through the 79s preroll boundary untouched,
' with the ad-break event firing on time, so the period handling is sound and
' the seek is not.
'
' So on this stack a seek is a reload at `PlayStart`. The content node keeps
' its drmParams, so the licence is re-acquired as part of it. The cost is a
' re-buffer the viewer sees, which is why the channel coalesces a run of
' presses into one of these rather than one per keypress.
'
' Clamped at the top as well as at zero: a target past the end lands in the
' postroll's tail, where the Video node reports `finished` and the channel
' looks like it crashed at a seek.
sub KissPlayer_seekTo(video as object, content as object, target as float)
    want = target
    if want < 0 then want = 0
    if video.duration > 0
        ceiling = video.duration - 1
        if want > ceiling then want = ceiling
    end if

    video.control = "stop"
    content.PlayStart = Int(want)
    video.content = content
    video.control = "play"
end sub

sub KissPlayer_stop(video as object)
    video.control = "stop"
    video.content = invalid
end sub
