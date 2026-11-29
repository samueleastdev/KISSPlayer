// The OTNet mint, for the ExoPlayer client.
//
// A hand port of platforms/harness/otnet.js, and it has to stay one: the
// rule in contracts/playback-negotiation is that the client sends a hint and
// obeys the answer. It does NOT decide the protocol, and it does not guess
// the key system — both come back in the response.
//
// NOTHING HERE IS EVER LOGGED: not the api key, not the session token, not
// the licence url that carries it. Sizes and counts only. See
// docs/architecture/errors.md §3.

package com.kissplayer.exo;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

public final class OTNet {

    private static final String MINT_PATH = "/api/v1/playback/vod/mint";
    private static final String DEFAULT_BASE = "https://otnet.io";

    public static final class AdBreak {
        public final double startTime;
        public final double duration;
        public final String type;

        AdBreak(double startTime, double duration, String type) {
            this.startTime = startTime;
            this.duration = duration;
            this.type = type;
        }
    }

    public static final class Session {
        public final String title;
        public final String url;
        public final String protocol;
        public final boolean encrypted;
        public final List<AdBreak> adBreaks;
        /** Sidecars, both keyed by SOURCE time: the BIF is scrub thumbnails,
         *  the metadata holds sections[].items[], which are the chapters.
         *  contracts/thumbnail-scrubbing says which converts which way. */
        public final String bifUrl;
        public final String metadataUrl;
        /** Gates the licence exchange. Never logged, never reported. */
        final String sessionToken;
        final String base;

        Session(String title, String url, String protocol, boolean encrypted,
                List<AdBreak> adBreaks, String bifUrl, String metadataUrl,
                String sessionToken, String base) {
            this.title = title;
            this.url = url;
            this.protocol = protocol;
            this.encrypted = encrypted;
            this.adBreaks = adBreaks;
            this.bifUrl = bifUrl;
            this.metadataUrl = metadataUrl;
            this.sessionToken = sessionToken;
            this.base = base;
        }

        /** The licence endpoint for whichever key system the device can use. */
        String licenceUrl(String system) {
            if (sessionToken == null) return null;
            try {
                return base + "/api/v1/playback/drm/license?token="
                        + URLEncoder.encode(sessionToken, "UTF-8")
                        + "&system=" + system;
            } catch (Exception e) {
                return null;
            }
        }
    }

    /** Reads the gitignored local-config.json out of the APK's assets. */
    public static final class Config {
        public final String apiKey;
        public final String baseUrl;
        public final String contentId;

        Config(String apiKey, String baseUrl, String contentId) {
            this.apiKey = apiKey;
            this.baseUrl = baseUrl;
            this.contentId = contentId;
        }

        public static Config load(Context ctx) {
            try (InputStream in = ctx.getAssets().open("local-config.json")) {
                StringBuilder sb = new StringBuilder();
                BufferedReader r = new BufferedReader(
                        new InputStreamReader(in, StandardCharsets.UTF_8));
                String line;
                while ((line = r.readLine()) != null) sb.append(line);
                JSONObject o = new JSONObject(sb.toString());
                String key = o.optString("apiKey", null);
                if (key == null || key.isEmpty() || "null".equals(key)) return null;
                return new Config(key,
                        o.optString("baseUrl", DEFAULT_BASE),
                        o.optString("contentId", null));
            } catch (Exception e) {
                return null;
            }
        }
    }

    /** A clear stream with no mint behind it, for isolating DRM from
     *  playback on a device that fails at both. */
    public static Session direct(String url) {
        return new Session(null, url, "dash", false,
                new ArrayList<AdBreak>(), null, null, null, DEFAULT_BASE);
    }

    /** Mints a session. Blocking — call it off the main thread. */
    public static Session resolve(Config cfg, String contentId, String protocol)
            throws Exception {
        String base = (cfg.baseUrl == null || cfg.baseUrl.isEmpty())
                ? DEFAULT_BASE : cfg.baseUrl;

        HttpURLConnection c = (HttpURLConnection) new URL(base + MINT_PATH).openConnection();
        c.setRequestMethod("POST");
        c.setRequestProperty("Content-Type", "application/json");
        c.setRequestProperty("X-Api-Key", cfg.apiKey);
        c.setDoOutput(true);
        c.setConnectTimeout(20000);
        c.setReadTimeout(25000);

        JSONObject body = new JSONObject();
        body.put("contentId", contentId);
        body.put("protocol", protocol);
        try (OutputStream os = c.getOutputStream()) {
            os.write(body.toString().getBytes(StandardCharsets.UTF_8));
        }

        int status = c.getResponseCode();
        if (status < 200 || status >= 300) {
            // The body explains a refusal better than the code, but it can
            // carry detail worth not repeating, so only the code travels.
            throw new IllegalStateException("mint HTTP " + status);
        }

        StringBuilder sb = new StringBuilder();
        try (BufferedReader r = new BufferedReader(
                new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = r.readLine()) != null) sb.append(line);
        }

        JSONObject doc = new JSONObject(sb.toString());
        JSONObject pb = doc.optJSONObject("playback");
        if (pb == null) throw new IllegalStateException("mint response has no playback block");
        String url = pb.optString("masterUrl", null);
        if (url == null || url.isEmpty()) {
            throw new IllegalStateException("mint response has no masterUrl");
        }

        List<AdBreak> breaks = new ArrayList<>();
        JSONObject ab = pb.optJSONObject("adbreaks");
        JSONArray arr = ab == null ? null : ab.optJSONArray("breaks");
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject b = arr.optJSONObject(i);
                if (b == null) continue;
                breaks.add(new AdBreak(
                        b.optDouble("startTime", 0),
                        b.optDouble("duration", 0),
                        b.optString("type", "ad")));
            }
        }

        JSONObject res = pb.optJSONObject("resources");

        return new Session(
                doc.optString("title", null),
                url,
                // The server's decision, read back. Never assumed.
                pb.optString("protocol", protocol),
                pb.opt("drm") != null && !pb.isNull("drm"),
                breaks,
                // resources sits inside playback, not at the document root.
                res == null ? null : res.optString("bif", null),
                res == null ? null : res.optString("metadata", null),
                pb.optString("sessionToken", doc.optString("sessionToken", null)),
                base);
    }

    private OTNet() {}
}
