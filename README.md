# KissPlayer

## Simple Media Source Extension player

A minimal Media Source Extensions video player ideal for learning MSE, experimenting with low level playback, and testing custom workflows.

KissPlayer focuses on clarity, readability, and simplicity so you can understand exactly how a DASH player works under the hood. It handles:

- Static VOD DASH manifests
- SegmentTimeline based MPDs
- Init segment loading
- Sequential segment fetching
- Basic ABR fallback
- Audio and video SourceBuffers
- Very small and easy to modify codebase

This is meant as an educational and prototyping tool, not a production player. Contributions are welcome, but the goal is to keep the architecture as simple as possible.

---

## Current state

**The player described below is an earlier prototype in `src/`, and it is being replaced.** What exists today is an [architecture proposal](docs/architecture/README.md) and a [device harness](platforms/README.md) that runs on real televisions. The harness exists to settle the questions the player will be built on, before it is written.

![The device harness on an LG webOS TV, playing a server-stitched stream with DRM and ad breaks. The timeline is split into one block per period — amber for the four ad breaks, grey for the content between them.](platforms/docs/images/lg-otnet-ssai-demo.png)

LG webOS (Chrome 53), 2026-11-27: a server-stitched SSAI stream with four ad breaks, Widevine licence acquired on the device, seven periods placed on the real timeline, 0 dropped frames. Measured, with a [committed report](platforms/reports/).

To be clear about what that picture is: it is the **harness**, not KissPlayer. The thing playing is a deliberately dumb sequential loader with just enough EME to fetch one licence. It is worth showing because it is the first evidence that the hard parts of this target — multi-period ad insertion, DRM, a 2016-era TV browser — are reachable at all.

---

## Installation

```
npm i
```

---

## Development

Open two terminals.

### Terminal 1

Runs Rollup in watch mode.

```
npm run watch
```

### Terminal 2

Runs the local dev server.

```
npm run serve
```

Then load the test HTML page in your browser.

---

## Contributing

Please feel free to contribute, but remember the philosophy of this project.

### Keep it stupidly simple

The purpose of KissPlayer is to provide a clear view of what an MSE player actually does, without large abstractions or complicated architecture. Avoid adding features that create unnecessary complexity.

If a pull request can be understood in under 10 seconds, it is probably perfect.

---

## Goals

- Help developers understand Media Source Extensions
- Serve as a lightweight sandbox for segment fetching ideas
- Allow experimentation with custom MPD parsing
- Provide a testing ground for your own encodes, packager outputs, or workflows
- Make debugging Smart TV playback easier

## Algorithm Flow

---

        [  BUFFER MONITOR ]
                |
        +-------+--------+
              |                 |
     Buffer High           Buffer Low
      Stop Loading         Start Loading
              |                 |
              +--------+--------+
                       |
                 [ SEGMENT LOADER ]
                       |
       fetch → measure throughput → send to ABR
                       |
                 select representation
                       |
                 [ BUFFER MANAGER ]
                       |
                   append segments
                       |
                   [ PLAYBACK ]

## Not a Production Player

KissPlayer is not Shaka Player, Dash.js, Bitmovin, or PrestoPlay.

**This list describes the `src/` prototype.** Three of these — DRM, multi-period manifests and Smart TV quirks — have since been demonstrated on a real device by the harness, which is what the photograph above shows. They are unhandled by the prototype, not out of scope for the project.

It does not handle:

- DRM systems
- Trickplay
- Multi-period manifests
- Adaptive bitrate switching beyond a simple fallback
- Advanced buffering logic
- Failover or error recovery
- Smart TV quirks

This is intentional.

---

## License

MIT.  
Use it, break it, modify it, improve it.

Enjoy.
