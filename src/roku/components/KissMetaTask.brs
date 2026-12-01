' Chapters from the OTNet sidecar metadata. See KissMetaTask.xml.
'
' Shape, verified against the live sidecar on 2026-12-01:
'
'   { "sections": [ { "title": ..., "items": [ { "title", "time",
'                                                "duration" } ] } ] }
'
' The sections are the GROUPING and the items are the chapters, so this walks
' two levels and flattens. A section title is not a chapter mark - drawing
' one would put a mark where no chapter starts.

sub init()
    m.top.functionName = "run"
end sub

sub run()
    url = m.top.metadataUrl
    if url = invalid or url = ""
        m.top.result = { ok: false, chapters: [] }
        return
    end if

    xfer = CreateObject("roUrlTransfer")
    xfer.SetCertificatesFile("common:/certs/ca-bundle.crt")
    xfer.InitClientCertificates()
    xfer.SetUrl(url)
    xfer.EnableEncodings(true)

    body = xfer.GetToString()
    if body = invalid or body = ""
        m.top.result = { ok: false, chapters: [] }
        return
    end if

    doc = ParseJson(body)
    if doc = invalid or doc.sections = invalid
        ' A title with no chapters shows none. Not an error - the contract is
        ' explicit that a seek bar with no marks is fine and one that errors
        ' is not.
        m.top.result = { ok: true, chapters: [] }
        return
    end if

    out = []
    for each section in doc.sections
        if section <> invalid and section.items <> invalid
            for each it in section.items
                if it <> invalid and it.title <> invalid and it.time <> invalid
                    out.Push({ title: it.title, sourceTime: it.time })
                end if
            end for
        end if
    end for

    m.top.result = { ok: true, chapters: out }
end sub
