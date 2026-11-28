#!/usr/bin/env bash
# Cut every packaged app-icon size out of the design sheet. Needs ImageMagick 7.
# Re-run only to change the artwork:  brand/make-icons.sh
set -e
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SHEET="$HERE/kissplayer-icon-sheet.jpg"
MASTER="$HERE/kissplayer-icon-master.jpg"
OUT="$HERE/icons"
cd "$(mktemp -d)"
rm -rf "$OUT"; mkdir -p "$OUT"/{tvos,tizen,lg,vega,web,square,repo}
mkdir -p tiles

crop(){ magick "$SHEET" -crop ${3}x${4}+${1}+${2} +repage tiles/$5.png; }
crop 2538  261 1848  792 appstore1280     # horizontal lockup: ring left, wordmark right
crop  156 1464 1863  624 topshelf         # wide scene, wordmark under the ring
crop 2205 1464 2265  624 topshelfwide     # wider scene
crop  153 2466  483  396 tizen            # square-ish lockup
crop  811 2549  283  236 lg80             # mark only
crop 1297 2525  361  313 lg130            # compact lockup
crop 1920 2459  435  420 vega             # square lockup
magick "$MASTER" -crop 2400x2400+622+352 +repage tiles/mark.png   # mark only, full resolution

# Full-bleed: scale to cover the target, centre-crop the overflow. Never
# letterboxed, never distorted. Each target is paired with the tile whose
# composition already sits closest to its aspect ratio, so nothing that
# matters gets cropped off.
cover(){ magick "$1" -filter Lanczos -resize ${2}x${3}^ -gravity center -extent ${2}x${3} -strip "$4"; }

# --- Apple tvOS -------------------------------------------------------
cover tiles/topshelf.png        400  240 "$OUT/tvos/app-icon-400x240.png"
cover tiles/topshelf.png        800  480 "$OUT/tvos/app-icon-800x480.png"
# The App Store icon is the one target no crop can serve: the horizontal
# lockup spans the full width of its tile, so cropping to 5:3 cuts the end
# off "Player". Extend the sky and the ground instead, from blurred copies
# of the edge rows faded to black, and the whole lockup survives.
extend_tall(){ # src W H scaledH topGap dest
  magick "$1" -filter Lanczos -resize ${2}x${4}! +repage sc.png
  magick sc.png -crop ${2}x3+0+0 +repage -blur 0x18 -resize ${2}x${5}! top.png
  magick sc.png -crop ${2}x3+0+$(( $4 - 3 )) +repage -blur 0x18 -resize ${2}x$(( $3 - $4 - $5 ))! bot.png
  magick -background black top.png sc.png bot.png -append \
    \( -size ${2}x$(( $3 / 5 )) gradient:"rgba(0,0,0,0)-rgba(0,0,0,1)" \) -gravity south -composite \
    \( -size ${2}x$(( $3 / 6 )) gradient:"rgba(0,0,0,1)-rgba(0,0,0,0)" \) -gravity north -composite \
    -strip "$6"
  rm -f sc.png top.png bot.png
}
extend_tall tiles/appstore1280.png 1280 768 545 180 "$OUT/tvos/app-icon-app-store-1280x768.png"
cover tiles/topshelf.png       1920  720 "$OUT/tvos/top-shelf-1920x720.png"
cover tiles/topshelf.png       3840 1440 "$OUT/tvos/top-shelf-3840x1440.png"
cover tiles/topshelfwide.png   2320  720 "$OUT/tvos/top-shelf-wide-2320x720.png"
cover tiles/topshelfwide.png   4640 1440 "$OUT/tvos/top-shelf-wide-4640x1440.png"

# --- Samsung Tizen ----------------------------------------------------
cover tiles/tizen.png 512 423 "$OUT/tizen/icon-512x423.png"

# --- LG webOS ---------------------------------------------------------
cover tiles/lg80.png   80  80 "$OUT/lg/icon.png"
# lg130's own tile is 1.15:1, so squaring it clips the end of the wordmark.
# The Vega tile is the same lockup at 1.04:1 and squares without loss.
cover tiles/vega.png  130 130 "$OUT/lg/largeIcon.png"

# --- Amazon Vega / Fire TV -------------------------------------------
cover tiles/vega.png      512  512 "$OUT/vega/icon-512.png"
cover tiles/mark.png      114  114 "$OUT/vega/icon-114.png"
cover tiles/topshelf.png 1920 1080 "$OUT/vega/banner-1920x1080.png"

# --- Web harness ------------------------------------------------------
for s in 16 32 48; do cover tiles/mark.png $s $s "$OUT/web/favicon-$s.png"; done
magick "$OUT/web/favicon-16.png" "$OUT/web/favicon-32.png" "$OUT/web/favicon-48.png" "$OUT/web/favicon.ico"
cp "$OUT/web/favicon-32.png" "$OUT/web/favicon.png"
cover tiles/mark.png 180 180 "$OUT/web/apple-touch-icon-180.png"
cover tiles/mark.png 192 192 "$OUT/web/icon-192.png"
cover tiles/mark.png 512 512 "$OUT/web/icon-512.png"
# Maskable: full-bleed, but the ring held inside the inner 80% safe circle
# so a round or squircle mask cannot clip it.
magick tiles/mark.png -filter Lanczos -resize 400x400 \
       \( +clone -alpha extract -virtual-pixel black -blur 0x22 -level 50%,100% \) \
       -alpha off -compose CopyOpacity -composite mk_fg.png
magick tiles/mark.png -filter Lanczos -resize 512x512^ -gravity center -extent 512x512 \
       -blur 0x16 -brightness-contrast -28x0 \
       mk_fg.png -gravity center -compose over -composite -strip "$OUT/web/maskable-512.png"
rm -f mk_fg.png

# --- Square set, mark only -------------------------------------------
for s in 16 32 48 80 114 117 130 180 192 256 512 1024; do
  cover tiles/mark.png $s $s "$OUT/square/kissplayer-mark-$s.png"
done

# --- Repository -------------------------------------------------------
cover tiles/topshelf.png     1280 640 "$OUT/repo/social-preview-1280x640.png"
cover tiles/topshelfwide.png 1200 300 "$OUT/repo/readme-header-1200x300.png"
