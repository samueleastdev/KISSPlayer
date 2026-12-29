' What to do when a request fails, on the Roku stack.
'
' A port of src/web/retry.js, and it must stay a port: the conformance cases in
' contracts/resilience/cases.json are the shared definition of correct and
' `./build.sh resilience` runs them against this as well as against the
' JavaScript, the Swift and the Java. Anything changed here that is not changed
' there is drift.
'
' THREE DECISIONS, and the first is the one that matters:
'
'   classify   is this worth asking again at all
'   plan       if so, how many times and how far apart
'   nextStep   when retries are spent, what is left to try
'
' All three are pure. A failure and some context go in, an answer comes out, and
' nothing is remembered between calls. There is no clock in here and no random
' number: plan() returns a jitter RANGE and the caller applies it, which is the
' only reason the fleet property can be checked at all - and, as it turned out,
' the only reason this file could be written without inventing anything.
'
' THE CLASSIFICATION IS THE HARD PART, not the backoff loop. A 404 on a VOD
' segment is permanent; the same 404 at the live edge means "not published yet"
' and will succeed in two seconds. Getting that backwards either gives up on a
' healthy stream or hammers a server for a segment that will never exist.
'
' WHAT THIS STACK DOES NOT YET DO WITH IT. Nothing calls this. The Video node
' owns fetching entirely - it parses DASH, does Widevine and retries on its own
' schedule, and that schedule has never been characterised here. So the policy
' is a checked definition rather than a working loop on Roku, and
' contracts/client-parity records it as deferred rather than impossible.
'
' FOUR BRIGHTSCRIPT RULES THESE PORTS OBEY, written down so the next one does
' not relearn them the way these two did:
'
'   `next` is reserved - it closes a for-loop.
'   `step` is reserved too - `for i = 1 to 10 step 2`. The conformance runner
'     next to this file called a variable that and would not parse.
'   A bare decimal literal is a Float, so a double carries the # suffix.
'   COMPARING Invalid TO A NUMBER IS A RUNTIME ERROR rather than a false, which
'     is why every optional context field goes through KissRetryNum or
'     KissRetryFlag before it is tested.
'
' And one that is not a language rule but cost more than all four: Cdbl()
' truncated in the interpreter the gate uses, so nothing here converts with it.
' See KissDeviceProfile.brs.

' Deliberately small. Each extra attempt is latency the viewer sees, and on a
' live stream it is latency the segment may not survive.
function KissRetrySegmentAttempts() as Integer
    return 3
end function

' Cheap, and everything else depends on it.
function KissRetryManifestAttempts() as Integer
    return 5
end function

' A stall per attempt on a constrained set - contracts/drm-continuity.
function KissRetryLicenceAttempts() as Integer
    return 2
end function

function KissRetryBaseDelayMs() as Integer
    return 250
end function

function KissRetryMaxDelayMs() as Integer
    return 4000
end function

' An absent field is zero, never a guess - and never compared while Invalid.
function KissRetryNum(v as Dynamic) as Dynamic
    if v = invalid then return 0
    t = type(v)
    if t = "roString" or t = "String" then return 0
    if t = "roBoolean" or t = "Boolean" then return 0
    return v * 1.0#
end function

' An absent flag is false.
function KissRetryFlag(v as Dynamic) as Boolean
    if v = invalid then return false
    if v = true then return true
    return false
end function

function KissRetryStr(v as Dynamic) as String
    if v = invalid then return ""
    if type(v) = "roString" or type(v) = "String" then return v
    return ""
end function

' The first `HTTP nnn` in the message, or 0.
'
' Hand-scanned rather than pattern-matched: it is the reference's
' /HTTP (\d{3})/ and nothing more, and a short scan is easier to check against
' it than a regex engine BrightScript may or may not have.
function KissRetryHttpStatus(f as String) as Integer
    needle = "HTTP "
    from = 1
    while true
        at = Instr(from, f, needle)
        if at = 0 then return 0
        start = at + Len(needle)
        if start + 2 > Len(f) then return 0
        digits = Mid(f, start, 3)
        allDigits = true
        for i = 1 to 3
            c = Mid(digits, i, 1)
            if c < "0" or c > "9" then allDigits = false
        end for
        if allDigits then return Int(Val(digits))
        from = at + 1
    end while
    return 0
end function

function KissRetryHas(haystack as String, needle as String) as Boolean
    return Instr(1, LCase(haystack), LCase(needle)) > 0
end function

