package com.kissplayer.player;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;

/**
 * Scrub thumbnails from a BIF, indexed the only way that is correct under
 * server-stitched ads.
 *
 * The port of ThumbnailIndex.swift and thumbnails.js, and it keeps their one
 * structural decision: the ONLY lookup takes stitched time and converts
 * internally. A BIF is keyed by source time -- the programme without its ads
 * -- while the playhead reads stitched, so handing the playhead straight to
 * a BIF is correct on every clear asset and wrong on every stitched one, by
 * an amount that grows at each break. There is deliberately no
 * index-by-seconds entry point for a caller to forget the conversion.
 */
public final class ThumbnailIndex {

    private static final int HEADER = 64;
    private static final int[] MAGIC = {0x89, 0x42, 0x49, 0x46, 0x0d, 0x0a, 0x1a, 0x0a};

    private final byte[] data;
    private final List<int[]> frames = new ArrayList<>();   // {offset, size}
    public final int count;
    public final double interval;

    private ThumbnailIndex(byte[] data, List<int[]> frames, double interval) {
        this.data = data;
        this.frames.addAll(frames);
        this.count = frames.size();
        this.interval = interval;
    }

    /** Null for anything that is not a BIF, which is not an error. */
    public static ThumbnailIndex parse(byte[] b) {
        if (b == null || b.length <= HEADER) return null;
        for (int i = 0; i < MAGIC.length; i++) {
            if ((b[i] & 0xFF) != MAGIC[i]) return null;
        }
        int count = u32(b, 12);
        int ms = u32(b, 16);
        if (count <= 0 || ms <= 0) return null;

        List<int[]> raw = new ArrayList<>();
        int cursor = HEADER;
        for (int i = 0; i < count; i++) {
            raw.add(new int[]{u32(b, cursor), u32(b, cursor + 4)});
            cursor += 8;
        }
        // The last index entry is a sentinel whose offset is end of file; it
        // is what gives the final frame its length.
        int end = u32(b, cursor + 4);

        List<int[]> frames = new ArrayList<>();
        for (int i = 0; i < raw.size(); i++) {
            int offset = raw.get(i)[1];
            int next = (i + 1 < raw.size()) ? raw.get(i + 1)[1] : end;
            int size = next - offset;
            if (size <= 0 || offset + size > b.length) return null;
            frames.add(new int[]{offset, size});
        }
        return new ThumbnailIndex(b, frames, ms / 1000.0);
    }

    /** Fetch and parse. Null for a title with no usable BIF. */
    public static ThumbnailIndex load(String url) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(10000);
            c.setReadTimeout(20000);
            if (c.getResponseCode() / 100 != 2) return null;
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                return parse(out.toByteArray());
            }
        } catch (Exception e) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /**
     * The frame for a position on the STITCHED timeline, or null when there
     * is none -- which includes every position inside an ad break, because
     * an ad is not in the programme's BIF.
     */
    public Bitmap frameAtStitched(double stitched, List<TimeBase.Break> breaks) {
        Double source = TimeBase.stitchedToSource(stitched, breaks);
        if (source == null || frames.isEmpty() || interval <= 0) return null;
        int i = (int) Math.floor(source / interval);
        if (i < 0) i = 0;
        if (i > frames.size() - 1) i = frames.size() - 1;
        int[] f = frames.get(i);
        return BitmapFactory.decodeByteArray(data, f[0], f[1]);
    }

    private static int u32(byte[] b, int at) {
        if (at + 4 > b.length) return 0;
        return (b[at] & 0xFF) | ((b[at + 1] & 0xFF) << 8)
             | ((b[at + 2] & 0xFF) << 16) | ((b[at + 3] & 0xFF) << 24);
    }
}
