# Probe reports

One committed JSON report per physical device, produced by the harness.

A device row in [`compatibility.md`](../../docs/architecture/compatibility.md)
§4 may only be marked **Verified** when there is a report here for it. Nothing
else counts — not a capability table, not a successful install, not someone
remembering that it worked.

## Adding one

```bash
./build.sh collect          # prints the endpoint; paste into local-config.js
./build.sh tizen run        # then: Capabilities → Conformance → Streams
```

Reports land here automatically, named `<date>-<platform>-<version>-<model>.json`.
Or use the harness's Download button on a device where that works.

Then: commit it, update the matrix row with the date, and turn anything the
device got wrong into a quirk entry with device, firmware and date.

## Safe to commit

Sanitised by construction — no tokens, no licence payloads, no URL query
strings, no request headers. Safe in a public repo and safe to attach to a
public issue.
