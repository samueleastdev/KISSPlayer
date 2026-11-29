package com.kissplayer.player;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;

import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.dash.DashMediaSource;
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager;
import androidx.media3.exoplayer.drm.DrmSessionManager;
import androidx.media3.exoplayer.drm.FrameworkMediaDrm;
import androidx.media3.exoplayer.drm.HttpMediaDrmCallback;
import androidx.media3.exoplayer.source.MediaSource;

import java.util.Locale;

/**
 * KissPlayer, ExoPlayer stack.
 *
 * One API with a native implementation per playback stack; this is the
 * `exoplayer` one, for Android TV, Google TV, Fire TV and Android phones.
 *
 * An application embeds this and calls it. It does not build a MediaSource,
 * configure a DRM session manager or decide how many sessions a stitch gets
 * — every one of those is a playback decision, and keeping them here is what
 * stops three clients each learning them separately. See contracts/.
 */
public final class KissPlayer {

    /** Everything the host needs to hear about, without it owning playback. */
    public interface Listener {
        void onLog(String line);
    }

    private final Context context;
    private final Listener listener;
    private final Handler ui = new Handler(Looper.getMainLooper());

    private ExoPlayer player;
    private Runnable beat;

    public KissPlayer(Context context, Listener listener) {
        this.context = context;
        this.listener = listener;
    }

    public ExoPlayer player() { return player; }

    private void log(String s) { if (listener != null) listener.onLog(s); }

    /**
     * Load a DASH stream. {@code licenceUrl} null plays it clear.
     *
     * The player knows nothing about where the URL came from — a mint, a
     * config file, a hard-coded string — which is what keeps content sources
     * out of it.
     */
    public void load(String url, String licenceUrl) {
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory();

        DrmSessionManager drm = DrmSessionManager.DRM_UNSUPPORTED;
        if (licenceUrl != null) {
            log("play: DRM requesting widevine");
            drm = new DefaultDrmSessionManager.Builder()
                    .setUuidAndExoMediaDrmProvider(C.WIDEVINE_UUID,
                            FrameworkMediaDrm.DEFAULT_PROVIDER)
                    // Not multi-session: the whole stitch declares one key id,
                    // measured against the manifest, and asking the CDM to
                    // re-key per period is what froze a 2017 Samsung for
                    // thirty seconds. contracts/playback-negotiation.
                    .setMultiSession(false)
                    .build(new HttpMediaDrmCallback(licenceUrl, http));
        }

        final DrmSessionManager sessions = drm;
        MediaSource source = new DashMediaSource.Factory(http)
                .setDrmSessionManagerProvider(item -> sessions)
                .createMediaSource(MediaItem.fromUri(url));

        player = new ExoPlayer.Builder(context).build();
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
        startHeartbeat();
    }

    public void togglePlay() {
        if (player == null) return;
        player.setPlayWhenReady(!player.getPlayWhenReady());
    }

    /** Skip, clamped at zero. */
    public void skip(double seconds) {
        if (player == null) return;
        long target = player.getCurrentPosition() + (long) (seconds * 1000);
        player.seekTo(Math.max(0, target));
    }

    public void stop() {
        if (beat != null) { ui.removeCallbacks(beat); beat = null; }
        if (player != null) { player.release(); player = null; }
    }

    /**
     * The same heartbeat the web harness emits, in the same shape, so a stuck
     * clock looks identical whichever client produced it.
     */
    private void startHeartbeat() {
        beat = new Runnable() {
            private long last = -1;
            @Override
            public void run() {
                if (player == null) return;
                long t = player.getCurrentPosition();
                String moved = last < 0 ? "first"
                        : String.format(Locale.UK, "%.2fs", (t - last) / 1000.0);
                last = t;
                log(String.format(Locale.UK,
                        "beat t=%.2f moved=%s state=%s playing=%s buffered=%ds",
                        t / 1000.0, moved, stateName(player.getPlaybackState()),
                        player.isPlaying(), player.getBufferedPosition() / 1000));
                ui.postDelayed(this, 10000);
            }
        };
        ui.postDelayed(beat, 10000);
    }

    public static String stateName(int s) {
        switch (s) {
            case Player.STATE_IDLE: return "IDLE";
            case Player.STATE_BUFFERING: return "BUFFERING";
            case Player.STATE_READY: return "READY";
            case Player.STATE_ENDED: return "ENDED";
            default: return "?" + s;
        }
    }
}
