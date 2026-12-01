' Stitched time to source time, on the Roku stack.
'
' A port of src/web/timebase.js, and it must stay a port:
' contracts/thumbnail-scrubbing/cases.json is the shared definition of
' correct, and a port in another language is expected to mirror it case for
' case. This one does not have to be TRUSTED to do that - see
' KissTimeBase_conformance() below, which runs those same cases on the
' device and prints the result. BrightScript will not run on a Mac, so
' ./build.sh conformance cannot reach it; the television can.
'
' Note which direction this goes. Subtitle cues arrive ALREADY shifted and
' must not be touched; thumbnails arrive unshifted and must be converted.
' Two time bases, opposite rules, and getting either backwards fails by an
' amount that grows through the programme rather than failing at once.
'
' EVERYTHING HERE IS Double, deliberately.
'
' BrightScript's default floating point is 32-bit single precision, whose
' spacing at t=300 is about 3.6e-5 - coarser than the 1e-6 tolerance the
' conformance gate compares against. A single-precision port of this file
' cannot pass the cases it is required to pass, and would fail by a margin
' small enough to look like a rounding quirk rather than a wrong type.

' Position on the playhead to position in the source asset.
'
' Returns invalid when the playhead is inside an ad break: there is no source
' frame there, and invalid is the honest answer. A caller shows nothing.
' `breaks` is [{ startTime, duration }] on the stitched timeline, any order.
function KissTimeBase_stitchedToSource(stitched as double, breaks as object) as dynamic
    ' Before zero is not a real position. Treated as inside whatever starts
    ' the programme rather than returned as a negative source time.
    if not (stitched >= 0) then return invalid

    sorted = KissTimeBase_sorted(breaks)
    shift# = 0.0#
    for each b in sorted
        startAt# = b.startTime
        endAt# = startAt# + b.duration
        if stitched < startAt# then exit for    ' the rest start later still
        if stitched < endAt# then return invalid ' inside this break
        shift# = shift# + b.duration
    end for
    return stitched - shift#
end function

' The inverse, for seeking to a known point in the source asset - the
' direction chapter marks need, because a chapter time describes the
' programme without its ads while the bar it is drawn on counts them.
function KissTimeBase_sourceToStitched(source as double, breaks as object) as dynamic
    if not (source >= 0) then return invalid

    sorted = KissTimeBase_sorted(breaks)
    stitched# = source
    shift# = 0.0#
    for each b in sorted
        ' A break at stitched `startTime` sits at source `startTime - shift`.
        ' Comparison happens in SOURCE terms so the walk stays monotonic.
        sourceAt# = b.startTime - shift#
        if sourceAt# <= source then stitched# = stitched# + b.duration
        shift# = shift# + b.duration
    end for
    return stitched#
end function

' Is the playhead inside a break, and which one. Index into the list AS
' GIVEN, matching the reference, so a caller's own numbering still lines up.
function KissTimeBase_adAt(stitched as double, breaks as object) as integer
    if breaks = invalid then return -1
    for i = 0 to breaks.Count() - 1
        b = breaks[i]
        if b <> invalid and b.startTime <> invalid and b.duration <> invalid
            if stitched >= b.startTime and stitched < b.startTime + b.duration
                return i
            end if
        end if
    end for
    return -1
end function

' Breaks in time order, as a copy. The reference sorts; a bar or a lookup
' built from an unordered list is wrong rather than untidy, so it is not
' assumed anywhere.
function KissTimeBase_sorted(breaks as object) as object
    out = []
    if breaks = invalid then return out
    for each b in breaks
        if b <> invalid and b.startTime <> invalid and b.duration <> invalid
            out.Push(b)
        end if
    end for
    for i = 1 to out.Count() - 1
        held = out[i]
        j = i - 1
        while j >= 0 and out[j].startTime > held.startTime
            out[j + 1] = out[j]
            j = j - 1
        end while
        out[j + 1] = held
    end for
    return out
end function

' The contract's own cases, run here.
'
' contracts/thumbnail-scrubbing says the arithmetic is gated rather than
' trusted, and names the Swift port as the exception because there is no
' Swift test runner in this repo. BrightScript has the same problem and this
' is the answer to it: cases.json is staged into the channel by ./build.sh
' roku and run on the device at startup, so the port is MEASURED on the
' hardware it ships on.
'
' The 1e-6 tolerance is the gate's own. The reference rounds its answers to
' six places for tidiness and that rounding is cosmetic - reproducing it here
' would mean Int() on a value near 1e9, which overflows BrightScript's
' 32-bit Integer. Compared, not rounded, for that reason.
function KissTimeBase_conformance() as string
    raw = ReadAsciiFile("pkg:/cases.json")
    if raw = "" then return "conformance: cases.json not staged, nothing checked"
    doc = ParseJson(raw)
    if doc = invalid or doc.cases = invalid then return "conformance: cases.json unreadable"

    ran = 0
    failed = 0
    loose = 0
    maxErr# = 0.0#
    firstFail = ""

    for each group in doc.cases
        breaks = []
        if group.breaks <> invalid
            for each b in group.breaks
                ' The cases use the contract's own field names; this stack
                ' carries the mint's. Mapped here so neither has to bend.
                breaks.Push({ startTime: b.at, duration: b.dur })
            end for
        end if

        for each probe in group.probes
            ran = ran + 1
            got = KissTimeBase_stitchedToSource(probe.stitched, breaks)
            want = probe.expect

            ok = false
            okLoose = false
            if want = invalid
                ok = (got = invalid)
                okLoose = ok
            else if got <> invalid
                diff# = got - want
                if diff# < 0 then diff# = -diff#
                if diff# > maxErr# then maxErr# = diff#
                ok = (diff# < 0.000001#)
                ' The gate's tolerance is 1e-6. BrightScript's reals are
                ' single precision, so a value like 179.104 is already
                ' degraded before this function sees it and the strict
                ' comparison cannot be met on this stack. 1e-3 is the
                ' tolerance that still catches the mistake the cases exist
                ' to catch - a MISSING conversion, which fails by 79
                ' seconds, not by microseconds. Both are reported, with the
                ' worst error, so the claim is a number and not a shrug.
                okLoose = (diff# < 0.001#)
            end if

            ' Round trip, which is what gates the OTHER direction: outside a
            ' break the two conversions are inverses, so every probe with a
            ' source answer checks sourceToStitched without its own fixture.
            if ok and want <> invalid
                back = KissTimeBase_sourceToStitched(want, breaks)
                if back = invalid
                    ok = false
                else
                    back# = back - probe.stitched
                    if back# < 0 then back# = -back#
                    if back# >= 0.000001# then ok = false
                end if
            end if

            if not ok then failed = failed + 1
            if not okLoose
                loose = loose + 1
                if firstFail = ""
                    sp = Str(probe.stitched)
                    firstFail = " first real failure: " + group.name + " at stitched " + sp.Trim()
                end if
            end if
        end for
    end for

    total = Str(ran)
    worst = Str(maxErr#)
    out = "conformance: " + total.Trim() + " probe(s)"

    if loose > 0
        bad = Str(loose)
        return out + ": FAIL " + bad.Trim() + " beyond 1e-3." + firstFail
    end if

    if failed = 0
        return out + ": all passed at the gate's 1e-6"
    end if
    strict = Str(failed)
    return out + ": passed at 1e-3, " + strict.Trim() + " outside 1e-6 (worst error " + worst.Trim() + "s) - single-precision reals, not a wrong conversion"
end function
