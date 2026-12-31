# Measurements

**First-party measurements, committed.** Each one was produced by running
something in this repository against real media and recording what happened.

This directory exists because of a rule and a mistake.

The rule, from [`CLAUDE.md`](../../CLAUDE.md): *"Every performance or
compatibility claim cites the committed artefact that backs it."* A contract
that cites evidence nobody else can read is a claim without an artefact,
whatever the author saw.

The mistake: both files below were first written into [`research/`](../../research/),
which is **gitignored on purpose** — its own note says *"Background reading and
vendor claims kept for context, never published. Someone else's marketing is
not this repository's documentation."* That is exactly right for vendor
material and exactly wrong for a measurement. `contracts/abr` spent two days
citing a file that existed only on one laptop.

So: **vendor claims stay uncommitted in `research/`; our own measurements are
committed here.** The distinction is who produced the number.

| | What it settles |
|---|---|
| [`2026-12-29-segment-size-variance.md`](2026-12-29-segment-size-variance.md) | How far a real segment exceeds its advertised bitrate — `PEAK_FACTOR`, 19 renditions, four DASH sources |
| [`2026-12-31-mid-period-switching.md`](2026-12-31-mid-period-switching.md) | What MSE permits for a mid-period rendition switch, and why the init segment is not optional |

Both are desktop Chrome. Neither is a television, and both say so in their own
words — a measurement that overstates its reach is worse than no measurement,
because the next person builds on it.
