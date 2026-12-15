---
name: mediatailor
description: >
  AWS Elemental MediaTailor with client-side reporting. Read this before
  touching a session initialisation URL, manifestUrl, trackingUrl, an avail,
  a beacon, a quartile, or anything that fires an impression. Also read it
  before adding a seek restriction, when adverts play but nobody is billed,
  when a beacon fires twice, and when a live tracking refresh moves a break
  under the playhead.
---

# MediaTailor

**Server-side insertion.** The manifest MediaTailor returns already has the
adverts stitched into it, so the playhead is **stitched time** and every
indexed sidecar converts through
[TimeBase](../thumbnail-scrubbing/SKILL.md). That makes it the same shape as
the OTNet path this repository already plays, and the **opposite** of the IMA
path — [client-side-ads](../client-side-ads/SKILL.md) has the inversion and it
applies here unchanged.

Two things are specific to MediaTailor, and both are ways to fail silently.

## 1. The session URL replaces the manifest

> **A MediaTailor player is never handed a content manifest.** It POSTs to a
> session initialisation endpoint and plays the `manifestUrl` that comes back.

That manifest is the one MediaTailor has stitched this viewer's adverts into
and bound to this session. Playing the origin's own manifest instead returns
**the programme with no adverts in it** — which plays perfectly, looks like
success, and is the commonest way to get this wrong.

The response also carries `trackingUrl`. Both are frequently relative to the
endpoint and are resolved against it.

**A missing `trackingUrl` is not an error.** It means the deployment is
configured for server-side reporting: MediaTailor fires the beacons itself and
the player simply has nothing to report. The adverts still play.

**When SSAI is off, nothing above happens.** Standard HLS and DASH playback is
untouched — no session, no tracking, no seek wall. The tracker is null and
every other path behaves exactly as it did.

### `reportingMode`, and the hybrid answer

Set at session initialisation, in the POST body, and **immutable for the
session**:

| `reportingMode` | Who beacons | `trackingUrl` |
|---|---|---|
| `client` (AWS default) | **the player** | yes |
| `server` | **MediaTailor** | **yes, still** |

That second row is the useful one, and AWS names it **hybrid mode**:
MediaTailor fires the beacons and the player *still reads the tracking
document* to drive pods, countdowns, advert numbering and the seek wall.

**On an old television that is usually the better trade.** The UI is
identical either way, and nobody's revenue depends on whether a 2016 WebKit
managed an image request. The player sets `report: false` and everything else
behaves exactly as before.

**Never do both.** Firing from the player while MediaTailor is also reporting
doubles every impression, and an over-count is fraud where an under-count is
only a loss.

The one exception: **SGAI sessions return no `trackingUrl` at all** — tracking
arrives in the `TRACKING` section of each asset list instead. Not implemented
here.

## 2. With client-side reporting, the player is the one that bills

MediaTailor does **not** fire the advertisers' beacons. It hands over a
tracking document and the player fires impression and quartile beacons at the
right moments. Get it wrong and **the stream plays beautifully while nobody
gets paid** — a failure with no symptom, which is the only kind that survives
to production.

### The rules

- **Quartiles are fractions of the ADVERT, not of the break.** A 30s pod of
  three 10s adverts has twelve quartile events, not four. Reporting the
  break's quartiles bills three advertisers for one set of moments.
- **Reporting is driven by the playhead, never a timer.** A pause or a stall
  advances no content time and therefore fires nothing — correct for free,
  with no rule needed to say so.
- **A seek is not a watch.** A jump from 10s to 400s did not watch what it
  skipped, so it fires nothing. Reporting it as seen is the error that ends a
  contract.
- **Every beacon fires at most once**, keyed by advert and event. Rewinding
  and rewatching a break bills nobody twice.
- **An advert with no declared beacons is still a lifecycle moment.** Not
  every advert declares every event; the host still needs to know one started,
  so the moment is emitted with an empty url list rather than skipped.
- **A pod boundary is one instant.** At the end of advert two, advert two
  completes and advert three starts at the same timestamp, because a stitched
  pod has no gap. The completion must be reported before the start, or a
  report reads as two overlapping adverts.
- **An advert with no duration is dropped.** Every quartile would land on the
  same instant and fire six beacons for something nobody saw. One advert is
  survivable; the break is not abandoned.
- **The wire spells things its own way.** `StartTimeInSeconds` is
  **capitalised** in AWS's responses, and `midpoint` arrives as
  `secondQuartile` in their own documented examples. Reading only the
  obvious spelling parses every advert as starting at zero — the whole break
  stacked on the first frame, every beacon due at once — and silently fires
  nothing for half of every advert. **Both bugs were in this module until the
  AWS documentation was read against it**, and neither was visible to any
  test here, because the fixtures had been written from the same memory as
  the parser. A host is told one vocabulary whatever the wire used.
