' Turning what the Roku Video node reported into what KissDeviceProfile can
' learn.
'
' A port of DeviceProfileObserver.swift and .java, held to THE SAME cases.json
' section they are - contracts/device-profile's observerCases. One Event shape
' across four stacks, and this is the stack that fills in the least of it.
'
' ## WHAT THIS STACK CANNOT LEARN, AND THE MEASUREMENT THAT SAYS SO
'
' MEASURED on a Roku Express 4K, Roku OS 16.0.4, 2026-12-08: streamInfo fires
' ONCE per title and carries measuredBitrate and streamBitrate only. There is
' no field that names the video rendition - parity.json records demo.rendition
' as a cannot for this client for exactly that reason - and no dropped-frame
' count at all.
'
' So A DECODE CEILING IS NOT LEARNABLE HERE. Not deferred, not unimplemented:
' there is no evidence to build one from. What IS learnable is throughput, from
' measuredBitrate, and stalls, from the playback state. This file produces
' those two and nothing else, and says why rather than leaving a reader to
' wonder which half is missing.
'
' The Event shape is shared anyway, with the decode fields left at zero. The
' fold then discards the decode observation for want of a denominator, by the
' same rule that discards one on Apple when the frame rate is unknown - so the
' omission is enforced by a rule the other three stacks also obey, rather than
' by this file remembering to leave something out.
'
' PURE. Observations out, nothing stored, no registry, no clock.

' Everything one session taught, in the order it should be folded.
'
' events is a list of Event-shaped associative arrays. On this stack there is
' exactly one, because there is nothing per-rendition to split it by.
function KissProfileObservations(events as Object, nominalFrameRate as Dynamic, height as Dynamic) as Object
    out = []
    if events = invalid then return out
    if events.count() = 0 then return out

    for each e in events
        ' A DECODE OBSERVATION PER EVENT, attributed to that event's own
        ' rendition. The fold applies the 120-frame floor and discards anything
        ' built from too few; nothing is filtered here, so the two rules live in
        ' one place.
        '
        ' On Roku this never fires, because indicatedBitrate is always zero -
        ' the Video node does not report a rendition. The branch is here so the
        ' port stays a port rather than a selective rewrite.
        fps = KissProfileNum(e.frameRate)
        if fps <= 0 then fps = KissProfileNum(nominalFrameRate)
        h = KissProfileNum(e.height)
        if h <= 0 then h = KissProfileNum(height)
        watched = KissProfileNum(e.durationWatched)
        indicated = KissProfileNum(e.indicatedBitrate)

        if fps > 0 and watched > 0 and indicated > 0
            out.push({
                kind: "decode"
                bitrateBps: indicated
                droppedFrames: KissProfileNum(e.numberOfDroppedVideoFrames)
                totalFrames: watched * fps
                height: h
            })
        end if

        ' ONE OBSERVATION PER STALL, because the fold counts calls rather than
        ' reading a number. An event reporting three stalls is three stalls, and
        ' handing it over as one would under-count a set that is struggling in
        ' precisely the way this exists to notice.
        stalls = Int(KissProfileNum(e.numberOfStalls))
        if stalls > 0
            for i = 1 to stalls
                out.push({ kind: "stall" })
            end for
        end if
    end for

    ' THE LAST EVENT'S OBSERVED BITRATE, not a mean across the ramp-up. On this
    ' stack there is one event and one streamInfo, so "the last" is "the only" -
    ' and the rule is written the same way as the others so a second event, if
    ' Roku ever reports one, is handled without anybody revisiting this.
    last = events[events.count() - 1]
    observed = KissProfileNum(last.observedBitrate)
    if observed > 0
        out.push({ kind: "throughput", bps: observed })
    end if

    return out
end function

' Fold a whole session into a profile. The caller supplies the profile it
' loaded and stores whatever comes back - the player never touches storage,
' which is contracts/player-api's one concession.
function KissProfileObserveLearn(profile as Object, events as Object, nominalFrameRate as Dynamic, height as Dynamic, platform as Object) as Object
    obs = KissProfileObservations(events, nominalFrameRate, height)
    if obs.count() = 0 then return profile
    p = profile
    for each o in obs
        p = KissProfileLearn(p, o, platform)
    end for
    return p
end function
