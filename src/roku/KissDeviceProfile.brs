' What this device has already taught us, on the Roku stack.
'
' A port of src/web/profile.js, and it must stay a port: the conformance cases
' in contracts/device-profile/cases.json are the shared definition of correct
' and `./build.sh profile` runs them against this as well as against the
' JavaScript, the Swift and the Java. Anything changed here that is not changed
' there is drift.
'
' THIS PORT WAS HELD BACK ON PURPOSE AND THEN UNBLOCKED. contracts/device-profile
' recorded it as deliberately absent because there was no BrightScript
' conformance runner in this repository, and a hand port nobody checks is the
' one thing contracts exist to prevent. The answer turned out to be an off-Roku
' interpreter - the same kind of external tool the gate already relies on for
' swiftc and javac, vendored no more than those are. So the port arrives with
' its gate rather than before it.
'
' PURE. A profile and one observation in, a NEW profile out. No registry reads,
' no clock, no globals. Storage is genuinely per-platform - a registry section
' here, localStorage on the web, UserDefaults on Apple, SharedPreferences on
' Android - so the host holds the profile and hands it back, which is the one
' thing contracts/player-api permits an application to be asked for.
'
' THREE THINGS BRIGHTSCRIPT INSISTED ON, all caught by the gate rather than by
' reading, which is the argument for having a gate at all:
'
'   `next` is a reserved word - it closes a for-loop - so the folded profile
'   is named `folded`.
'
'   A bare decimal literal is a FLOAT, so every double literal here carries
'   the # suffix.
'
'   And the NUMERIC HELPERS ARE UNTYPED. Declaring them `as Double` fails
'   against an interpreter that types Cdbl() as returning Float, and the
'   narrowing rules differ between implementations. Encoding one
'   interpreter's opinion in a port that has to run on televisions is worse
'   than carrying no annotation: the fixtures check the VALUES, which is what
'   the contract is about.
'
' BRIGHTSCRIPT HAS NO VALUE TYPES, so this copies like the Java port rather
' than getting purity free like the Swift one: an associative array is a
' reference, and the throughput ring is a shared list unless it is copied.
' KissProfileLearn copies first and mutates only the copy, and the conformance
' runner checks exactly that.
'
' WHAT THIS STACK CAN AND CANNOT LEARN, measured rather than assumed. On a Roku
' Express 4K, Roku OS 16.0.4, 2026-12-08: streamInfo fires once per title and
' carries measuredBitrate and streamBitrate only - nothing per rendition. So
' THROUGHPUT and STALLS are learnable here and A DECODE CEILING IS NOT, because
' there is no evidence to build one from. See contracts/device-profile.

function KissProfileSchema() as String
    return "kiss-profile/3"
end function

' How far below the observed cliff to actually sit. The depth at which append
' threw is the depth at which the set was ALREADY in trouble.
function KissProfileSafety() as Dynamic
    return 0.6#
end function

' Dropped frames over decoded frames, above which a set is not keeping up.
' The same figure as contracts/abr's decoder rule. Unused on this stack for
' want of evidence, and carried anyway so the port stays a port.
function KissProfileDropRatio() as Dynamic
    return 0.1#
end function

' The fewest decoded frames a decode observation may be built from.
function KissProfileDecodeMinFrames() as Dynamic
    return 120.0#
end function

' How many sessions of sustained throughput to keep.
function KissProfileThroughputHistory() as Integer
    return 5
end function

' Identity. A profile describes a device running a firmware, and a firmware
' update invalidates every number in it, so the version is part of the key
' rather than a field inside the profile.
function KissProfileKeyFor(platform as Object) as String
    name = "unknown"
    version = "unknown"
    model = "unknown"
    if platform <> invalid
        if platform.name <> invalid and platform.name <> "" then name = platform.name
        if platform.version <> invalid and platform.version <> "" then version = platform.version
        if platform.model <> invalid and platform.model <> "" then model = platform.model
    end if
    return name + "/" + version + "/" + model
