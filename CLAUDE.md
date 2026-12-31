# KissPlayer

A lightweight, production-grade adaptive streaming player (DASH + HLS) built
around the KISS principle. Open source.

Repository: <https://github.com/samueleastdev/KISSPlayer>

**KissPlayer is not a web player.** One player to rule them all: a single
common API, a native implementation behind it per playback stack, and the
platform decides which one it gets. Every platform is in scope — televisions,
operator boxes, consoles, phones, sticks — not just the ones with a browser.
An app embeds KissPlayer and calls that API; it never implements playback
itself.

| Stack | Lives in | Covers |
|---|---|---|
| `mse` | `src/` (TypeScript) | Smart TVs, operator boxes, consoles, browsers |
| `avplayer` | `src/apple/` (Swift) | Apple TV, iPhone, iPad — tvOS has no WebKit, so this is the only option there |
| `exoplayer` | `src/exoplayer/` (Media3, Java) | Android TV, Google TV, Fire TV, Android phones |
| `roku` | `src/roku/` (BrightScript) | Roku — its own player, no MSE and no JavaScript |

**Current state, honestly.** All four stack folders exist and all four hold
real playback code. None of them is the player the
[proposal](docs/architecture/README.md) describes, but `src/web/` is no
longer the dumb sequential loader it started as: it has one scheduler loop,
buffer targets, a retry policy, a device profile, and a **modular ABR** —
an estimator, four switchable restrictions, two named strategies and a
per-device choice between them ([`docs/abr.md`](docs/abr.md),
[`contracts/abr`](contracts/abr/SKILL.md)). `src/apple/` is the most complete
client — scrub thumbnails, subtitles, chapters and a full-screen player.
`src/exoplayer/` and `src/roku/` hold the playback decisions for their stacks
and little else - though `src/exoplayer/`, `src/apple/` and `src/roku/` now also carry
contract-checked ports of the device profile - all four stacks held to the
same fixtures, three of them learning and storing from real playback - plus
ports of the retry policy on two ([`docs/architecture/portable-learning.md`](docs/architecture/portable-learning.md)). The TypeScript under `src/core/` and `src/*.ts` is the
earlier prototype the proposal replaces and is not the reference
implementation.

**What is built is not the same as what is verified.** The ABR runs and is
measured in a browser; the signals written for old televisions have not fired
on one. Every document says so in the same words.

**Playback decisions belong in `src/<stack>/`, never in an app.** The probe
apps and demos under `platforms/` are UI and measurement. If a fix changes how
playback behaves, it goes in the stack implementation and the rule goes in
[`contracts/`](contracts/README.md) — because each stack hand ports every
decision and those ports drift silently.

## Read before changing anything

| Document | Purpose |
|---|---|
| [`docs/architecture/README.md`](docs/architecture/README.md) | The architecture proposal. Start here |
| [`docs/architecture.md`](docs/architecture.md) | Code quality standard all code here is held to |
| [`platforms/README.md`](platforms/README.md) | Device harness: what runs on the real TVs |
| [`docs/abr.md`](docs/abr.md) | The rendition engine: estimator, restrictions, strategies, and how a device picks one |

The proposal's three load-bearing decisions — protocol knowledge stops at the
parser, cancellation is structural, one scheduler loop — are not preferences.
Changes that break them need the proposal updated first, with a reason.

## Device testing

```bash
./build.sh                 # targets and options
./build.sh streams         # re-verify the test stream catalogue first
./build.sh tizen run       # Samsung
./build.sh lg run          # LG
./build.sh serve           # harness on the LAN, plain http
```

Plain http is deliberate: the DASH ad-period test stream resolves its middle
period over `http://`, and over https the browser blocks it so the ad test
silently passes without testing anything.

## Documentation

The public documentation lives in the repository above. It is published when
the thing it describes is real, not when it is planned — the same rule as the
Verified/Theoretical split for devices.

- Document what is **built and measured**. A proposal is labelled a proposal.
- Every performance or compatibility claim cites the committed artefact that
  backs it: a benchmark report, a dated report in `platforms/reports/`, or a
  measurement in [`docs/measurements/`](docs/measurements/README.md).
  **`research/` is gitignored and is for vendor material only** — a first-party
  measurement filed there is a citation nobody else can follow.
- Nothing is published that a reader could mistake for a working player while
  the player does not exist.

Before anything is pushed, re-read **Non-negotiables** below — in particular
the secrets rule. Device dev-mode passphrases, signing passwords, licence
tokens, collector endpoints and LAN addresses are **not documentation**, and
the output of tooling that prints them (`ares-setup-device -F` prints the TV's
dev-mode passphrase) must never be pasted into a doc, a report or an issue.

## Non-negotiables

- **Zero runtime dependencies.** Optional modules are separate entry points.
- **No protocol knowledge** in `core/`, `stream/`, `media/` or `abr/`. CI enforces it.
- **Dead code fails the build.** No abandoned scaffolding, no commented-out implementations.
- **No placeholder claimed as working.** Out of scope returns a clear unsupported error.
- **No performance claim without a committed benchmark report.**
- **No device marked Verified** without a dated report in `platforms/reports/`.
- **No secrets, ever** — not even "public" vendor test tokens. Device config
  goes in `platforms/harness/local-config.js`, which is gitignored.
  `./build.sh secrets` scans every tracked file for credential shapes **and
  for device LAN addresses, which are not documentation either**. It is a
  floor rather than a guarantee: a secret that reads like prose still gets
  through, so this rule is what matters and the gate only stops the obvious
  ways of breaking it. An exception must carry a `not-a-secret: <why>` marker,
  which the gate lists in its own output so no exception is invisible.
- **Never log** licence payloads, keys, key ids, auth headers or URL query strings.
- Every phase keeps the previous phases' test gates green.

## Contracts

More than one client implements the same behaviour, and the Apple TV client
cannot import the web one — there is no WebKit on tvOS — so it hand ports
every decision instead. Those ports drift silently.

[`contracts/`](contracts/README.md) is where the rules live.

**Read the contract before changing a client. Write the rule back into it
afterwards. Never just change the code.**

```bash
./build.sh validate-reports   # probe-contract: schema + sanitisation
./build.sh parity             # client-parity: no capability silently dropped
```
