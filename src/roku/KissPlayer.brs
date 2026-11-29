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

' Skip, clamped at zero.
sub KissPlayer_skip(video as object, seconds as integer)
    target = video.position + seconds
    if target < 0 then target = 0
    video.seek = target
end sub

sub KissPlayer_stop(video as object)
    video.control = "stop"
    video.content = invalid
end sub

' Human-readable state, in the same words the other clients use, so a Roku
' line and an LG line read the same in one column.
function KissPlayer_stateName(s as string) as string
    return s
end function