end function

function KissProfileEmpty(platform as Object) as Object
    return {
        schema: KissProfileSchema()
        key: KissProfileKeyFor(platform)
        quotaBytes: 0.0
        quotaSeconds: 0.0
        heldBytes: 0.0
        heldSeconds: 0.0
        firstFrameMs: 0.0
        dropBitrateBps: 0.0
        dropHeight: 0.0
        cleanBitrateBps: 0.0
        cleanHeight: 0.0
        stalls: 0
        sustainedBps: []
        observations: 0
    }
end function

' A deep copy, so a fold cannot reach back into what it was given.
function KissProfileCopy(p as Object) as Object
    ring = []
    if p.sustainedBps <> invalid
        for each v in p.sustainedBps
            ring.push(v)
        end for
    end if
    return {
        schema: p.schema
        key: p.key
        quotaBytes: KissProfileNum(p.quotaBytes)
        quotaSeconds: KissProfileNum(p.quotaSeconds)
        heldBytes: KissProfileNum(p.heldBytes)
        heldSeconds: KissProfileNum(p.heldSeconds)
        firstFrameMs: KissProfileNum(p.firstFrameMs)
        dropBitrateBps: KissProfileNum(p.dropBitrateBps)
        dropHeight: KissProfileNum(p.dropHeight)
        cleanBitrateBps: KissProfileNum(p.cleanBitrateBps)
        cleanHeight: KissProfileNum(p.cleanHeight)
        stalls: Int(KissProfileNum(p.stalls))
        sustainedBps: ring
        observations: Int(KissProfileNum(p.observations))
    }
end function

' A missing number is zero, exactly as the reference's `|| 0` makes it.
'
' NOT Cdbl(). THAT TRUNCATED, and it did so silently: KissProfileNum(1.2)
' returned 1, and because the conformance runner compares both sides through
' this same helper, every fixture with a FRACTIONAL expectation was passing
' vacuously - 1 against 1. The suite looked green and was checking nothing
' about the one branch that produces a non-integer, which is the byte ceiling
' scaled to a stream's bitrate: the whole point of the module.
'
' Found because the runner printed "cap 1s" where the other three ports print
' "cap 1.2s", which is the only reason anybody looked. A gate whose output
' disagrees with its siblings is worth chasing even when it says ok.
'
' Multiplying by a double literal promotes without converting, which is what
' Cdbl was supposed to do.
function KissProfileNum(v as Dynamic) as Dynamic
    if v = invalid then return 0.0#
    t = type(v)
    if t = "roString" or t = "String" then return 0.0#
    return v * 1.0#
end function

' Bytes, exact if the caller counted them, derived if it knew the bitrate, and
' absent otherwise. NEVER guessed from a default bitrate: a wrong bitrate here
' produces a wrong cap that looks measured.
function KissProfileBytesOf(o as Object) as Dynamic
    bytes = KissProfileNum(o.bytes)
    if bytes > 0 then return bytes
    seconds = KissProfileNum(o.seconds)
    bitrate = KissProfileNum(o.bitrateBps)
    if seconds > 0 and bitrate > 0 then return seconds * bitrate / 8.0#
    return 0.0#
end function

