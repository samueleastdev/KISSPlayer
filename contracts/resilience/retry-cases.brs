' cases.json against the BrightScript port, so the roku stack is held to the
' same definition of correct as the JavaScript, the Swift and the Java.
'
' The fourth runner, and the second BrightScript one. `./build.sh resilience`
' runs it with an off-Roku interpreter where one is present and says the port is
' unchecked where it is not - the same shape as the device-profile gate next
' door, and the same reason: a port nobody checks is the drift contracts exist
' to prevent.
'
' Reads the fixture with ParseJson, which BrightScript has built in, from
' pkg:/cases.json - the path a real channel would use for its own files and the
' one an interpreter maps to the working directory.

sub Main(args = [] as Object)
    path = "pkg:/cases.json"
    if args <> invalid and args.count() > 0 then path = args[0]

    raw = ReadAsciiFile(path)
    if raw = "" or raw = invalid
        print "cannot read the fixture at " + path
        return
    end if
    doc = ParseJson(raw)
    if doc = invalid
        print "the fixture is not valid JSON"
        return
    end if

    m.failed = 0

    ' ---- classify --------------------------------------------------------
    for each c in doc.classify
        want = c.expect
        got = KissRetryClassify(c.failure, c.ctx)
        bad = (got.retryable <> (want.retryable = true)) or (got.kind <> want.kind)
        detail = "-> " + KissRetryVerdictWord(got.retryable) + " / " + got.kind
        if bad
            detail = detail + " (wanted " + KissRetryVerdictWord(want.retryable = true) + " / " + want.kind + ")"
        end if
        KissRetryCheck(c.name, c.why, bad, detail)
    end for

    ' ---- plan ------------------------------------------------------------
    for each c in doc.plan
        want = c.expect
        got = KissRetryPlan(c.failure, c.ctx)
        bad = (got.retry <> (want.retry = true))
        if not bad and want.delayMs <> invalid
            bad = (got.delayMs <> Int(KissRetryNum(want.delayMs)))
        end if
        if got.retry
            detail = "-> retry in " + Str(got.delayMs).Trim() + "ms"
        else
            detail = "-> no retry"
        end if
        KissRetryCheck(c.name, c.why, bad, detail)
    end for

    ' ---- nextStep --------------------------------------------------------
    for each c in doc.nextStep
        got = KissRetryNextStep(c.ctx)
        KissRetryCheck(c.name, c.why, got.action <> c.expect, "-> " + got.action)
    end for

    ' ---- the properties ---------------------------------------------------
    m.failed = m.failed + KissRetrySweep()

    print ""
    total = doc.classify.count() + doc.plan.count() + doc.nextStep.count()
    if m.failed > 0
        print Str(m.failed).Trim() + " BrightScript resilience failure(s)."
        return
    end if
    print "The BrightScript port holds: " + Str(total).Trim() + " case(s) and 5 properties."
end sub

function KissRetryVerdictWord(retryable as Boolean) as String
    if retryable then return "retry"
    return "fatal"
end function

sub KissRetryCheck(name as String, why as Dynamic, bad as Boolean, detail as String)
    if bad
        m.failed = m.failed + 1
        print "  FAIL " + name
        print "       " + detail
        if why <> invalid then print "       " + why
    else
        print "  ok   " + name + " " + detail
    end if
end sub

