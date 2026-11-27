# KissPlayer

A lightweight, production-grade adaptive streaming player (DASH + HLS) built
around the KISS principle. Open source.

Repository: <https://github.com/samueleastdev/KISSPlayer>

**Current state: architecture proposal plus a device harness. No player yet.**
The code in `src/` is an earlier prototype that the proposal replaces. Do not
treat it as the reference implementation.

## Read before changing anything

| Document | Purpose |
|---|---|
| [`docs/architecture/README.md`](docs/architecture/README.md) | The architecture proposal. Start here |
| [`docs/architecture.md`](docs/architecture.md) | Code quality standard all code here is held to |
| [`platforms/README.md`](platforms/README.md) | Device harness: what runs on the real TVs |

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
  backs it: a benchmark report, or a dated report in `platforms/reports/`.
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
