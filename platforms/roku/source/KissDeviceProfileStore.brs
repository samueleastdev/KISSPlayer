' Where this channel keeps what the device has taught the player.
'
' THE HOST HOLDS STORAGE, NOT THE PLAYER. contracts/player-api permits exactly
' one thing to be asked of an application - where the device keeps files -
' because that is the one thing a player cannot derive. KissDeviceProfile.brs
' is a pure fold with no registry reads in it, so this is the Roku half of what
' platforms/harness/device-store.js is on the web, DeviceProfileStore.swift is
' on Apple and DeviceProfileStore.java is on Android.
'
' DELIBERATELY TINY AND DELIBERATELY FORGIVING, the same way the other three
' are: a profile that cannot be read is the same as a device nobody has tested,
' which is a supported state rather than an error. Every failure path returns
' invalid and every write failure is ignored, because a corrupt profile must
' not stop playback.
'
' FLAT REGISTRY KEYS, NOT A DOCUMENT. roRegistrySection stores strings, and the
' fold's shape is small and fixed - so a field added to the fold and forgotten
' here reads back as zero, which is the safe direction: unknown rather than
' wrong. The same trade the Android store makes with SharedPreferences, and for
' the same reason.
'
' THE REGISTRY IS SMALL AND SHARED. Roku gives a channel 16KB in total, so this
' writes one short string per field and nothing else; a JSON document of the
' whole profile would be most of a kilobyte for no gain.

function KissProfileStoreSection() as Object
    return CreateObject("roRegistrySection", "kiss.deviceProfile")
end function

' What this device taught us before, or invalid.
function KissProfileStoreLoad(platform as Object) as Object
    section = KissProfileStoreSection()
    if section = invalid then return invalid

    prefix = KissProfileKeyFor(platform) + "."
    if not section.Exists(prefix + "schema") then return invalid

    p = {
        schema: section.Read(prefix + "schema")
        key: section.Read(prefix + "key")
        quotaBytes: KissProfileStoreNum(section, prefix + "quotaBytes")
        quotaSeconds: KissProfileStoreNum(section, prefix + "quotaSeconds")
        heldBytes: KissProfileStoreNum(section, prefix + "heldBytes")
        heldSeconds: KissProfileStoreNum(section, prefix + "heldSeconds")
        firstFrameMs: KissProfileStoreNum(section, prefix + "firstFrameMs")
        dropBitrateBps: KissProfileStoreNum(section, prefix + "dropBitrateBps")
        dropHeight: KissProfileStoreNum(section, prefix + "dropHeight")
        cleanBitrateBps: KissProfileStoreNum(section, prefix + "cleanBitrateBps")
        cleanHeight: KissProfileStoreNum(section, prefix + "cleanHeight")
        stalls: Int(KissProfileStoreNum(section, prefix + "stalls"))
        sustainedBps: []
        observations: Int(KissProfileStoreNum(section, prefix + "observations"))
    }

    ' The throughput ring, oldest first. One delimited string because the
    ' registry has no list and the order is what the ring depends on.
    raw = ""
    if section.Exists(prefix + "sustainedBps") then raw = section.Read(prefix + "sustainedBps")
    if raw <> "" and raw <> invalid
        for each part in raw.Split(",")
            if part <> ""
                v = Val(part)
                ' A corrupt entry is dropped, not a corrupt profile.
                if v > 0 then p.sustainedBps.push(v * 1.0#)
            end if
        end for
    end if
    return p
end function

' Store what this session taught. Best effort, silently.
sub KissProfileStoreSave(profile as Object, platform as Object)
    if profile = invalid then return
    section = KissProfileStoreSection()
    if section = invalid then return

    prefix = KissProfileKeyFor(platform) + "."
    section.Write(prefix + "schema", profile.schema)
    section.Write(prefix + "key", profile.key)
    KissProfileStorePut(section, prefix + "quotaBytes", profile.quotaBytes)
    KissProfileStorePut(section, prefix + "quotaSeconds", profile.quotaSeconds)
    KissProfileStorePut(section, prefix + "heldBytes", profile.heldBytes)
    KissProfileStorePut(section, prefix + "heldSeconds", profile.heldSeconds)
    KissProfileStorePut(section, prefix + "firstFrameMs", profile.firstFrameMs)
    KissProfileStorePut(section, prefix + "dropBitrateBps", profile.dropBitrateBps)
    KissProfileStorePut(section, prefix + "dropHeight", profile.dropHeight)
    KissProfileStorePut(section, prefix + "cleanBitrateBps", profile.cleanBitrateBps)
    KissProfileStorePut(section, prefix + "cleanHeight", profile.cleanHeight)
    KissProfileStorePut(section, prefix + "stalls", profile.stalls)
    KissProfileStorePut(section, prefix + "observations", profile.observations)

    ring = ""
    if profile.sustainedBps <> invalid
        for each v in profile.sustainedBps
            if ring <> "" then ring = ring + ","
            ring = ring + KissProfileStoreStr(v)
        end for
    end if
    section.Write(prefix + "sustainedBps", ring)
    section.Flush()
end sub

sub KissProfileStorePut(section as Object, key as String, value as Dynamic)
    section.Write(key, KissProfileStoreStr(value))
end sub

function KissProfileStoreStr(v as Dynamic) as String
    if v = invalid then return "0"
    s = Str(v)
    return s.Trim()
end function

function KissProfileStoreNum(section as Object, key as String) as Dynamic
    if not section.Exists(key) then return 0.0#
    raw = section.Read(key)
    if raw = invalid or raw = "" then return 0.0#
    return Val(raw) * 1.0#
end function

' The platform triple this channel runs as. The MODEL is what distinguishes a
' Roku Express from a Roku Ultra - very different decoders behind the same
' Roku OS version, and the reason platforms/reports/ carries the model in every
' filename.
function KissProfileStorePlatform() as Object
    info = CreateObject("roDeviceInfo")
    version = "unknown"
    model = "unknown"
    if info <> invalid
        v = info.GetOSVersion()
        if v <> invalid and v.major <> invalid
            version = v.major + "." + v.minor + "." + v.revision
        end if
        m = info.GetModel()
        if m <> invalid and m <> "" then model = m
    end if
    return { name: "roku", version: version, model: model }
end function
