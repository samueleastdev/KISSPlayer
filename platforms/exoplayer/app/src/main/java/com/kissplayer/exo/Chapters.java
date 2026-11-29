package com.kissplayer.exo;

import com.kissplayer.player.KissControlsView;
import com.kissplayer.player.TimeBase;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Chapters from the OTNet sidecar metadata.
 *
 * The file describes the ORIGINAL asset, so every `time` in it is source
 * time while the bar a mark is drawn on counts the ads too. Converted on the
 * way out, which is the opposite direction to a BIF and the reason TimeBase
 * has both. Shape: sections[] each with items[] of {title, time, duration};
 * the sections are the grouping, the items are the chapters.
 */
final class Chapters {

    static List<KissControlsView.Chapter> load(String url, List<TimeBase.Break> breaks) {
        List<KissControlsView.Chapter> out = new ArrayList<>();
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(10000);
            c.setReadTimeout(20000);
            if (c.getResponseCode() / 100 != 2) return out;
            String body;
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                body = bos.toString("UTF-8");
            }
            JSONArray sections = new JSONObject(body).optJSONArray("sections");
            if (sections == null) return out;
            for (int s = 0; s < sections.length(); s++) {
                JSONArray items = sections.getJSONObject(s).optJSONArray("items");
                if (items == null) continue;
                for (int i = 0; i < items.length(); i++) {
                    JSONObject it = items.getJSONObject(i);
                    String title = it.optString("title", null);
                    if (title == null || !it.has("time")) continue;
                    Double stitched = TimeBase.sourceToStitched(it.optDouble("time"), breaks);
                    if (stitched == null) continue;
                    out.add(new KissControlsView.Chapter(title, stitched));
                }
            }
            Collections.sort(out, (a, b) -> Double.compare(a.start, b.start));
        } catch (Exception ignored) {
            // A title with no chapters shows none. Not an error.
        } finally {
            if (c != null) c.disconnect();
        }
        return out;
    }

    private Chapters() {}
}
