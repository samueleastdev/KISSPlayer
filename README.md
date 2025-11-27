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
