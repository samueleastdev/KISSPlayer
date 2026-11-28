// The capability probe for the `exoplayer` stack.
//
// Same report shape as every other client — contracts/probe-contract, schema
// kiss-probe/2 — so an Android row and an LG row sit in one table. What is
// different is where the answers come from, and that is the point of having
// it: this stack asks the PLATFORM rather than a browser engine.
//
//   - codecs come from MediaCodecList, which is the decoder itself rather
//     than MediaSource.isTypeSupported's opinion of it;
//   - key systems come from MediaDrm, which can also report the Widevine
//     SECURITY LEVEL. No browser API exposes that, and `dumpsys media.drm`
//     refuses it without elevated permissions, so this is the only honest
//     route to the L1/L3 question that SUPPORT.md has had to leave open.
//
// NEVER RECORDED: key ids, device ids, licence urls, the api key, or the
// host the harness was served from. See probe-contract's sanitisation rule.

package com.kissplayer.exo;

import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.media.MediaDrm;
import android.os.Build;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.UUID;

public final class Probe {

    private static final String TAG = "KissExo";

    private static final UUID WIDEVINE =
            UUID.fromString("edef8ba9-79d6-4ace-a3c8-27dcd51d21ed");
    private static final UUID PLAYREADY =
            UUID.fromString("9a04f079-9840-4286-ab92-e65be0885f95");
    private static final UUID CLEARKEY =
            UUID.fromString("e2719d58-a985-b3c9-781a-b030af78d30e");

    /** The codecs every client reports on, in the contract's order. */
    private static final String[][] VIDEO = {
            {"avc1.42E01E", "H.264 baseline", "video/avc"},
            {"avc1.4D401F", "H.264 main", "video/avc"},
            {"avc1.640028", "H.264 high 1080p", "video/avc"},
            {"hvc1.1.6.L93.B0", "HEVC main", "video/hevc"},
            {"hvc1.2.4.L153.B0", "HEVC main10", "video/hevc"},
            {"vp09.00.10.08", "VP9", "video/x-vnd.on2.vp9"},
            {"av01.0.08M.08", "AV1", "video/av01"},
    };
    private static final String[][] AUDIO = {
            {"mp4a.40.2", "AAC-LC", "audio/mp4a-latm"},
            {"ac-3", "Dolby Digital", "audio/ac3"},
            {"ec-3", "Dolby Digital Plus", "audio/eac3"},
            {"opus", "Opus", "audio/opus"},
            {"flac", "FLAC", "audio/flac"},
    };

    /** Builds the report. Cheap; no playback involved. */
    public static JSONObject build() throws Exception {
        JSONObject r = new JSONObject();
        r.put("schema", "kiss-probe/2");

        SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.UK);
        iso.setTimeZone(TimeZone.getTimeZone("UTC"));
        r.put("generatedAt", iso.format(new Date()));
        r.put("note", "KissPlayer device probe, exoplayer stack. Contains no "
                + "credentials, licence payloads, key ids or URL query strings. "
                + "Safe to attach to a public issue.");

        JSONObject device = new JSONObject();
        // androidtv rather than android: these are the leanback devices this
        // client is built for, and the distinction matters to the support list.
        device.put("platform", "androidtv");
        device.put("stack", "exoplayer");
        device.put("model", Build.MODEL);
        device.put("osVersion", "Android " + Build.VERSION.RELEASE
                + " (SDK " + Build.VERSION.SDK_INT + ")");
        device.put("engine", "ExoPlayer/Media3");
        // Build.MANUFACTURER is a brand, not a device identifier - no serial,
        // no ANDROID_ID, nothing that names this particular box.
        device.put("userAgent", Build.MANUFACTURER + " " + Build.MODEL
                + "; Android " + Build.VERSION.RELEASE);
        r.put("device", device);

        JSONObject caps = new JSONObject();
        caps.put("codecs", codecs());
        caps.put("keySystems", keySystems());

        JSONObject protocols = new JSONObject();
        // What this CLIENT wires up, not what the device could do: the DASH
        // module is present and HLS is not. Claiming otherwise would be the
        // overclaim client-parity exists to stop.
        protocols.put("dash", true);
        protocols.put("hls", false);
        caps.put("protocols", protocols);

        JSONObject hdr = new JSONObject();
        hdr.put("hdr10", hasHdr(MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10HDR10));
        hdr.put("dolbyVision", decoderFor("video/dolby-vision") != null);
        hdr.put("p3", JSONObject.NULL);       // not answerable from here
        hdr.put("rec2020", JSONObject.NULL);
        caps.put("hdr", hdr);

