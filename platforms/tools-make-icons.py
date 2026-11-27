#!/usr/bin/env python3
"""Generate the app icons for the Tizen .wgt and webOS .ipk packages.

Committed as PNGs so a fresh clone can package without running this. Re-run
only to change the artwork:  python3 tools-make-icons.py
"""
import struct, zlib, pathlib

BG   = (16, 20, 24)      # matches the harness background
DISC = (37, 99, 168)
PLAY = (255, 211, 77)    # matches the harness focus colour

def png(path, size):
    cx = cy = size / 2.0
    r = size * 0.40
    rows = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            px, py = x + 0.5, y + 0.5
            inside_disc = (px - cx) ** 2 + (py - cy) ** 2 <= r * r
            # Play triangle: apex right, vertical back edge.
            tx0, tx1 = cx - size * 0.13, cx + size * 0.21
            half = size * 0.19
            in_tri = False
            if tx0 <= px <= tx1:
                frac = (px - tx0) / (tx1 - tx0)
                in_tri = abs(py - cy) <= half * (1.0 - frac)
            row += bytes(PLAY if in_tri else (DISC if inside_disc else BG))
        rows.append(bytes(row))

    raw = b''.join(b'\x00' + r for r in rows)

    def chunk(tag, data):
        c = struct.pack('>I', len(data)) + tag + data
        return c + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)

    out = (b'\x89PNG\r\n\x1a\n'
           + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
           + chunk(b'IDAT', zlib.compress(raw, 9))
           + chunk(b'IEND', b''))
    pathlib.Path(path).write_bytes(out)
    print(f'{path}  {size}x{size}  {len(out)} bytes')

png('tizen/icon.png', 117)
png('lg/icon.png', 80)
png('lg/largeIcon.png', 130)
