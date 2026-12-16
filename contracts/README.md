# Contracts

**Read the contract before changing a client. Write the rule back into it
afterwards. Never just change the code.**

| Contract | Governs |
|---|---|
| [probe-contract](probe-contract/SKILL.md) | **The master contract.** What every client must answer, in one shape, and the rule that `null` means "cannot be asked" while `false` means "asked, and no" |
| [client-parity](client-parity/SKILL.md) | What the product does, and which clients do it. Gated |
| [playback-negotiation](playback-negotiation/SKILL.md) | Which protocol a client asks for and which key system it wires up |
| [demo-layout](demo-layout/SKILL.md) | The demo surface, so the difference you notice is the device and not the app |
| [subtitles](subtitles/SKILL.md) | Text tracks, and the timing rule that is the inverse of audio and video |
| [thumbnail-scrubbing](thumbnail-scrubbing/SKILL.md) | Preview frames while scrubbing, and the time base they are indexed by |
| [client-side-ads](client-side-ads/SKILL.md) | Client-side ad insertion with IMA, and the time-base rule it inverts |
| [mediatailor](mediatailor/SKILL.md) | AWS MediaTailor SSAI with client-side reporting: the player fires the beacons. Gated |
| [drm-continuity](drm-continuity/SKILL.md) | Keeping one DRM session alive across an advert break. Gated |
| [resilience](resilience/SKILL.md) | What to do when a request fails: classify, back off with jitter, then degrade. Gated |
| [player-api](player-api/SKILL.md) | The surface an application sees. What the player may ask an embedder to know, and what it must derive |
| [scheduler](scheduler/SKILL.md) | The one streaming loop, and the session that owns every request it starts. Gated |
| [buffer](buffer/SKILL.md) | How deep to hold ahead of the playhead and how much to keep behind. Gated |
| [abr](abr/SKILL.md) | Which rendition, and the throughput estimate behind it. Gated |
| [device-profile](device-profile/SKILL.md) | What a device has already taught us, kept between sessions. Gated |

## Why these exist as prose

**Because the Apple TV client cannot import the web one.** There is no
`WebKit.framework` in the tvOS SDK, so `otnet.js`, `dash-min.js` and
`drm-min.js` have nowhere to run there, and the Swift client hand ports every
decision they encode: how to mint an OTNet session, how to synthesise a
licence URL, what to strip from a URL before recording it, how to split a
timeline into ad blocks. An ExoPlayer client will hand port them a third time.

Those ports do not fail loudly when they drift. They produce a plausible wrong
answer on one platform while the others stay right:

- The Swift client wrote `device.platform`; the collector read
  `capabilities.platform`. The report saved as `device.json` with
  `platform None`. Nothing errored.
- Query-string stripping is implemented **nine times across three languages**
  — JavaScript, Swift and the Python validator. Each copy is one edit away
  from committing a session token to a public repository.
- A FairPlay CKC comes back raw from one server and base64 from another, and
  the difference is invisible until playback silently fails.
- Subtitle cues arrive pre-shifted and must **not** be offset; thumbnail
  frames arrive unshifted and **must** be. Two time bases, opposite rules,
  and both fail by a growing amount rather than at once.

## Clients

| Client | Stack | Lives in | Language |
|---|---|---|---|
| Web harness | `mse` | [`platforms/harness`](../platforms/harness) | ES5, no dependencies |
| Apple TV | `avplayer` | [`platforms/apple`](../platforms/apple) | Swift, AVFoundation |
| Android | `exoplayer` | [`platforms/exoplayer`](../platforms/exoplayer) | Java, Media3 |
| Roku | `roku` | [`platforms/roku`](../platforms/roku) | BrightScript, SceneGraph |

## What is enforced, and what is on trust

A contract with a gate is a standard. A contract without one is a document,
and documents drift.

| Check | Enforces | Command |
|---|---|---|
| Report schema + sanitisation | probe-contract | `./build.sh validate-reports` |
| Capability coverage per client | client-parity | `./build.sh parity` |
| Protocol and key-system pairing | playback-negotiation | **nothing yet** |
| Demo layout | demo-layout | **nothing yet** |
| Subtitle presence per client | subtitles | `./build.sh parity` (presence only, not timing) |
| Thumbnail time-base conversion | thumbnail-scrubbing | `./build.sh conformance` — 25 probes |
| Client-side ad capability per client | client-side-ads | `./build.sh parity` (presence only, not the time base) |
| The shape of the API an app writes against | player-api | `./build.sh api-shape` (token evidence, not API quality) |
| What the loop fetches next | scheduler | `./build.sh scheduler` (decision logic; not that a client asks it) |
| How deep to buffer | buffer | `./build.sh buffer` (targets; not that a client applies them) |
| Which rendition | abr | `./build.sh abr` (policy; not that a client switches) |
| What a device taught us | device-profile | `./build.sh profile` (the fold; not that a client stores one) |
| MediaTailor beacons and seeking | mediatailor | `./build.sh mediatailor` (logic; never run against AWS) |
| Licences across a splice | drm-continuity | `./build.sh drm-continuity` (logic; never run against an encrypted SSAI stream) |
| Failure and recovery | resilience | `./build.sh resilience` (mse only; the other three are unreviewed) |

The two gaps are real and named in their own contracts rather than left
implied. The next gate worth building is one that fails when a client decides
something the server already decided — grep-able, because the symptom is a
hardcoded `"dash"` or `"hls"` that is never compared against the response's
`playback.protocol`.
