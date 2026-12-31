---
name: drm-continuity
description: >
  Keeping one DRM session alive across an advert break. Read this before
  touching an `encrypted` handler, before calling createSession or
  generateRequest, before adding a licence retry, and before assuming an
  SSAI advert is encrypted. Also read it when a television freezes at an ad
  splice, when licence requests multiply during a live event, and when
  `./build.sh drm-continuity` fails.
---

# DRM continuity across a splice

SSAI stitches adverts into an encrypted programme, and **the adverts are very
often clear**. MediaTailor promises nothing either way, so nothing here may
assume they are encrypted. The sequence a television actually sees is:

```
encrypted programme  ->  clear advert  ->  encrypted programme
```

> **An advert break must not buy a licence we already own.**

The second encrypted stretch frequently re-fires `encrypted` with init data
describing keys the CDM already holds. Answering that with a fresh session and
a licence round trip is the expensive mistake: on constrained Tizen and webOS
sets a mid-break renegotiation stalls the hardware decoder, and the stall
lands in the middle of the most valuable inventory of the day.

## What was already right

`drm-min.js` has always deduplicated `encrypted` events by a **fingerprint of
the sorted key ids**, falling back to init-data byte identity when no key id
can be parsed. So a re-fire with identical init data was already free. That is
the foundation this builds on rather than replaces.

## What was missing

It tracked *"have I seen this init data"*, not *"do I hold a usable key"*.
Those differ exactly where it matters:

- A packager may serialise pssh **differently either side of a splice** — a
  different box order, or only one system's box. Same keys, different bytes,
  new session, new licence.
- A session whose licence **failed** was marked seen and never retried.
- An **expired** key could not be distinguished from a healthy one.

## The rules

| Situation | Licence? |
|---|---|
| No keys held for these ids | **yes** |
| Every id already `usable` | **no** — the headline |
| Same keys, different init data bytes | **no** |
| Some ids new, some held | **yes**, reported as *key rotation* |
| A held key `expired` / `released` / `internal-error` | **yes** |
| A held key `output-restricted` | **no** |
| Key ids unparseable, this init data seen before | **no** |
| Key ids unparseable, never seen | **yes** |
| Request budget exhausted | **no** |

**`output-restricted` deliberately does not retry.** The key is fine and the
display is the problem; asking again buys a round trip and a decoder stall to
receive the same answer.

**A broken licence server is not asked once per break for a whole match.**
Each attempt costs a stall on the sets this is written for, so after enough
failures the honest answer is to stop paying for an answer that is not coming.

