' cases.json against the BrightScript port, so the roku stack is held to the
' same definition of correct as the JavaScript, the Swift and the Java.
'
' THE RUNNER THAT DID NOT EXIST. contracts/device-profile recorded the Roku port
' as deliberately absent because there was no way to check one, and
' docs/architecture/portable-learning.md listed the options: a Node
' reimplementation driving roku-deploy, a test channel on a real device, or
' accepting an unchecked port. The answer was none of the three - an OFF-ROKU
' INTERPRETER, which is the same kind of external tool the gate already uses for
' swiftc and javac and is vendored no more than those are. `./build.sh profile`
' runs it where one is available and says the port is unchecked where it is not,
' exactly as it already does for the other two.
'
' It parses the fixture with ParseJson, which BrightScript has built in - so
' this runner needs no reader of its own, unlike the Java one.
'
' Run: brs profile-cases.brs  (with cases.json beside it)

' Optional, because an interpreter invoked as `brs a.brs b.brs` calls Main
' with no arguments at all. The fixture is read from the working directory,
' which is what the gate stages it into.
sub Main(args = [] as Object)
    ' pkg:/ is how a channel addresses its own files, and an off-Roku
    ' interpreter maps it to the working directory - so the same path works in
    ' the gate and on a device, which is the point of using a real interpreter
    ' rather than a transliteration.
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

    plat = doc.platform
    failed = 0
    ran = 0

    ' The main table and the ceiling table run identically - observations in,
    ' facts out - and are separate arrays in the fixture only because they check
    ' different halves: what is learned, and how it is handed to a framework
    ' that has no ladder to apply an exact rule to.
    cases = []
    for each c in doc.cases
        cases.push(c)
    end for
    if doc.ceilingCases <> invalid
        for each c in doc.ceilingCases
            cases.push(c)
        end for
    end if

    for each c in cases
        ran = ran + 1
        p = c.profile
        if c.observations <> invalid
            for each o in c.observations
                p = KissProfileLearn(p, o, plat)
            end for
        end if
        got = KissProfileFacts(p, plat, c.context)

        bad = []
        for each k in c.facts
            want = c.facts[k]
            mine = got[k]
            if mine = invalid
                bad.push(k + ": the BrightScript port has no such fact")
            else if not KissCasesSame(mine, want)
                bad.push(k + ": expected " + KissCasesShow(want) + ", got " + KissCasesShow(mine))
            end if
        end for

        if bad.count() = 0
            print "  ok   " + c.name + " -> cap " + KissCasesShow(got.deviceAheadCap) + "s (" + got.confidence + ")"
        else
            failed = failed + bad.count()
            print "  FAIL " + c.name
            for each b in bad
                print "       " + b
            end for
            if c.why <> invalid then print "       " + c.why
        end if
    end for

    print ""
    failed = failed + KissCasesObserver(doc, plat)

    failed = failed + KissCasesSweep(plat)

    print ""
    if failed > 0
        print KissCasesShow(failed) + " BrightScript device-profile failure(s)."
        return
    end if
    observerCount = 0
    if doc.observerCases <> invalid then observerCount = doc.observerCases.count()
    print "The BrightScript port holds: " + KissCasesShow(ran) + " case(s), " + KissCasesShow(observerCount) + " access-log case(s) and 8 invariants."
end sub

' The framework translation, against the SAME observerCases the Swift and Java
' runners check. Four stacks, one Event shape, one set of rules - and this is
' the stack that fills in the least of it, so these cases are mostly proving
' that the branches it never takes still behave.
function KissCasesObserver(doc as Object, plat as Object) as Integer
    bad = 0
    if doc.observerCases = invalid then return 0
    for each c in doc.observerCases
        fps = KissProfileNum(c.nominalFrameRate)
        height = KissProfileNum(c.height)
        events = []
        if c.events <> invalid
            for each e in c.events
                events.push(e)
            end for
        end if

        p = KissProfileObserveLearn(invalid, events, fps, height, plat)
        got = KissProfileFacts(p, plat, invalid)

        problems = []
        for each k in c.facts
            mine = got[k]
            if mine = invalid
                problems.push(k + ": the BrightScript port has no such fact")
            else if not KissCasesSame(mine, c.facts[k])
                problems.push(k + ": expected " + KissCasesShow(c.facts[k]) + ", got " + KissCasesShow(mine))
            end if
        end for

        if problems.count() = 0
            n = KissProfileObservations(events, fps, height).count()
            print "  ok   " + c.name + " -> " + KissCasesShow(n) + " observation(s)"
        else
            bad = bad + problems.count()
            print "  FAIL " + c.name
            for each pr in problems
                print "       " + pr
            end for
            if c.why <> invalid then print "       " + c.why
        end if
    end for
    return bad
end function

