' The OTNet mint, on Roku.
'
' A hand port of platforms/harness/otnet.js, and it must stay one. The rule
' in contracts/playback-negotiation is that a client sends a hint and obeys
' the answer: it does not decide the protocol and it does not guess the key
' system. Both come back in the response and are read, not assumed.
'
' NOTHING HERE IS EVER PRINTED: not the api key, not the session token, not
' the licence url that carries it. Sizes and counts only.

sub init()
    m.top.functionName = "run"
end sub

sub run()
    cfg = readConfig()
    if cfg = invalid
        m.top.result = { ok: false, error: "no OTNet key. Put one in platforms/harness/local-config.js; ./build.sh roku stages it." }
        return
    end if

    base = cfg.baseUrl
    if base = invalid or base = "" then base = "https://otnet.io"

    payload = {}
    wanted = m.top.contentId
    if wanted = invalid or wanted = "" then wanted = cfg.contentId
    payload.AddReplace("contentId", wanted)
    payload.AddReplace("protocol", "dash")
    body = FormatJson(payload)
    ' The content id is public - it is in platforms/demo-items.json - and the
    ' key is not in here, so this line is safe to print and settles whether
    ' BrightScript mangled the request.
    print "KissRoku: mint body " + body

    xfer = CreateObject("roUrlTransfer")
    xfer.SetCertificatesFile("common:/certs/ca-bundle.crt")
    xfer.InitClientCertificates()
    xfer.SetUrl(base + "/api/v1/playback/vod/mint")
    xfer.AddHeader("Content-Type", "application/json")
    xfer.AddHeader("X-Api-Key", cfg.apiKey)
    xfer.EnableEncodings(true)

    port = CreateObject("roMessagePort")
    xfer.SetMessagePort(port)
    xfer.AsyncPostFromString(body)

    msg = wait(30000, port)
    if type(msg) <> "roUrlEvent"
        m.top.result = { ok: false, error: "mint timed out" }
        return
    end if

    code = msg.GetResponseCode()
    if code < 200 or code >= 300
        ' The body explains a refusal better than the code does, but it can
        ' carry detail worth not repeating, so only the code travels.
        c = Str(code)
        ' The body explains a refusal far better than the status does - 402
        ' paywall, 403 rating, 404 wrong publisher, 422 unsupported. Carry
        ' the service's own words and nothing else from the payload.
        detail = ""
        err = ParseJson(msg.GetString())
        if err <> invalid
            if err.error <> invalid then detail = " " + err.error
            if err.reason <> invalid then detail = detail + " (" + err.reason + ")"
        end if
        m.top.result = { ok: false, error: "mint HTTP " + c.Trim() + detail }
        return
    end if

    doc = ParseJson(msg.GetString())
    if doc = invalid or doc.playback = invalid
        m.top.result = { ok: false, error: "mint response has no playback block" }
        return
    end if

    pb = doc.playback
    if pb.masterUrl = invalid or pb.masterUrl = ""
        m.top.result = { ok: false, error: "mint response has no masterUrl" }
        return
    end if

    token = pb.sessionToken
    if token = invalid then token = doc.sessionToken

    licence = invalid
    if token <> invalid
        licence = base + "/api/v1/playback/drm/license?token=" + token + "&system=widevine"
    end if

    breaks = []
    if pb.adbreaks <> invalid and pb.adbreaks.breaks <> invalid
        for each b in pb.adbreaks.breaks
            ' skippable travels because the badge says so on every other
            ' client, and a badge that cannot say it is a badge that differs
            ' between devices for no reason. contracts/demo-layout.
            breaks.Push({ startTime: b.startTime, duration: b.duration, type: b.type, skippable: b.skippable })
        end for
    end if

    ' Scrub thumbnails, when the mint built a BIF for this title. Keyed by
    ' SOURCE time, so it is never handed a playhead value.
    ' contracts/thumbnail-scrubbing.
    bif = invalid
    meta = invalid
    if pb.resources <> invalid
        if pb.resources.bif <> invalid then bif = pb.resources.bif
        ' The metadata sidecar carries the chapters. Keyed by SOURCE time
        ' like the BIF, and converted the OPPOSITE way round.
        if pb.resources.metadata <> invalid then meta = pb.resources.metadata
    end if

    m.top.result = {
        ok: true
        title: doc.title
        bifUrl: bif
        metadataUrl: meta
        url: pb.masterUrl
        protocol: pb.protocol          ' the server's decision, read back
        encrypted: (pb.drm <> invalid)
        licenceUrl: licence            ' never printed
        breaks: breaks
    }
end sub

' local-config.json is staged into the channel by ./build.sh roku and is
' gitignored, exactly as on every other packaged target.
function readConfig() as object
    raw = ReadAsciiFile("pkg:/local-config.json")
    if raw = "" then return invalid
    cfg = ParseJson(raw)
    if cfg = invalid then return invalid
    if cfg.apiKey = invalid or cfg.apiKey = "" then return invalid
    return cfg
end function
