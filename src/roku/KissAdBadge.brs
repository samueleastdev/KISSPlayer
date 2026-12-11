' The ad badge's wording. A port of src/web/adbadge.js, and it must stay one.
'
' One line of text with a file of its own because FOUR clients draw it and
' the words have to match. contracts/demo-layout holds the definition and
' that folder's badge-cases.json pins it. ./build.sh conformance cannot run
' BrightScript on a Mac, so the cases are STAGED INTO THE CHANNEL and checked
' here at start-up instead - the same arrangement as KissTimeBase, and for
' the same reason: a port nobody checks is how the badge drifted.
'
' It knows nothing about WHERE the state came from, which is the point: a
' server-stitched title derives it from the break list on the content
' timeline, and a client-side one would get it from an ad SDK. Roku has no
' client-side IMA at all (contracts/client-side-ads), so only the first case
' can arise here - but the words are the shared ones regardless.
'
' BrightScript traps this file is written around: there is no line
' continuation character, a builtin's result cannot be chained, and builtin
' names collide silently - hence no variable called left, right, mid, len,
' str or pos.

' m:ss, or h:mm:ss past an hour. Rounded UP, so the badge never reads 0:00
' over an ad that is still playing.
function KissAdBadge_clock(secs as float) as string
    t = Int(secs)
    if secs > t then t = t + 1
    if t < 0 then t = 0
    hrs = t \ 3600
    mins = (t - hrs * 3600) \ 60
    rest = t - hrs * 3600 - mins * 60
    if hrs > 0
        return KissAdBadge_num(hrs) + ":" + KissAdBadge_pad2(mins) + ":" + KissAdBadge_pad2(rest)
    end if
    return KissAdBadge_num(mins) + ":" + KissAdBadge_pad2(rest)
end function

' state: { kind, remaining, podIndex, podCount, breakIndex, breakCount,
'          skippable }
' Indexes are 1-based for display; 0 or missing means "not known", and a
' thing that is not known is left out rather than guessed at.
function KissAdBadge_label(state as object) as string
    if state = invalid then return ""
    out = "Ad " + KissAdBadge_clock(KissAdBadge_val(state, "remaining"))

    kind = state.kind
    if kind = "preroll" then out = out + " " + Chr(183) + " before"
    if kind = "postroll" then out = out + " " + Chr(183) + " after"

    breakIndex = Int(KissAdBadge_val(state, "breakIndex"))
    if breakIndex > 0
        where = "break " + KissAdBadge_num(breakIndex)
        breakCount = Int(KissAdBadge_val(state, "breakCount"))
        if breakCount > 0 then where = where + " of " + KissAdBadge_num(breakCount)
        ' The pod counter and the break counter are DIFFERENT NUMBERS, and
        ' contracts/client-side-ads is explicit that conflating them is the
        ' expensive mistake. The preposition is what stops them reading as
        ' one. Only shown for a real pod: "1 of 1 in" is noise on a stitched
        ' stream.
        podIndex = Int(KissAdBadge_val(state, "podIndex"))
        podCount = Int(KissAdBadge_val(state, "podCount"))
        if podCount > 1 and podIndex > 0
            where = KissAdBadge_num(podIndex) + " of " + KissAdBadge_num(podCount) + " in " + where
        end if
        out = out + " " + Chr(183) + " " + where
    end if

    if state.skippable = true then out = out + " " + Chr(183) + " skippable"
    return out
end function

' A missing field is zero rather than invalid, so the caller never has to
' pre-fill a state it does not know.
function KissAdBadge_val(state as object, key as string) as float
    v = state[key]
    if v = invalid then return 0
    return v
end function

function KissAdBadge_pad2(n as integer) as string
    s = KissAdBadge_num(n)
    if Len(s) < 2 then return "0" + s
    return s
end function

function KissAdBadge_num(v as dynamic) as string
    s = Str(v)
    return s.Trim()
end function

' The contract's cases, on the device.
'
' ./build.sh conformance checks the JavaScript and the Java port with node
' and a JDK; BrightScript has no runner on a Mac, so the same cases are
' staged into the channel and run here. One line in the console, in the same
' column as everything else.
function KissAdBadge_conformance() as string
    raw = ReadAsciiFile("pkg:/badge-cases.json")
    if raw = "" then return "badge conformance: no cases staged"
    doc = ParseJson(raw)
    if doc = invalid or doc.cases = invalid then return "badge conformance: cases unreadable"

    ran = 0
    bad = 0
    firstBad = ""
    for each c in doc.cases
        ran = ran + 1
        got = KissAdBadge_label(c.state)
        if got <> c.expect
            bad = bad + 1
            if firstBad = "" then firstBad = c.name + ": got [" + got + "] want [" + c.expect + "]"
        end if
    end for

    if bad = 0
        return "badge conformance: " + KissAdBadge_num(ran) + " case(s) reproduced"
    end if
    return "badge conformance: FAILED " + KissAdBadge_num(bad) + " of " + KissAdBadge_num(ran) + " - " + firstBad
end function