' ---- classify -------------------------------------------------------------
'
' Returns { retryable, kind, reason }. `kind` is for telemetry and for
' nextStep; `reason` is for a human reading a television's log.
function KissRetryClassify(failure as Dynamic, ctx as Object) as Object
    f = KissRetryStr(failure)
    live = false
    atLiveEdge = false
    if ctx <> invalid
        live = KissRetryFlag(ctx.live)
        atLiveEdge = KissRetryFlag(ctx.atLiveEdge)
    end if

    status = KissRetryHttpStatus(f)

    if status > 0
        ' 408 and 429 are the server asking to be asked again. 5xx is the
        ' server having a bad moment. Both are the ordinary case on a busy live
        ' event and both recover.
        if status = 408 or status = 429 or status >= 500
            return { retryable: true, kind: "transient", reason: "HTTP " + Str(status).Trim() + " is transient" }
        end if

        ' 404 IS TWO DIFFERENT FAILURES. At the live edge the packager has
        ' simply not written it yet and it will exist shortly. Anywhere else it
        ' is a segment that does not exist and never will, and retrying is a
        ' server hammered for nothing.
        if status = 404
            if live and atLiveEdge
                return { retryable: true, kind: "notYet", reason: "HTTP 404 at the live edge: not published yet" }
            end if
            return { retryable: false, kind: "missing", reason: "HTTP 404 and this is not the live edge" }
        end if

        ' 410 is the server stating that it HAS been written and is gone. On
        ' live that means the player has fallen out of the availability window,
        ' which retrying cannot fix and rejoining the edge can.
        if status = 410
            if live
                return { retryable: false, kind: "behindWindow", reason: "HTTP 410: fallen behind the availability window" }
            end if
            return { retryable: false, kind: "missing", reason: "HTTP 410: gone" }
        end if

        if status = 401 or status = 403
            return { retryable: false, kind: "auth", reason: "HTTP " + Str(status).Trim() + ": a token problem, not a network one" }
        end if

        return { retryable: false, kind: "http", reason: "HTTP " + Str(status).Trim() }
    end if

    if KissRetryHas(f, "timeout")
        return { retryable: true, kind: "transient", reason: "timed out" }
    end if

    ' A TRANSPORT CANNOT TELL CORS FROM A DROPPED CONNECTION. On the web both
    ' arrive as an error with status 0, and the two want opposite answers: a
    ' CORS misconfiguration will never succeed, a dropped connection usually
    ' will on the next attempt. Treated as retryable with the normal small
    ' budget, because a network drop is the common case and a CORS problem
    ' simply fails its two retries quickly and then reports itself.
    if KissRetryHas(f, "network") or KissRetryHas(f, "CORS")
        return { retryable: true, kind: "network", reason: "network error or CORS; indistinguishable from here" }
    end if

    ' A throw from the request itself is this code being wrong, not the network.
    if KissRetryHas(f, "threw")
        return { retryable: false, kind: "local", reason: "the request threw locally" }
    end if

    return { retryable: true, kind: "unknown", reason: "unrecognised failure" }
end function

' ---- plan -----------------------------------------------------------------
'
' Should this be attempted again, and after how long.
'
' ctx.attempt is how many attempts have already been made, so the first call
' after a first failure passes 1.
function KissRetryPlan(failure as Dynamic, ctx as Object) as Object
    verdict = KissRetryClassify(failure, ctx)
    if not verdict.retryable
        return { retry: false, delayMs: 0, jitterMs: 0, kind: verdict.kind, reason: verdict.reason }
    end if

    what = ""
    attempt = 0
    live = false
    segmentSeconds = 0
    deadlineMs = 0
    if ctx <> invalid
        what = KissRetryStr(ctx.what)
        attempt = Int(KissRetryNum(ctx.attempt))
        live = KissRetryFlag(ctx.live)
        segmentSeconds = KissRetryNum(ctx.segmentSeconds)
        deadlineMs = KissRetryNum(ctx.deadlineMs)
    end if

    maxAttempts = KissRetrySegmentAttempts()
    if what = "manifest" then maxAttempts = KissRetryManifestAttempts()
    if what = "licence" then maxAttempts = KissRetryLicenceAttempts()
    if attempt <= 0 then attempt = 1

    if attempt >= maxAttempts
        return { retry: false, delayMs: 0, jitterMs: 0, kind: verdict.kind, reason: "out of attempts after " + Str(attempt).Trim() }
    end if

    ' Exponential, capped.
    delay = KissRetryBaseDelayMs() * 1.0#
    for i = 2 to attempt
        delay = delay * 2
    end for
    if delay > KissRetryMaxDelayMs() then delay = KissRetryMaxDelayMs() * 1.0#

    ' A SEGMENT HAS A SHELF LIFE ON LIVE. Waiting four seconds for a two-second
    ' segment means the playhead has moved past the point of wanting it, so the
    ' wait buys a stall and then a useless segment. Hold the total wait under
    ' one segment.
    if live and segmentSeconds > 0 and what = "segment"
        cap = segmentSeconds * 1000
        if delay > cap then delay = cap
    end if

    ' A caller may impose a hard deadline - the live edge arriving, or a channel
    ' change. Nothing is worth retrying past it.
    if deadlineMs > 0 and delay > deadlineMs
        return { retry: false, delayMs: 0, jitterMs: 0, kind: verdict.kind, reason: "no time left before the deadline" }
    end if

    ' JITTER IS NOT A REFINEMENT, IT IS THE POINT.
    '
    ' Backoff alone spreads one client's attempts over time. It does nothing
    ' about three million clients that all failed at the same instant - a
    ' kickoff, a halftime whistle, a regional outage - and all back off by
    ' exactly 250ms, arriving together again at exactly the same moment. That is
    ' a retry storm, and the player's policy is part of the licence service's
    ' capacity plan whether anyone planned it that way or not.
    '
    ' Returned as a RANGE rather than applied here, because a random number
    ' makes a function uncheckable and this one is gated. The caller waits
    ' delayMs + Rnd(0) * jitterMs, which is where the clock and the randomness
    ' both belong. A caller that ignores it still backs off; it just backs off
    ' in step with everybody else.
    ms = Int(delay)
    return { retry: true, delayMs: ms, jitterMs: ms, kind: verdict.kind, reason: verdict.reason }