' Numbers compared numerically, words compared as words.
function KissCasesSame(mine as Dynamic, want as Dynamic) as Boolean
    if type(want) = "roString" or type(want) = "String"
        return KissCasesShow(mine) = want
    end if
    return Abs(KissProfileNum(mine) - KissProfileNum(want)) < 0.000000001
end function

' A number printed the way the fixture writes it.
'
' NOT `if n = Int(n)`, which this interpreter answered TRUE for 1.2 and so
' printed a measured 1.2s cap as "1s". The comparison was passing on the value
' all along - the gate was right and its own output was not - and a gate that
' prints the wrong number is how a real failure gets read as a pass later. The
' fractional part is tested by subtraction instead, which no amount of numeric
' coercion can get wrong.
function KissCasesShow(v as Dynamic) as String
    if v = invalid then return "invalid"
    if type(v) = "roString" or type(v) = "String" then return v
    n = KissProfileNum(v)
    whole = Int(n)
    if Abs(n - whole) < 0.0000001 then return KissCasesTrim(Str(whole))
    return KissCasesTrim(Str(n))
end function

' Str() pads a number with a leading space for the sign and .trim() is not
' dependable across interpreters, so the padding is stripped by hand.
function KissCasesTrim(s as String) as String
    out = s
    while Len(out) > 0 and Left(out, 1) = " "
        out = Mid(out, 2)
    end while
    while Len(out) > 0 and Right(out, 1) = " "
        out = Left(out, Len(out) - 1)
    end while
    return out
end function