' A retry policy is a FLEET behaviour, and a table of single decisions cannot
' say anything about a fleet. These are the five the JavaScript is held to,
' reproduced rather than assumed.
function KissRetrySweep() as Integer
    bad = []

    ' 1. THE RETRY STORM. Three thousand clients that all failed at the same
    '    instant. Without jitter every one of them returns at the same
    '    millisecond and a service that was merely slow becomes one that is
    '    down. This is the property the whole jitterMs field exists for.
    clients = 3000
    synced = KissRetryPeakPerBucket(clients, false)
    spread = KissRetryPeakPerBucket(clients, true)
    if synced <> clients
        bad.push("without jitter the fleet should arrive together, got " + Str(synced).Trim())
    end if
    if spread > clients / 4
        bad.push("jitter left " + Str(spread).Trim() + " of 3000 clients in one 25ms bucket")
    end if

    ' 2. EVERY RETRY SEQUENCE TERMINATES. A policy that can loop forever is
    '    worse than one that gives up immediately.
    for each what in ["segment", "manifest", "licence"]
        attempt = 1
        guard = 0
        while KissRetryPlan("HTTP 503", { what: what, attempt: attempt }).retry
            attempt = attempt + 1
            guard = guard + 1
            if guard > 100
                bad.push(what + " retries never terminate")
                exit while
            end if
        end while
    end for

    ' 3. A FATAL CLASSIFICATION IS NEVER RETRIED, at any attempt number.
    for each f in ["HTTP 404", "HTTP 403", "HTTP 410", "send threw: x"]
        for a = 1 to 10
            if KissRetryPlan(f, { what: "segment", attempt: a }).retry
                bad.push(f + " was retried at attempt " + Str(a).Trim())
            end if
        end for
    end for

    ' 4. nextStep ALWAYS has an answer. "Nothing to do" is not one of the
    '    options, because the caller has to do something.
    actions = {}
    for each kind in ["transient", "missing", "network", "auth", "behindWindow", "local", "unknown"]
        for each track in ["video", "audio", "text"]
            for each lower in [true, false]
                for each isInit in [true, false]
                    act = KissRetryNextStep({ kind: kind, track: track, hasLowerRendition: lower, isInitSegment: isInit })
                    if act = invalid or act.action = invalid or act.action = ""
                        bad.push("no action for " + kind + "/" + track)
                    else
                        actions[act.action] = true
                    end if
                end for
            end for
        end for
    end for
    if actions.count() < 4
        bad.push("nextStep only ever answered " + Str(actions.count()).Trim() + " distinct action(s)")
    end if

    ' 5. TIMEOUTS ARE BOUNDED AND ORDERED. A flat 25s for a 2s live segment is
    '    waiting past the point where the answer matters.
    liveSeg = KissRetryTimeoutMs({ what: "segment", segmentSeconds: 2, live: true })
    vodSeg = KissRetryTimeoutMs({ what: "segment", segmentSeconds: 4 })
    if liveSeg >= vodSeg
        bad.push("a live segment should time out sooner than a VOD one")
    end if
    for each t in [liveSeg, vodSeg, KissRetryTimeoutMs({ what: "licence" }), KissRetryTimeoutMs({ what: "manifest" })]
        if t < 3000 or t > 20000
            bad.push("timeout " + Str(t).Trim() + "ms is outside the bounded range")
        end if
    end for

    if bad.count() > 0
        shown = 0
        for each b in bad
            if shown < 6 then print "  FAIL property: " + b
            shown = shown + 1
        end for
        return bad.count()
    end if

    print "  ok   properties hold in BrightScript too: jitter spreads a 3000-client fleet"
    print "       that failed together, every sequence terminates, fatals are never"
    print "       retried, timeouts are bounded, and nextStep always answers"
    return 0
end function

' How many of a fleet land in the same 25ms bucket. Rnd() is the randomness the
' POLICY does not have and the CALLER does, which is the whole point of
' returning a range: this function is the caller.
function KissRetryPeakPerBucket(clients as Integer, useJitter as Boolean) as Integer
    buckets = {}
    for i = 1 to clients
        p = KissRetryPlan("HTTP 503", { what: "licence", attempt: 1 })
        wait = p.delayMs * 1.0#
        if useJitter then wait = wait + Rnd(0) * p.jitterMs
        b = Str(Int(wait / 25)).Trim()
        if buckets[b] = invalid
            buckets[b] = 1
        else
            buckets[b] = buckets[b] + 1
        end if
    end for
    peak = 0
    for each k in buckets
        if buckets[k] > peak then peak = buckets[k]
    end for
    return peak
end function