        r.put("capabilities", caps);
        r.put("conformance", JSONObject.NULL);
        r.put("streamProbes", new JSONArray());
        return r;
    }

    private static JSONArray codecs() throws Exception {
        JSONArray out = new JSONArray();
        for (String[] c : VIDEO) out.put(codecEntry(c));
        for (String[] c : AUDIO) out.put(codecEntry(c));
        return out;
    }

    private static JSONObject codecEntry(String[] c) throws Exception {
        JSONObject o = new JSONObject();
        o.put("codec", c[0]);
        o.put("label", c[1]);
        o.put("supported", decoderFor(c[2]) != null);
        o.put("method", "MediaCodecList.findDecoderForFormat");
        return o;
    }

    private static String decoderFor(String mime) {
        MediaCodecList list = new MediaCodecList(MediaCodecList.REGULAR_CODECS);
        for (MediaCodecInfo info : list.getCodecInfos()) {
            if (info.isEncoder()) continue;
            for (String t : info.getSupportedTypes()) {
                if (t.equalsIgnoreCase(mime)) return info.getName();
            }
        }
        return null;
    }

    private static boolean hasHdr(int profile) {
        MediaCodecList list = new MediaCodecList(MediaCodecList.REGULAR_CODECS);
        for (MediaCodecInfo info : list.getCodecInfos()) {
            if (info.isEncoder()) continue;
            for (String t : info.getSupportedTypes()) {
                if (!t.equalsIgnoreCase("video/hevc")) continue;
                try {
                    for (MediaCodecInfo.CodecProfileLevel p
                            : info.getCapabilitiesForType(t).profileLevels) {
                        if (p.profile == profile) return true;
                    }
                } catch (Exception ignored) { }
            }
        }
        return false;
    }

    private static JSONArray keySystems() throws Exception {
        JSONArray out = new JSONArray();
        out.put(keySystem("com.widevine.alpha", WIDEVINE));
        out.put(keySystem("com.microsoft.playready", PLAYREADY));
        out.put(keySystem("org.w3.clearkey", CLEARKEY));
        return out;
    }

    private static JSONObject keySystem(String name, UUID uuid) throws Exception {
        JSONObject o = new JSONObject();
        o.put("system", name);

        boolean present = MediaDrm.isCryptoSchemeSupported(uuid);
        if (!present) {
            o.put("supported", false);
            o.put("cdmCreated", false);
            o.put("schemes", JSONObject.NULL);
            o.put("trustworthy", JSONObject.NULL);
            o.put("robustness", JSONObject.NULL);
            o.put("note", "MediaDrm.isCryptoSchemeSupported says no");
            return o;
        }

        // Present is not the same as usable, the lesson the web probe learned
        // on Vega: construct one and see. A MediaDrm that will not open is
        // exactly the "advertised CDM" case probe-contract warns about.
        MediaDrm drm = null;
        String level = null;
        String note = null;
        boolean created = false;
        try {
            drm = new MediaDrm(uuid);
            created = true;
            try {
                // The one answer no browser can give. L1 means decode happens
                // in the trusted execution environment; L3 is software, and a
                // studio title will usually refuse it.
                level = drm.getPropertyString("securityLevel");
            } catch (Exception e) {
                note = "securityLevel unavailable: " + e.getClass().getSimpleName();
            }
        } catch (Exception e) {
            note = "MediaDrm constructor threw: " + e.getClass().getSimpleName();
        } finally {
            if (drm != null) {
                try { drm.close(); } catch (Throwable ignored) { }
            }
        }

        o.put("supported", created);
        o.put("cdmCreated", created);
        o.put("schemes", JSONObject.NULL);     // not askable through MediaDrm
        o.put("trustworthy", JSONObject.NULL);
        // The security level is a device capability, not a secret: it says
        // nothing about any key and is what a studio asks for first.
        o.put("robustness", level == null ? JSONObject.NULL : level);
        o.put("note", note == null ? JSONObject.NULL : note);
        return o;
    }

    /** POSTs the report to the collector. Blocking; call it off the main thread. */
    public static void send(String endpoint, JSONObject report) {
        String json;
        try {
            json = report.toString(2);
        } catch (org.json.JSONException e) {
            Log.i(TAG, "report: could not serialise: " + e.getMessage());
            return;
        }
        if (endpoint == null || endpoint.isEmpty()) {
            Log.i(TAG, "report: " + json.length() + " bytes, nowhere to send it");
            return;
        }
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(endpoint).openConnection();
            c.setRequestMethod("POST");
            c.setRequestProperty("Content-Type", "application/json");
            c.setDoOutput(true);
            c.setConnectTimeout(15000);
            c.setReadTimeout(20000);
            try (OutputStream os = c.getOutputStream()) {
                os.write(json.getBytes(StandardCharsets.UTF_8));
            }
            Log.i(TAG, "report: POST -> " + c.getResponseCode()
                    + " (" + json.length() + " bytes)");
        } catch (Exception e) {
            Log.i(TAG, "report: POST failed: " + e.getMessage());
        }
    }

    private Probe() {}
}