' The invariants a table can only sample. The same eight the other three ports
' are held to, reproduced rather than assumed - including the purity one, which
' BrightScript can fail for the same reason Java can: an associative array is a
' reference and the throughput ring is a shared list unless it is copied.
function KissCasesSweep(plat as Object) as Integer
    bad = []
    depths = [1, 5, 12, 20, 35, 60, 120]
    rates = [400000, 1000000, 3000000, 6000000]

    for each a in depths
        for each b in depths
            ' 1. PURITY. learn() must not mutate what it is given.
            before = KissProfileLearn(invalid, { kind: "quota", seconds: a }, plat)
            snapshot = KissCasesDump(before)
            discard = KissProfileLearn(before, { kind: "quota", seconds: b }, plat)
            if KissCasesDump(before) <> snapshot
                bad.push("learn mutated its input")
            end if

            ' 2. A FAILURE NEVER RAISES THE CAP.
            p1 = KissProfileLearn(invalid, { kind: "quota", seconds: a }, plat)
            p2 = KissProfileLearn(p1, { kind: "quota", seconds: b }, plat)
            if KissProfileFacts(p2, plat, invalid).deviceAheadCap > KissProfileFacts(p1, plat, invalid).deviceAheadCap + 0.000000001
                bad.push("a quota raised the cap")
            end if

            ' 3. A SUCCESS NEVER MOVES A MEASURED ONE.
            p3 = KissProfileLearn(p1, { kind: "held", seconds: b }, plat)
            if Abs(KissProfileFacts(p3, plat, invalid).deviceAheadCap - KissProfileFacts(p1, plat, invalid).deviceAheadCap) > 0.000000001
                bad.push("held moved a measured cap")
            end if

            ' 4. COMMUTATIVE over failures.
            ab = KissProfileFacts(p2, plat, invalid).deviceAheadCap
            r1 = KissProfileLearn(invalid, { kind: "quota", seconds: b }, plat)
            r2 = KissProfileLearn(r1, { kind: "quota", seconds: a }, plat)
            ba = KissProfileFacts(r2, plat, invalid).deviceAheadCap
            if ab <> ba
                bad.push("order changed the cap")
            end if

            ' 5. The cap must sit BELOW the depth that actually failed.
            smallest = a
            if b < a then smallest = b
            if ab >= smallest
                bad.push("the cap is not below the observed failure")
            end if

            ' 6. BYTES RE-SCALE AND SECONDS DO NOT.
            byteProfile = KissProfileLearn(invalid, { kind: "quota", seconds: a, bitrateBps: 200000 }, plat)
            lo = KissProfileFacts(byteProfile, plat, { bitrateBps: 1000000 }).deviceAheadCap
            hi = KissProfileFacts(byteProfile, plat, { bitrateBps: 2000000 }).deviceAheadCap
            if Abs(lo / 2.0 - hi) > 0.000001
                bad.push("doubling the bitrate did not halve the cap")
            end if
            secProfile = KissProfileLearn(invalid, { kind: "quota", seconds: a }, plat)
            s1 = KissProfileFacts(secProfile, plat, { bitrateBps: 1000000 }).deviceAheadCap
            s2 = KissProfileFacts(secProfile, plat, { bitrateBps: 8000000 }).deviceAheadCap
            if s1 <> s2
                bad.push("a seconds-only cap changed with bitrate")
            end if
        end for
    end for

    ' 7. A DECODE CEILING ONLY EVER FALLS, agrees whichever session ran first,
    '    and clean playback never raises it.
    for each a in rates
        for each b in rates
            d1 = KissProfileLearn(invalid, { kind: "decode", droppedFrames: 300, totalFrames: 1000, bitrateBps: a }, plat)
            d2 = KissProfileLearn(d1, { kind: "decode", droppedFrames: 300, totalFrames: 1000, bitrateBps: b }, plat)
            f1 = KissProfileFacts(d1, plat, invalid).decodeDropBitrateBps
            f2 = KissProfileFacts(d2, plat, invalid).decodeDropBitrateBps
            if f2 > f1
                bad.push("a drop raised the decode ceiling")
            end if

            e1 = KissProfileLearn(invalid, { kind: "decode", droppedFrames: 300, totalFrames: 1000, bitrateBps: b }, plat)
            e2 = KissProfileLearn(e1, { kind: "decode", droppedFrames: 300, totalFrames: 1000, bitrateBps: a }, plat)
            if f2 <> KissProfileFacts(e2, plat, invalid).decodeDropBitrateBps
                bad.push("order changed the decode ceiling")
            end if

            clean = d2
            for i = 0 to 4
                clean = KissProfileLearn(clean, { kind: "decode", droppedFrames: 0, totalFrames: 5000, bitrateBps: 6000000 }, plat)
            end for
            if KissProfileFacts(clean, plat, invalid).decodeDropBitrateBps <> f2
                bad.push("clean playback moved a measured decode ceiling")
            end if
        end for
    end for

    ' 8. PURITY ACROSS EVERY KIND, including the one that holds a list. A ring
    '    shared with the result would make the second call see the first one's
    '    work - the one mutation the quota fields above would never catch.
    kinds = [
        { kind: "quota", seconds: 20 },
        { kind: "held", seconds: 30 },
        { kind: "decode", droppedFrames: 300, totalFrames: 1000, bitrateBps: 3000000, height: 1080 },
        { kind: "stall" },
        { kind: "throughput", bps: 5000000 },
        { kind: "firstFrame", ms: 800 }
    ]
    for each o in kinds
        base = KissProfileLearn(invalid, { kind: "throughput", bps: 1000000 }, plat)
        snapshot = KissCasesDump(base)
        once = KissCasesDump(KissProfileLearn(base, o, plat))
        twice = KissCasesDump(KissProfileLearn(base, o, plat))
        if KissCasesDump(base) <> snapshot
            bad.push("learn('" + o.kind + "') mutated its input")
        end if
        if once <> twice
            bad.push("learn('" + o.kind + "') gave two different answers")
        end if
    end for

    ' 9. THE RING FORGETS.
    ring = KissProfileLearn(invalid, { kind: "throughput", bps: 500000 }, plat)
    for i = 1 to KissProfileThroughputHistory()
        ring = KissProfileLearn(ring, { kind: "throughput", bps: 8000000 }, plat)
    end for
    if KissProfileFacts(ring, plat, invalid).startupBps <> 8000000
        bad.push("the throughput ring did not forget the oldest session")
    end if

    if bad.count() > 0
        shown = 0
        for each b in bad
            if shown < 6 then print "  FAIL property: " + b
            shown = shown + 1
        end for
        return bad.count()
    end if

    print "  ok   invariants hold in BrightScript too: purity, monotonicity both ways,"
    print "       commutativity, the cap below the cliff, bytes re-scaling while seconds"
    print "       do not, a decode ceiling that only falls, and a ring that forgets"
    return 0
end function

' Everything that must not change when a fold is handed the same input twice.
function KissCasesDump(p as Object) as String
    ring = ""
    if p.sustainedBps <> invalid
        for each v in p.sustainedBps
            ring = ring + KissCasesShow(v) + ","
        end for
    end if
    ' Built up statement by statement rather than as one continued
    ' expression: the line-continuation underscore is not worth relying on in
    ' a file three interpreters may read.
    out = p.schema + "|" + p.key
    out = out + "|" + KissCasesShow(p.quotaBytes)
    out = out + "|" + KissCasesShow(p.quotaSeconds)
    out = out + "|" + KissCasesShow(p.heldBytes)
    out = out + "|" + KissCasesShow(p.heldSeconds)
    out = out + "|" + KissCasesShow(p.firstFrameMs)
    out = out + "|" + KissCasesShow(p.dropBitrateBps)
    out = out + "|" + KissCasesShow(p.dropHeight)
    out = out + "|" + KissCasesShow(p.cleanBitrateBps)
    out = out + "|" + KissCasesShow(p.cleanHeight)
    out = out + "|" + KissCasesShow(p.stalls)
    out = out + "|" + ring
    out = out + "|" + KissCasesShow(p.observations)
    return out
end function