' Fold one observation into a profile and return a NEW profile.
'
' observation = { kind: "quota" | "held" | "decode" | "stall" | "throughput"
'                       | "firstFrame", ... }
'
' An observation that does not meet the bar for its kind is DISCARDED rather
' than recorded weakly, and the call still counts as an observation so a caller
' can see that something was offered and rejected.
function KissProfileLearn(profile as Object, observation as Object, platform as Object) as Object
    key = KissProfileKeyFor(platform)

    ' A profile for a different device - or a different firmware on the same
    ' device - is not evidence about this one. Replaced rather than merged,
    ' because merging two devices' caps produces a number that describes
    ' neither.
    p = profile
    stale = (p = invalid)
    if not stale then stale = (p.schema <> KissProfileSchema())
    if not stale then stale = (p.key <> key)
    if stale then p = KissProfileEmpty(platform)

    folded = KissProfileCopy(p)
    folded.schema = KissProfileSchema()
    folded.key = key
    folded.observations = folded.observations + 1

    if observation = invalid then return folded
    o = observation
    kind = o.kind
    bytes = KissProfileBytesOf(o)
    seconds = KissProfileNum(o.seconds)

    if kind = "quota" and (bytes > 0 or seconds > 0)
        ' HARD EVIDENCE, AND IT ONLY EVER LOWERS. The set failed here; that it
        ' once managed more proves nothing about now, because the earlier run
        ' may simply have been a quieter scene at a lower bitrate.
        if bytes > 0
            if folded.quotaBytes > 0
                if bytes < folded.quotaBytes then folded.quotaBytes = bytes
            else
                folded.quotaBytes = bytes
            end if
            if folded.heldBytes >= folded.quotaBytes then folded.heldBytes = 0.0
        end if
        if seconds > 0
            if folded.quotaSeconds > 0
                if seconds < folded.quotaSeconds then folded.quotaSeconds = seconds
            else
                folded.quotaSeconds = seconds
            end if
            ' A failure at or below what we believed the set could hold means
            ' that belief was wrong.
            if folded.heldSeconds >= folded.quotaSeconds then folded.heldSeconds = 0.0
        end if

    else if kind = "held" and (bytes > 0 or seconds > 0)
        ' SOFT EVIDENCE, AND IT ONLY EVER RAISES - and never past a known
        ' failure. "It did not break this time" is the weakest claim in
        ' streaming.
        if bytes > 0
            if bytes > folded.heldBytes then folded.heldBytes = bytes
            if folded.quotaBytes > 0 and folded.heldBytes >= folded.quotaBytes
                folded.heldBytes = folded.quotaBytes
            end if
        end if
        if seconds > 0
            if seconds > folded.heldSeconds then folded.heldSeconds = seconds
            if folded.quotaSeconds > 0 and folded.heldSeconds >= folded.quotaSeconds
                folded.heldSeconds = folded.quotaSeconds
            end if
        end if

    else if kind = "decode" and KissProfileNum(o.totalFrames) >= KissProfileDecodeMinFrames()
        ' A DECODE OBSERVATION IS A RATIO, AND A RATIO NEEDS FRAMES. Below the
        ' floor it is discarded entirely rather than recorded weakly: there is
        ' no "soft" version of a ceiling that can never be raised again.
        dropped = KissProfileNum(o.droppedFrames)
        total = KissProfileNum(o.totalFrames)
        bitrate = KissProfileNum(o.bitrateBps)
        height = KissProfileNum(o.height)
        ratio = 0.0
        if dropped > 0 then ratio = dropped / total

        if ratio > KissProfileDropRatio()
            ' HARD EVIDENCE. This set failed to decode this rendition.
            if bitrate > 0
                if folded.dropBitrateBps > 0
                    if bitrate < folded.dropBitrateBps then folded.dropBitrateBps = bitrate
                else
                    folded.dropBitrateBps = bitrate
                end if
                ' A drop at or below a believed clean rendition means that
                ' belief was wrong, exactly as a quota failure invalidates a
                ' held depth.
                if folded.cleanBitrateBps >= folded.dropBitrateBps then folded.cleanBitrateBps = 0.0
            end if
            if height > 0
                if folded.dropHeight > 0
                    if height < folded.dropHeight then folded.dropHeight = height
                else
                    folded.dropHeight = height
                end if
                if folded.cleanHeight >= folded.dropHeight then folded.cleanHeight = 0.0
            end if
        else
            ' SOFT EVIDENCE, AND IT MAY NEVER REACH A KNOWN FAILURE.
            if bitrate > folded.cleanBitrateBps then folded.cleanBitrateBps = bitrate
            if folded.dropBitrateBps > 0 and folded.cleanBitrateBps >= folded.dropBitrateBps
                folded.cleanBitrateBps = 0.0
            end if
            if height > folded.cleanHeight then folded.cleanHeight = height
            if folded.dropHeight > 0 and folded.cleanHeight >= folded.dropHeight
                folded.cleanHeight = 0.0
            end if
        end if

    else if kind = "stall"
        ' Counted, never decremented. A set that has stalled is a set that can
        ' stall, and a session that did not is not evidence it has stopped.
        folded.stalls = folded.stalls + 1

    else if kind = "throughput" and KissProfileNum(o.bps) > 0
        ' The last few sessions, oldest dropped. A ring and not a mean, because
        ' a mean cannot forget a network the viewer has moved off.
        folded.sustainedBps.push(KissProfileNum(o.bps))
        while folded.sustainedBps.count() > KissProfileThroughputHistory()
            folded.sustainedBps.shift()
        end while

    else if kind = "firstFrame" and KissProfileNum(o.ms) > 0
        ms = KissProfileNum(o.ms)
        if folded.firstFrameMs > 0
            if ms < folded.firstFrameMs then folded.firstFrameMs = ms
        else
            folded.firstFrameMs = ms
        end if
    end if

    return folded
