package com.kissplayer.exo;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * The demo catalogue, read from the same demo-items.json every other client
 * reads. Identity and intent only: what to play and what it is worth
 * showing. Protocol, DRM and durations are not in here and must not be —
 * a client works availability out for itself. contracts/demo-layout.
 */
final class Catalogue {

    static final class Item {
        final String id;
        final String title;
        final String subtitle;
        final String source;
        final String contentId;
        final String url;

        Item(String id, String title, String subtitle, String source,
             String contentId, String url) {
            this.id = id;
            this.title = title;
            this.subtitle = subtitle;
            this.source = source;
            this.contentId = contentId;
            this.url = url;
        }

        boolean isOtnet() { return "otnet".equals(source); }
    }

    /**
     * Items this stack can play, in catalogue order, which leads with the
     * OTNet titles because they are the hardest thing the player does.
     *
     * An item this stack cannot play is not offered rather than offered and
     * failing: ExoPlayer here parses DASH, so an HLS catalogue entry is
     * absent. `streams` maps a streamId to {url, type}.
     */
    /** streamId -> the catalogue entry, from the shared streams.json. */
    static JSONObject streams(Context ctx) {
        JSONObject byId = new JSONObject();
        try (InputStream in = ctx.getAssets().open("streams.json")) {
            byte[] buf = new byte[in.available()];
            if (in.read(buf) <= 0) return byId;
            JSONArray list = new JSONObject(new String(buf, "UTF-8")).getJSONArray("streams");
            for (int i = 0; i < list.length(); i++) {
                JSONObject s = list.getJSONObject(i);
                byId.put(s.optString("id"), s);
            }
        } catch (Exception ignored) {
        }
        return byId;
    }

    static List<Item> load(Context ctx, JSONObject streams, boolean otnetConfigured) {
        List<Item> out = new ArrayList<>();
        try (InputStream in = ctx.getAssets().open("demo-items.json")) {
            byte[] buf = new byte[in.available()];
            if (in.read(buf) <= 0) return out;
            JSONArray items = new JSONObject(new String(buf, "UTF-8")).getJSONArray("items");
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.getJSONObject(i);
                String source = it.optString("source", "catalogue");
                String title = it.optString("title", null);
                if (title == null) continue;
                String subtitle = it.optString("subtitle", "");

                // Client-side ads are phase 2 on this stack, via media3's
                // exoplayer_ima extension. Until then the item is not
                // offered: playing its content with no ads and calling it an
                // ad demo is worse than not listing it.
                // contracts/client-side-ads.
                if ("csai".equals(source)) continue;
                if ("otnet".equals(source)) {
                    if (!otnetConfigured) continue;
                    out.add(new Item(it.optString("id"), title, subtitle, source,
                            it.optString("contentId", null), null));
                    continue;
                }
                JSONObject s = streams == null
                        ? null : streams.optJSONObject(it.optString("streamId", ""));
                if (s == null || !"dash".equals(s.optString("type"))) continue;
                out.add(new Item(it.optString("id"), title, subtitle, source,
                        null, s.optString("url")));
            }
        } catch (Exception ignored) {
            // No catalogue is a short list, not a crash.
        }
        return out;
    }

    private Catalogue() {}
}
