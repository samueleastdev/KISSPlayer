# Brand

Source artwork for the KissPlayer app icon, and every packaged size derived
from it. Nothing here is generated at build time — the icons are committed,
the same rule as everything else in `platforms/`.

## Sources

| File | Size | What it is |
|---|---|---|
| `kissplayer-icon-master.jpg` | 3762 × 3762 | The original square lockup. Source of truth |
| `kissplayer-icon-1024.png` | 1024 × 1024 | Lossless working copy of the master |
| `kissplayer-icon-sheet.jpg` | 4608 × 3072 | Design sheet: the lockup composed for each aspect ratio |

Dark sky and mountains, gold fire ring with a cream play triangle,
`KISSPlayer` wordmark in white and `#2F9BF5` blue. Background sits at
`#101418`, which is also the `iconColor`/`bgColor` in
`platforms/lg/appinfo.json`.

The master is one square composition. The sheet is where that composition is
re-laid-out per shape — because a square lockup cannot be cropped to 5:3
without cutting the wordmark off. Four compositions come off the sheet:

- **wide scene** — ring centred, wordmark beneath, mountains across
- **horizontal lockup** — ring left, wordmark right (App Store icon only)
- **square lockup** — ring above, wordmark beneath
- **mark only** — ring and play triangle, no text, for anything under ~150 px
  where the wordmark would be illegible

## Generating

```bash
./brand/make-icons.sh        # regenerates everything under brand/icons/
```

Needs ImageMagick 7 (`magick`). It cuts each composition out of the sheet,
then for every target scales to **cover** and centre-crops the overflow —
full-bleed, never letterboxed, never distorted. Each target is paired with
the composition whose aspect ratio is already closest to it, so nothing that
matters is cropped away.

One target cannot be served that way. The App Store icon's horizontal lockup
spans the full width of its tile, so cropping it to 5:3 cuts the end off
"Player". That one extends the sky and the ground instead, from blurred
copies of the edge rows faded to black, and keeps the whole lockup.

The mark-only icons come from the 3762 × 3762 master rather than the sheet,
because the sheet's mark tiles are previews at ~330 px and would have to be
upscaled for the 512 px targets.

## What is generated

### Apple tvOS — `icons/tvos/`

| File | Size |
|---|---|
| `app-icon-400x240.png` | 400 × 240 |
| `app-icon-800x480.png` | 800 × 480 |
| `app-icon-app-store-1280x768.png` | 1280 × 768 |
| `top-shelf-1920x720.png` | 1920 × 720 |
| `top-shelf-3840x1440.png` | 3840 × 1440 |
| `top-shelf-wide-2320x720.png` | 2320 × 720 |
| `top-shelf-wide-4640x1440.png` | 4640 × 1440 |

**These are flat PNGs and tvOS will not take them as they are.** A tvOS app
icon is a *layered* image — 2 to 5 `.imagestacklayer` images that parallax,
each rendered at the full size above. A flat image is rejected at submission.
Splitting this artwork into layers (sky and mountains back, fire ring middle,
play triangle and wordmark front) is a design job that has not been done.

### Samsung Tizen — `icons/tizen/`

| `icon-512x423.png` | 512 × 423 | referenced by `platforms/tizen/config.xml` |
|---|---|---|

### LG webOS — `icons/lg/`

| File | Size | Referenced by |
|---|---|---|
| `icon.png` | 80 × 80 | `platforms/lg/appinfo.json` → `icon` |
| `largeIcon.png` | 130 × 130 | `platforms/lg/appinfo.json` → `largeIcon` |

### Amazon Vega / Fire TV — `icons/vega/`

| File | Size |
|---|---|
| `icon-512.png` | 512 × 512 |
| `icon-114.png` | 114 × 114 |
| `banner-1920x1080.png` | 1920 × 1080 |

Nothing in `platforms/vega/manifest.toml` references an icon yet.

### Web harness — `icons/web/`

| File | Size |
|---|---|
| `favicon.ico` | 16 + 32 + 48, multi-resolution |
| `favicon-16.png`, `favicon-32.png`, `favicon-48.png` | 16, 32, 48 |
| `favicon.png` | 32 × 32 |
| `apple-touch-icon-180.png` | 180 × 180 |
| `icon-192.png` | 192 × 192 |
| `icon-512.png` | 512 × 512 |
| `maskable-512.png` | 512 × 512, ring held inside the inner 80 % safe circle |

### Square set, mark only — `icons/square/`

`16, 32, 48, 80, 114, 117, 130, 180, 192, 256, 512, 1024` as
`kissplayer-mark-<size>.png`. Use these for any square slot not listed above.

### Repository — `icons/repo/`

| File | Size | Use |
|---|---|---|
| `social-preview-1280x640.png` | 1280 × 640 | GitHub social preview |
| `readme-header-1200x300.png` | 1200 × 300 | README header |

## Known limits

Two honest caveats, in the spirit of the Verified/Theoretical split:

- **The 2× top shelves are upscaled.** `top-shelf-3840x1440.png` and
  `top-shelf-wide-4640x1440.png` come from sheet tiles about 1900 and 2300 px
  wide, so they are scaled up roughly 2×. They are soft. Both want a native
  re-render before any App Store submission.
- **Store-submission sizes are not verified.** The tvOS, Vega and Samsung
  Seller Office requirements here are from general platform documentation,
  not checked against the current portals. Confirm before spending time on
  a submission.
