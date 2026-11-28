// KissPlayer's third stack: ExoPlayer.
//
// Not a port of the MSE harness and sharing no code with it, the same way
// platforms/appletv shares none. ExoPlayer parses DASH itself, owns its own
// buffering and decodes to its own SurfaceView — so nothing here depends on
// a WebView, a CDM inside one, or a secure context.
//
// That independence is the point rather than a side effect. Two Amazon
// devices fail inside Amazon's Chromium fork: a Fire TV gets a real Widevine
// licence through the WebView wrapper and then decodes four frames with the
// clock frozen, and Vega's WebView advertises EME and creates no CDM at all.
// Both are WebView faults, not device faults, and this path never enters one.
//
// It logs in the same shapes as the other clients — the same words for the
// same events — so a Fire TV line here and an LG line there can be read in
// one column. `adb logcat -s KissExo`.
//
// NEVER LOGGED: the api key, the session token, the licence url that carries
// it, or any key id.

package com.kissplayer.exo;

import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.ViewGroup;

import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.dash.DashMediaSource;
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager;
import androidx.media3.exoplayer.drm.DrmSessionManager;
import androidx.media3.exoplayer.drm.FrameworkMediaDrm;
import androidx.media3.exoplayer.drm.HttpMediaDrmCallback;
import androidx.media3.exoplayer.source.MediaSource;
import androidx.media3.ui.PlayerView;

@OptIn(markerClass = UnstableApi.class)
public class MainActivity extends Activity {

    private static final String TAG = "KissExo";

    private ExoPlayer player;
    private PlayerView view;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private Runnable beat;

    private static void log(String s) { Log.i(TAG, s); }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        view = new PlayerView(this);
        view.setUseController(false);
        setContentView(view, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        // A plain URL, when one is configured, so this client can be pointed
        // at a clear stream without the mint. That is what separates "this
        // device cannot play anything" from "this device cannot play
        // ENCRYPTED anything", and on a Fire TV those look identical from
        // outside: a frozen clock either way.
        String direct = getString(R.string.stream_url);
        if (direct != null && !direct.isEmpty()) {
            log("status: direct stream, no mint");
            start(OTNet.direct(direct));
            return;
        }

        // The capability report, every run. Cheap, and it is the half of
        // this client that makes it a citizen of probe-contract rather than
        // a playback demo.
        final String beacon = getString(R.string.beacon_url);
        new Thread(() -> {
            try {
                org.json.JSONObject rep = Probe.build();
                log("probe: " + rep.getJSONObject("device").optString("model")
                        + ", " + rep.getJSONObject("device").optString("osVersion"));
                Probe.send(beacon, rep);
            } catch (Exception e) {
                log("probe: failed: " + e.getMessage());
            }
        }).start();

        OTNet.Config cfg = OTNet.Config.load(this);
        if (cfg == null) {
            log("status: no OTNet key. Put one in platforms/harness/local-config.js "
                    + "and rebuild; ./build.sh exoplayer stages it.");
            return;
        }

        final String contentId = getString(R.string.content_id);
        log("status: minting OTNet session…");

        new Thread(() -> {
            try {
                // A hint, not a decision: the mint answers with the protocol
                // and we obey it. See contracts/playback-negotiation.
                final OTNet.Session s = OTNet.resolve(cfg, contentId, "dash");
                ui.post(() -> start(s));
            } catch (Exception e) {
                log("status: mint failed: " + e.getMessage());
            }
        }).start();
    }

    private void start(OTNet.Session s) {
        if (!"dash".equals(s.protocol)) {
            log("status: the mint chose " + s.protocol
                    + ", and this client only parses DASH");
            return;
        }

        log("status: " + (s.title == null ? "OTNet" : s.title)
                + " — " + s.adBreaks.size() + " ad break(s), "
                + (s.encrypted ? "encrypted" : "clear"));
        for (int i = 0; i < s.adBreaks.size(); i++) {
            OTNet.AdBreak b = s.adBreaks.get(i);
            log("ad break " + (i + 1) + "/" + s.adBreaks.size() + ": " + b.type
                    + " at " + Math.round(b.startTime) + "s for "
                    + Math.round(b.duration) + "s");
        }

        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory();

        DrmSessionManager drm = DrmSessionManager.DRM_UNSUPPORTED;
        if (s.encrypted) {
            String licence = s.licenceUrl("widevine");
            if (licence == null) {
                log("status: encrypted but the mint returned no session token");
                return;
            }
            log("play: DRM requesting widevine");
            drm = new DefaultDrmSessionManager.Builder()
                    .setUuidAndExoMediaDrmProvider(C.WIDEVINE_UUID,
                            FrameworkMediaDrm.DEFAULT_PROVIDER)
                    // Not multi-session: the whole stitch declares one key id,
                    // measured against the manifest, and asking the CDM to
                    // re-key per period is what froze a 2017 Samsung for
                    // thirty seconds. See contracts/playback-negotiation.
                    .setMultiSession(false)
                    .build(new HttpMediaDrmCallback(licence, http));
        }

        final DrmSessionManager sessions = drm;
        MediaSource source = new DashMediaSource.Factory(http)
                .setDrmSessionManagerProvider(item -> sessions)
                .createMediaSource(MediaItem.fromUri(s.url));

        player = new ExoPlayer.Builder(this).build();
        view.setPlayer(player);

        player.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int state) {
                log("play: state " + stateName(state));
                if (state == Player.STATE_READY) {
                    log("play: ready, duration "
                            + Math.round(player.getDuration() / 1000.0) + "s");
                }
            }

            @Override
            public void onPlayerError(PlaybackException e) {
                // errorCodeName is the useful half and carries nothing secret.
                log("play: FAIL " + e.getErrorCodeName() + " — " + e.getMessage());
            }

            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                log("play: isPlaying " + isPlaying);
            }
        });

        player.setMediaSource(source);
        player.prepare();
        player.setPlayWhenReady(true);

        // The same heartbeat the web harness emits, in the same shape, so a
        // stuck clock looks identical whichever client produced it.
        beat = new Runnable() {
            private long last = -1;
            @Override
            public void run() {
                if (player == null) return;
                long t = player.getCurrentPosition();
                String moved = last < 0 ? "first"
                        : String.format(java.util.Locale.UK, "%.2fs", (t - last) / 1000.0);
                last = t;
                log(String.format(java.util.Locale.UK,
                        "beat t=%.2f moved=%s state=%s playing=%s buffered=%ds",
                        t / 1000.0, moved, stateName(player.getPlaybackState()),
                        player.isPlaying(), player.getBufferedPosition() / 1000));
                ui.postDelayed(this, 10000);
            }
        };
        ui.postDelayed(beat, 10000);
    }

    private static String stateName(int s) {
        switch (s) {
            case Player.STATE_IDLE: return "IDLE";
            case Player.STATE_BUFFERING: return "BUFFERING";
            case Player.STATE_READY: return "READY";
            case Player.STATE_ENDED: return "ENDED";
            default: return "?" + s;
        }
    }

    @Override
    protected void onDestroy() {
        if (beat != null) ui.removeCallbacks(beat);
        if (player != null) {
            player.release();
            player = null;
        }
        super.onDestroy();
    }
}