**Key ids are compared and never logged.** Every reason string names a
situation, never a key — the same rule as a licence payload in
[CLAUDE.md](../../CLAUDE.md#non-negotiables).

## A rendition switch is not a splice, and now it happens mid-period

Every rule above is framed around a **splice**. As of 2026-12-31
[contracts/abr](../abr/SKILL.md) also switches rendition **mid-period**, which
appends a fresh init segment into a live `SourceBuffer` — so the question
"does this cost a licence?" now has a second occasion to be asked, at
arbitrary times rather than four times an hour.

**On the licence axis it is already safe, by inheritance rather than by
design.** The fingerprint is *the sorted key ids*, not anything
rendition-shaped, and a rendition switch within one AdaptationSet normally
reuses the same `default_KID`. So the two headline rows answer it:

| Every id already `usable` | **no licence** |
| Same keys, different init-data bytes | **no licence** |

That is a lucky inheritance and it is worth saying out loud, because nothing
above was *written* for it and no fixture exercises a rendition change. The
rule that makes it work — fingerprint the keys, not the bytes — happens to be
exactly the right rule for a case it was not designed for.

**On the decoder axis the risk is real and the mitigation is in the other
contract.** [What would reset the decoder anyway](#what-would-reset-the-decoder-anyway)
lists *"a codec **profile** change within one family"* as the commonest real
mismatch, and a climb up a ladder is frequently exactly that. So
`contracts/abr` gates a mid-period switch on **codec-string identity** — which
is a stricter test than key continuity and happens to make this section's
worry moot for the cases it allows. A differing-codec switch, which is the one
that would reconfigure a decoder, is still deferred to a period boundary.

**What is NOT established:** that a rendition switch is cheap on a constrained
set. The cost sentence this contract opens with — *"on constrained Tizen and
webOS sets a mid-break renegotiation stalls the hardware decoder"* — assumes
renegotiations are rare. Mid-period switching makes init-segment appends
common. No encrypted stream has been switched mid-period on any hardware, and
`spliceRisk()` is still not called by the loader.

## What would reset the decoder anyway

Key continuity is not the only thing that stalls a set at a splice. A creative
that does not match the programme makes the television tear down and
re-initialise its hardware decoder, whatever the keys are doing.

The packager is supposed to normalise creatives to the live ladder. **A player
cannot stop it when they have not** — but one that *says which mismatch it is
about to hit* turns a mystery freeze into a line in a log, which is the
difference between a support call and a fix. `spliceRisk()` reports:

- a codec **family** change — a different decoder entirely
- a codec **profile** change within one family — the commonest real mismatch,
  because an ad server rarely matches the live encoder's exact profile, and
  still a reconfiguration on many sets
- audio **sample rate** or **channel count** changes — these reset the audio
  decoder on their own and are invisible in any video-only check
- **cenc ↔ cbcs** — not a key change but a different decryption mode, and the
  most expensive transition in the list

**Absent fields mean "not stated", never "changed".** A clear advert states no
scheme and no keys, and treating that as a mismatch would warn on every
ordinary break.

## Protection is declared in two places, and both must be read

A stream can signal its protection in the **init segment** — which the
browser surfaces as an `encrypted` event — or in the **manifest**, as
`cenc:pssh` under a `ContentProtection` element. Usually both. Sometimes only
the manifest.

**This loader read only the first, and for a manifest-only stream that meant
DRM never started at all.** Measured on Axinom's `Manifest_1080p.mpd`,
2026-12-16: twenty `cenc:pssh` elements present, MediaKeys attached, Widevine
access granted, 32 seconds buffered, `readyState 1`, and **zero `encrypted`
events**. The stream simply never played and nothing said why.

`parseMpd` now reads `ContentProtection`:

- the `mp4protection` entry gives the **scheme** (`cenc` or `cbcs`) and
  `cenc:default_KID`
- each `urn:uuid:…` entry gives that system's `cenc:pssh`

and the loader **primes** the exchange with it as soon as a key system is
chosen, routed through the same handler as an `encrypted` event so there is
one code path and one set of rules.

**It also starts the licence exchange earlier** on streams that would have
fired the event anyway — at manifest parse rather than after the first init
segment appends — which is the cheapest startup latency there is to remove.
If the event later fires naming the same keys, the rule above answers *all
keys already held* and nothing is asked twice. The dedupe written for advert
breaks does this for free.

## Telemetry

Prose lines are for a human reading a television's console. **Events are for
counting**, and the count that matters is licence requests per advert break:

| Event | Says |
|---|---|
| `drm.licenceSkipped` | a break cost nothing, and why |
| `drm.sessionCreating` / `drm.sessionCreated` / `drm.sessionFailed` | a session was needed |
| `drm.licenceRequested` / `drm.licenceReceived` | a round trip happened, with sizes |
| `drm.keyStatus` | statuses only, never the ids |
| `breakStarted` / `breakComplete` (MediaTailor) | the splice boundaries to count between |

None carries a key id, a licence payload or a URL.

## Enforcement

| Check | Enforces | Command |
|---|---|---|
| 9 decision fixtures | the table above | `./build.sh drm-continuity` |
| 6 splice fixtures | what counts as a decoder risk | same |
| 4 properties | **twelve advert breaks cost one licence request**, no key id reaches a reason string, `decide()` is pure, and a clear advert is not a mismatch | same |

The first property is the whole point expressed as a number, and it is the
number the mid-break stall gets multiplied by during a live event.

## Measured on a real encrypted SSAI stream, 2026-12-16

Chrome, Widevine, the OTNet `otnet-ssai` title: DASH, encrypted, **four
advert breaks** of 79s at 0s, 155s, 308s and 463s. Played from the start
through the preroll and into content, 106s of playback, 68 segments.

```
DRM manifest declares cenc
DRM priming from the manifest (82 byte pssh for widevine)
DRM encrypted: cenc, 82 bytes init data (no keys held for this init data)
DRM challenge 2 bytes    -> licence server   (service certificate)
DRM challenge 3932 bytes -> licence server   (the licence)
DRM key status: usable
...
DRM licence not needed: all keys already held     <- at the splice
```

| | |
|---|---|
| DRM sessions created | **1** |
| licence requests | **2**, both at startup — a Widevine service certificate exchange and then the licence |
| licence requests at a splice | **0** |
| `drm.licenceSkipped` | **1**, reason *all keys already held* |
| periods appended | 3 — two boundaries crossed in the pipeline |
| breaks crossed by the playhead | 1 of 4 |
| errors, stalls | none |

**This is the rule working on real media rather than on a fixture built to
exercise it.** The player was asked again at the splice, looked at what it
already held, and declined — which is the whole claim.

Two things the measurement itself taught:

- **Two licence POSTs at startup is correct, not a retry.** Widevine asks for
  a service certificate first; a 2-byte challenge followed by a 3932-byte one
  is that exchange, not a failure. A count of licence requests that does not
  know this will report every healthy startup as a double.
- **The ads in this stitch are encrypted under the same key as the
  programme.** So the measurement proves *no renegotiation at a period
  boundary*; it does **not** exercise the encrypted → **clear** → encrypted
  path, which is the shape MediaTailor usually produces and is still
  unmeasured.

## What is NOT done

- **The clear-advert path is still unmeasured.** No stream available here
  stitches *clear* adverts into *encrypted* content, which is the case
  `contracts/mediatailor` says is normal and the one the splice rules were
  written for.
- **`spliceRisk` is not called by the loader yet.** It needs the codec and
  audio parameters of both sides of a splice, and the DASH path currently
  reads them for the content only. The function is checked and the wiring is
  honest about being absent.
- **HLS is not covered at all.** `EXT-X-KEY`, `METHOD=NONE` and
  `EXT-X-DISCONTINUITY` are the HLS spelling of everything above, and the
  `mse` stack has no HLS loader — see
  [playback-negotiation](../playback-negotiation/SKILL.md). Apple's stack
  gets this from AVFoundation and has never been asked whether it keeps a
  session across a splice.
- **No `changeType()` use.** A codec change at a splice would need it, the
  conformance panel probes whether it exists, and nothing calls it.
- **`avplayer`, `exoplayer` and `roku` are unreviewed against this.** Their
  frameworks own the key session, and whether they renegotiate at a splice is
  exactly the kind of thing that differs per platform and has not been asked.