- **Never log a beacon or tracking URL.** They carry session and advert
  identifiers in the query string — the same rule as a licence URL in
  [CLAUDE.md](../../CLAUDE.md#non-negotiables). Counts are safe to log; urls
  are not.
- **Beacons go out as images, and failure is ignored.** Advertiser hosts
  rarely send permissive CORS headers, so a blocked XHR is a beacon that did
  not fire. Nothing is read back and nothing is retried: **a dead advertiser
  host must never interrupt a programme.**

## Seeking

An unwatched break is a wall. Seeking past one lands at **the start of it**,
and seeking *into* one also lands at its start — "you may not skip an
unwatched break" has to mean you cannot skip into the middle of one either.

Backwards is always free, and a break already watched stops being a wall:
otherwise a viewer who rewinds is held hostage by an advert they already sat
through.

It lands rather than refuses, because a refused seek looks like a broken
remote.

## Live

The tracking endpoint only ever describes the window it can see. Avails appear
as they are decided, pods fill in as each advert is chosen, and avails vanish
as the window slides past them. So a refresh **merges** rather than replaces:

- newer data wins for anything still present, and anything absent stays absent
- **an avail being watched does not have its timing moved underneath the
  playhead** — the badge would jump, the countdown would lie and the seek wall
  would move. Its pod may still grow.
- the fired-beacon set is never touched by a refresh. A naive replace re-fires
  everything and bills an advertiser twice for one viewing.

Refresh timers belong to the load's `Session`
([contracts/scheduler](../scheduler/SKILL.md)), so a live refresh cannot
outlive a channel change — which is exactly the failure Decision 2 exists for.

## Nothing new is invented

Breaks come out as `{ at, dur }` — what the segmented timeline already draws
and what TimeBase already converts through. The badge state is the one
[AdBadge](../demo-layout/SKILL.md) already renders, so countdown and
"advert 2 of 3, break 1 of 4" come for free and read identically to the OTNet
path. **A second way to describe an advert would be a second way to get it
wrong.**

## Enforcement

| Check | Enforces | Command |
|---|---|---|
| 19 fixtures | parsing including AWS's own spellings, beacon timing, badge state, seeking, live merge | `./build.sh mediatailor` |
| 4 properties | every beacon fires exactly once across a playthrough, every quartile fires, rewatching fires nothing, no seek overshoots | same |

The properties are the ones that cost money, and a fixture table can only
sample them.

## Driven end to end in a browser, 2026-12-15

Not against AWS — against a stubbed session endpoint and tracking document in
Chrome, with the beacon sink captured. The whole chain ran: POST, relative
urls resolved absolute, tracking parsed, playhead walked through the break at
250ms a tick exactly as `tick()` does.

```
session     -> manifestUrl https://…/v1/m/stitched.mpd
               trackingUrl https://…/v1/tracking/abc
log         -> "mediatailor: 1 break(s), 2 advert(s)"      (counts, never urls)
badge  22s  -> advert 1/2, break 1/1, 8s left, midroll
badge  34s  -> advert 2/2, break 1/1, 6s left, midroll
beacons     -> impA, q1A, mpA, q3A, cA, impB, cB           (7, in order, once each)
lifecycle   -> impression/start/firstQuartile/midpoint/thirdQuartile/complete
               for both adverts, then breakComplete
timeline    -> { at: 20, dur: 20 }                         (what the bar draws)
```

Then the three that cost money if they are wrong:

| | |
|---|---|
| rewinding and rewatching the whole break | **0 further beacons** (7 before, 7 after) |
| a seek straight across the break | **0 beacons** |
| seeking past the unwatched break | lands at **20**, its start |
| the same seek once watched | **60**, the wall is gone |

And with no `mediatailor.sessionUrl` configured the demo item is hidden and
nothing else changes, which is the whole of "standard HLS and DASH playback is
preserved when SSAI is off".

## What is NOT done

- **No run against a real MediaTailor endpoint.** Everything above is checked
  against fixtures built from the documented response shape, and the module
  has never spoken to AWS. Until a dated run says otherwise this is a client
  that should work rather than one that does — the same rule as any device
  marked Verified.
- **`mse` only.** `avplayer`, `exoplayer` and `roku` hide the demo item
  rather than playing it; none has a MediaTailor path, and the reporting rules
  above would need hand porting to each.
- **DASH only in the harness**, because that is all its loader does. An HLS
  `manifestUrl` is reported as unplayable here rather than attempted.
- **No `nonLinearAdsList`.** Companion and overlay adverts are parsed over and
  ignored, as are `adVerifications` — viewability JavaScript is a dependency
  and a sandbox question, not a parsing one.
- **No `GetTracking` paging.** A wide live window can return more beacons
  than a constrained player wants, and AWS pages them with `NextToken`. This
  reads the whole document every time.
- **No ad ID decoration.** AWS can mark each advert in the manifest so a
  player calls the tracking endpoint on an event rather than polling, which
  is strictly better on an old television. Polling is what is implemented.
- **The seek rule is one policy, not a choice.** Some deployments only
  restrict live, or only the first play. There is no way to configure it yet.