end function

' ---- timeoutMs ------------------------------------------------------------
'
' How long to wait for a response before calling it a timeout.
'
' A FLAT TIMEOUT IS WRONG FOR EVERYTHING. The web loader used 25 seconds for
' every request, which for a two-second live segment means waiting 25 seconds
' before even CONSIDERING a retry - by which time the segment has left the
' availability window and the answer no longer matters. A bounded timeout is
' what makes a controlled failure possible at all.
function KissRetryTimeoutMs(ctx as Object) as Integer
    what = ""
    live = false
    segmentSeconds = 0
    if ctx <> invalid
        what = KissRetryStr(ctx.what)
        live = KissRetryFlag(ctx.live)
        segmentSeconds = KissRetryNum(ctx.segmentSeconds)
    end if

    if what = "manifest" then return 10000
    ' A licence is on the critical path to the first frame and is the thing that
    ' saturates first at a kickoff. Waiting longer does not make a saturated
    ' service answer.
    if what = "licence" then return 8000

    ' A segment is worth roughly as long as the media it carries, with a floor
    ' for the handshake and a ceiling so a VOD seek is not abandoned on a slow
    ' connection.
    seg = segmentSeconds
    if seg <= 0 then seg = 4
    factor = 4
    if live then factor = 2
    ms = seg * 1000 * factor
    if ms < 3000 then ms = 3000
    if ms > 20000 then ms = 20000
    return Int(ms)
end function

' ---- nextStep -------------------------------------------------------------
'
' Retries are spent. What is left?
'
' The web loader used to answer "abandon the period", which is the most
' destructive option available and was the only one. There are cheaper ones.
function KissRetryNextStep(ctx as Object) as Object
    kind = ""
    track = ""
    hasLowerRendition = false
    isInitSegment = false
    if ctx <> invalid
        kind = KissRetryStr(ctx.kind)
        track = KissRetryStr(ctx.track)
        hasLowerRendition = KissRetryFlag(ctx.hasLowerRendition)
        isInitSegment = KissRetryFlag(ctx.isInitSegment)
    end if

    ' Fallen out of the live window. No amount of retrying or downshifting
    ' helps; the only move is to rejoin where the stream actually is.
    if kind = "behindWindow"
        return { action: "rejoinLive", reason: "behind the availability window; rejoin at the edge" }
    end if

    ' A token problem is not a network problem and the host owns it.
    if kind = "auth"
        return { action: "fail", reason: "authorisation failed; the host must renew it" }
    end if

    ' AN INIT SEGMENT IS NOT OPTIONAL. Without it nothing in that track can be
    ' decoded, so there is no "skip it and carry on".
    if isInitSegment
        if track <> "video"
            return { action: "dropTrack", reason: "initialisation failed; continuing without " + track }
        end if
        return { action: "fail", reason: "video initialisation failed" }
    end if

    ' A CHEAPER RENDITION IS A SMALLER REQUEST. If the network is the problem,
    ' asking for less of it is the most likely thing to work, and contracts/abr
    ' already knows how to choose one.
    if hasLowerRendition
        return { action: "downshift", reason: "retries spent; trying a cheaper rendition" }
    end if

    ' AUDIO OR TEXT FAILING MUST NOT KILL VIDEO. A programme with no subtitles
    ' is a degraded programme; a black screen is not a programme.
    if track = "text" or track = "audio"
        return { action: "dropTrack", reason: "continuing without " + track }
    end if

    ' SKIP, DO NOT ABANDON. One missing video segment is a hole, and a player
    ' that can jump holes loses a few seconds rather than the rest of the
    ' programme.
    return { action: "skipSegment", reason: "skipping one segment and carrying on" }
end function
