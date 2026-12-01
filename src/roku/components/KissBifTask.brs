' One scrub frame out of a BIF. See KissBifTask.xml.
'
' "Never fetch the whole BIF to show one frame on a constrained device. It is
' an indexed format; read the index, then the frame." - that rule is the
' shape of this file. Three ranged GETs and never the whole object:
'
'   bytes 0-63            the header: magic, count, interval
'   bytes 64-(64+n*8)     the index: (timestamp, absolute offset) per frame
'   bytes off(n)-off(n+1) the one JPEG wanted
'
' The header and index are read once per URL and kept on m, so scrubbing
' costs one ranged GET per frame.

sub init()
    m.top.functionName = "run"
    m.loadedFor = ""
end sub

sub run()
    url = m.top.bifUrl
    if url = invalid or url = ""
        m.top.result = { ok: false, error: "no BIF for this title" }
        return
    end if

    if m.loadedFor <> url
        if not loadIndex(url)
            m.top.result = { ok: false, error: "BIF index unreadable" }
            return
        end if
        m.loadedFor = url
    end if

    ' Which frame covers this SOURCE time. The interval is the BIF's own.
    wanted = m.top.sourceSecs
    if wanted < 0 then wanted = 0
    idx = Int(wanted * 1000.0# / m.intervalMs)
    if idx < 0 then idx = 0
    if idx > m.frameCount - 1 then idx = m.frameCount - 1

    off0# = m.offsets[idx]
    off1# = m.offsets[idx + 1]
    if off1# <= off0#
        m.top.result = { ok: false, error: "BIF frame has no extent" }
        return
    end if

    ' Named by frame, not by a fixed filename: a Poster caches on its uri, so
    ' reusing one name shows the first frame fetched for the rest of the run.
    n = Str(idx)
    path = "tmp:/kiss-scrub-" + n.Trim() + ".jpg"

    ba = fetchRange(url, off0#, off1# - 1, path)
    if ba = invalid
        m.top.result = { ok: false, error: "BIF frame fetch failed" }
        return
    end if

    m.top.result = { ok: true, path: path, frame: idx }
end sub

' The header and the whole index, in two ranged reads.
function loadIndex(url as string) as boolean
    head = fetchRange(url, 0, 63, "tmp:/kiss-bif.head")
    if head = invalid then return false
    if head.Count() < 64 then return false

    ' magic: 0x89 'B' 'I' 'F' 0x0d 0x0a 0x1a 0x0a. Checked rather than
    ' assumed, because a 404 body or an HTML error page is also bytes and
    ' would otherwise be parsed as an index full of nonsense offsets.
    if head[0] <> &h89 then return false
    if head[1] <> &h42 then return false
    if head[2] <> &h49 then return false
    if head[3] <> &h46 then return false

    m.frameCount = Int(u32(head, 12))
    m.intervalMs = u32(head, 16)
    if m.frameCount <= 0 then return false
    if m.intervalMs <= 0 then return false

    ' count + 1 entries: the last is the sentinel whose offset is the end of
    ' the final frame, which is what makes every frame's extent known.
    entries = m.frameCount + 1
    lastByte = 64 + entries * 8 - 1
    body = fetchRange(url, 64, lastByte, "tmp:/kiss-bif.index")
    if body = invalid then return false
    if body.Count() < entries * 8 then return false

    m.offsets = []
    for i = 0 to entries - 1
        m.offsets.Push(u32(body, i * 8 + 4))
    end for
    return true
end function

' A ranged GET into a byte array. Synchronous, which is safe here and only
' here: this runs on a Task thread.
function fetchRange(url as string, startByte as double, upto as double, path as string) as object
    xfer = CreateObject("roUrlTransfer")
    xfer.SetCertificatesFile("common:/certs/ca-bundle.crt")
    xfer.InitClientCertificates()
    xfer.SetUrl(url)
    a = Str(Int(startByte))
    b = Str(Int(upto))
    xfer.AddHeader("Range", "bytes=" + a.Trim() + "-" + b.Trim())

    code = xfer.GetToFile(path)
    ' 206 is the ranged answer and the one expected. 200 means the server
    ' ignored the Range and sent the whole object; the reads below still work
    ' because every offset is absolute, so it is accepted rather than failed.
    if code <> 200 and code <> 206 then return invalid

    ba = CreateObject("roByteArray")
    if not ba.ReadFile(path) then return invalid
    return ba
end function

' Little-endian uint32, accumulated as Double because a BIF's absolute
' offsets run past what a 32-bit signed Integer holds on a long programme.
function u32(ba as object, i as integer) as double
    b0# = ba[i]
    b1# = ba[i + 1]
    b2# = ba[i + 2]
    b3# = ba[i + 3]
    return b0# + b1# * 256.0# + b2# * 65536.0# + b3# * 16777216.0#
end function