end function

' The numbers a player actually uses, FOR THE STREAM IT IS ABOUT TO PLAY.
'
' BYTES FIRST, ALWAYS. A television's buffer limit is a memory limit, so it is
' measured in bytes; the harness measures at 200kbps, where sixty seconds is
' roughly two seconds of a 6Mbps programme. Carrying that 60 forward as a
' seconds-cap would be thirty times wrong in the direction that breaks
' televisions, which is why this takes a bitrate at all.
function KissProfileFacts(profile as Object, platform as Object, context as Object) as Object
    bitrateBps = 0.0
    if context <> invalid then bitrateBps = KissProfileNum(context.bitrateBps)

    p = profile
    bad = (p = invalid)
    if not bad then bad = (p.schema <> KissProfileSchema())
    if not bad and platform <> invalid then bad = (p.key <> KissProfileKeyFor(platform))
    if bad
        ' UNKNOWN IS NOT UNLIMITED. contracts/buffer treats a cap of 0 as "not
        ' measured" and applies its own preference, which is the right default
        ' for a set nobody has tested.
        return KissProfileDecorate(invalid, 0.0, "none", 0.0)
    end if

    ' EVERY FIELD THROUGH KissProfileNum, because a stored profile is allowed
    ' to be partial. The reference writes `p.quotaBytes || 0`; BrightScript has
    ' no such operator and comparing Invalid to a number is a runtime error
    ' rather than a false - which the conformance runner found on the one
    ' fixture that supplies a profile with most of its fields missing.
    quotaBytes = KissProfileNum(p.quotaBytes)
    quotaSeconds = KissProfileNum(p.quotaSeconds)
    heldBytes = KissProfileNum(p.heldBytes)
    heldSeconds = KissProfileNum(p.heldSeconds)
    firstFrameMs = KissProfileNum(p.firstFrameMs)

    if quotaBytes > 0 and bitrateBps > 0
        cap = KissProfileRound3(quotaBytes * KissProfileSafety() / (bitrateBps / 8.0#))
        return KissProfileDecorate(p, cap, "measured", firstFrameMs)
    end if

    ' Seconds, with no way to re-scale them. Honest but weaker, and SAID to be
    ' weaker: a caller that cannot tell these apart will eventually trust a
    ' 200kbps measurement on a 6Mbps stream.
    if quotaSeconds > 0
        cap = KissProfileRound3(quotaSeconds * KissProfileSafety())
        return KissProfileDecorate(p, cap, "measured-seconds", firstFrameMs)
    end if

    ' Never seen it fail. That is not a cap, and inventing one from a success
    ' would be exactly the overconfidence to avoid.
    confidence = "none"
    if heldBytes > 0 or heldSeconds > 0 then confidence = "held"
    return KissProfileDecorate(p, 0.0#, confidence, firstFrameMs)
end function

' The facts that do not depend on which memory-cliff branch answered. Separate
' because they are about different hardware: the cliff is memory, these are the
' decoder, the history of stalls and what the line did last time. So the decode
' facts carry their own word for how well they are known.
function KissProfileDecorate(p as Object, cap as Dynamic, confidence as String, firstFrameMs as Dynamic) as Object
    dropB = 0.0
    dropH = 0.0
    cleanB = 0.0
    cleanH = 0.0
    stalls = 0
    ring = []
    if p <> invalid
        dropB = KissProfileNum(p.dropBitrateBps)
        dropH = KissProfileNum(p.dropHeight)
        cleanB = KissProfileNum(p.cleanBitrateBps)
        cleanH = KissProfileNum(p.cleanHeight)
        stalls = Int(KissProfileNum(p.stalls))
        if p.sustainedBps <> invalid then ring = p.sustainedBps
    end if

    decodeConfidence = "none"
    if dropB > 0 or dropH > 0
        decodeConfidence = "measured"
    else if cleanB > 0
        decodeConfidence = "clean-so-far"
    end if

    ' THE LOWEST OF THE LAST FEW SESSIONS, not the mean and not the latest. An
    ' optimistic startup rendition costs a stall in the first seconds of a
    ' programme, which is the most visible stall there is; a pessimistic one
    ' costs one upshift, which the viewer does not see. The two errors are not
    ' the same size, so the fold is not symmetric.
    startup = 0.0
    for each v in ring
        value = KissProfileNum(v)
        if value > 0
            if startup = 0 or value < startup then startup = value
        end if
    end for

    return {
        deviceAheadCap: cap
        confidence: confidence
        firstFrameMs: firstFrameMs
        decodeDropBitrateBps: dropB
        decodeDropHeight: dropH
        decodeCleanBitrateBps: cleanB
        decodeConfidence: decodeConfidence
        decodePeakBitRate: KissProfileCeiling(dropB, cleanB)
        decodeMaxHeight: KissProfileCeiling(dropH, cleanH)
        stalls: stalls
        startupBps: startup
        sessions: ring.count()
    }
end function

' AN EXCLUSIVE "drops at or above here" BECOMES AN INCLUSIVE "allow up to here".
'
' contracts/abr's decode restriction excludes a rendition at or above the one
' that dropped, which is exact and needs the ladder. A framework ceiling has no
' ladder and admits everything at or below a number, so the forms are not
' interchangeable and the conversion happens once - here - rather than in each
' client.
'
' Carried on this stack even though nothing applies it: no lever has been found
' on the Video node, and a port that quietly omitted a fact the other three
' compute would be a port that drifts. contracts/abr says so.
function KissProfileCeiling(drop as Dynamic, clean as Dynamic) as Dynamic
    if drop <= 0 then return 0.0#
    if clean > 0 and clean < drop then return clean
    ' Cdbl, because BrightScript narrows an integer literal subtraction to
    ' Float and this function promises a Double. The one unit is exact either
    ' way; the type is what the declaration insists on.
    return Cdbl(drop) - Cdbl(1)
end function

' Three decimals, matching the reference's toFixed(3). The fixtures compare
' exact numbers, so the rounding is part of the contract rather than a
' presentation detail.
function KissProfileRound3(n as Dynamic) as Dynamic
    scaled = n * 1000.0#
    if scaled >= 0
        rounded = Int(scaled + 0.5)
    else
        rounded = -Int(-scaled + 0.5)
    end if
    return Cdbl(rounded) / 1000.0#
end function
