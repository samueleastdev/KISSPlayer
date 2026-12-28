package com.kissplayer.exo;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;

import com.kissplayer.player.DeviceProfile;

/**
 * Where this app keeps what the device has taught the player.
 *
 * THE HOST HOLDS STORAGE, NOT THE PLAYER. contracts/player-api permits exactly
 * one thing to be asked of an application - where the device keeps files -
 * because that is the one thing a player cannot derive. DeviceProfile is a
 * pure fold with no storage in it, so this is the Android half of what
 * platforms/harness/device-store.js is on the web and DeviceProfileStore.swift
 * is on Apple.
 *
 * DELIBERATELY TINY AND DELIBERATELY FORGIVING, the same way the other two
 * are: a profile that cannot be read is the same as a device nobody has
 * tested, which is a supported state rather than an error. Every failure path
 * returns null and every write failure is swallowed, because a corrupt profile
 * must not stop playback - contracts/buffer already answers a cap of 0 with its
 * own preference.
 *
 * NO JSON LIBRARY. The repo has no dependencies and the fold's shape is small
 * and fixed, so the profile is written as flat preference keys rather than as
 * a document. That also means a field added to DeviceProfile and forgotten
 * here reads back as zero, which is the safe direction: unknown rather than
 * wrong.
 */
final class DeviceProfileStore {

    private static final String FILE = "kiss.deviceProfile";

    private DeviceProfileStore() { }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    /**
     * One key prefix per device-and-firmware, matching how DeviceProfile keys
     * itself. A stale profile for another firmware is discarded on read
     * anyway; keeping them apart means a tablet and a TV stick on one account
     * do not overwrite each other.
     */
    private static String k(DeviceProfile.Platform p, String field) {
        return DeviceProfile.keyFor(p) + "." + field;
    }

    /** What this device taught us before, or null. */
    static DeviceProfile load(Context ctx, DeviceProfile.Platform platform) {
        SharedPreferences sp = prefs(ctx);
        String schema = sp.getString(k(platform, "schema"), null);
        if (schema == null) return null;

        DeviceProfile p = new DeviceProfile();
        p.schema = schema;
        p.key = sp.getString(k(platform, "key"), "");
        p.quotaBytes = dbl(sp, platform, "quotaBytes");
        p.quotaSeconds = dbl(sp, platform, "quotaSeconds");
        p.heldBytes = dbl(sp, platform, "heldBytes");
        p.heldSeconds = dbl(sp, platform, "heldSeconds");
        p.firstFrameMs = dbl(sp, platform, "firstFrameMs");
        p.dropBitrateBps = dbl(sp, platform, "dropBitrateBps");
        p.dropHeight = dbl(sp, platform, "dropHeight");
        p.cleanBitrateBps = dbl(sp, platform, "cleanBitrateBps");
        p.cleanHeight = dbl(sp, platform, "cleanHeight");
        p.stalls = (int) dbl(sp, platform, "stalls");
        p.observations = (int) dbl(sp, platform, "observations");

        /* The throughput ring, oldest first. Stored as one delimited string
           because SharedPreferences has no ordered list and a StringSet would
           lose the order the ring depends on. */
        String ring = sp.getString(k(platform, "sustainedBps"), "");
        if (!ring.isEmpty()) {
            for (String part : ring.split(",")) {
                try {
                    double v = Double.parseDouble(part);
                    if (v > 0) p.sustainedBps.add(v);
                } catch (NumberFormatException ignored) {
                    // A corrupt entry is dropped, not a corrupt profile.
                }
            }
        }
        return p;
    }

    /** Store what this session taught. Best effort, silently. */
    static void save(Context ctx, DeviceProfile p, DeviceProfile.Platform platform) {
        if (p == null) return;
        SharedPreferences.Editor e = prefs(ctx).edit();
        e.putString(k(platform, "schema"), p.schema);
        e.putString(k(platform, "key"), p.key);
        put(e, platform, "quotaBytes", p.quotaBytes);
        put(e, platform, "quotaSeconds", p.quotaSeconds);
        put(e, platform, "heldBytes", p.heldBytes);
        put(e, platform, "heldSeconds", p.heldSeconds);
        put(e, platform, "firstFrameMs", p.firstFrameMs);
        put(e, platform, "dropBitrateBps", p.dropBitrateBps);
        put(e, platform, "dropHeight", p.dropHeight);
        put(e, platform, "cleanBitrateBps", p.cleanBitrateBps);
        put(e, platform, "cleanHeight", p.cleanHeight);
        put(e, platform, "stalls", p.stalls);
        put(e, platform, "observations", p.observations);

        StringBuilder ring = new StringBuilder();
        for (double v : p.sustainedBps) {
            if (ring.length() > 0) ring.append(',');
            ring.append(v);
        }
        e.putString(k(platform, "sustainedBps"), ring.toString());
        e.apply();
    }

    private static void put(SharedPreferences.Editor e, DeviceProfile.Platform p,
                            String field, double v) {
        e.putString(k(p, field), String.valueOf(v));
    }

    private static double dbl(SharedPreferences sp, DeviceProfile.Platform p, String field) {
        String raw = sp.getString(k(p, field), null);
        if (raw == null) return 0;
        try {
            return Double.parseDouble(raw);
        } catch (NumberFormatException ignored) {
            return 0;
        }
    }

    /**
     * The platform triple this app runs as. The MODEL is what distinguishes a
     * Fire TV stick from a Nokia box - two devices with very different
     * decoders that may report the same Android version, and the reason
     * platforms/reports/ carries the model in every filename.
     */
    static DeviceProfile.Platform platform() {
        return new DeviceProfile.Platform(
                "androidtv",
                "Android " + Build.VERSION.RELEASE + " (SDK " + Build.VERSION.SDK_INT + ")",
                Build.MODEL == null ? "unknown" : Build.MODEL);
    }
}
