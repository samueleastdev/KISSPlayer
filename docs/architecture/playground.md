# Development Playground

A separate package (`playground/`), never published with the library and never
imported by it. The library has no idea it exists — if the playground needs a
hook into the player, that hook must be justified as a public API first, which
keeps debug affordances from leaking into the shipped bundle.

Built in Phase 7, but a minimal version exists from Phase 1 because developing
a player without one is working blind.

## Panels

| Panel | Contents | Why |
|---|---|---|
| Source | Manifest URL, type override, start time, recent-URL list | |
| DRM | Key system, licence URL, headers, certificate upload | Headers are masked in the UI and excluded from exports |
| Playback | Play/pause/seek, rate, seek-to-live, current state | |
| Tracks | Audio, video, text selection; quality pin vs auto | |
| Buffer | Live timeline strip: buffered ranges, playhead, gaps, eviction point, segment boundaries | The single most useful debugging view, and the hardest to get from DevTools |
| ABR | Bandwidth (fast + slow EWMA), buffer level, switch markers, and the **`reason` of every decision** | Makes [the explainability requirement](configuration.md#abr) visible |
| Network | Request table: type, URL, status, bytes, duration, attempt | |
| Events | Filterable event log with timestamps | |
| Errors | Error inspector: code, category, severity, full context, recovery attempts | |
| Capabilities | Full capability report, `asserted` vs `verified` side by side, quirks applied | The first thing to look at on a new TV |
| Config | Live JSON editor with validation errors inline; preset picker | |
| Stats | `getStats()` at 1 Hz, with sparklines | |

## Smart TV usability

The playground must be usable on the devices it is used to debug, which rules
out a mouse-oriented design:

- **Spatial D-pad navigation.** Arrow keys move between focusable elements by
  geometry; OK activates; Back closes a panel. No mouse anywhere in the flow.
- **Visible focus ring**, high contrast, always — TV focus is lost instantly
  without one.
- **10-foot readable:** minimum 24 px body text, 1.5 line height.
- **Four-panel maximum on screen**, selectable, because a 1080p TV at viewing
  distance cannot show twelve.
- **On-screen keyboard** for URL entry, since TV text input is painful. Plus a
  QR code to push a URL from a phone, and a recent-URL list, which in practice
  is what gets used.
- **No dependency on DevTools.** Everything a developer would open a console
  for is a panel, because on most of these devices there is no console.

## Diagnostic export

One button produces a JSON bundle: capabilities, resolved configuration, the
full event log, every error with context, the stats series, and the request
table. This is the artefact attached to a bug report — it is the difference
between "video stutters on my TV" and something actionable.

Sanitised on export using the same rules as [errors.md §3](errors.md#3-context):
query strings stripped, DRM headers and licence payloads absent. The export is
safe to attach to a public GitHub issue, which is the point — an export nobody
can share has no value on an open-source project.
