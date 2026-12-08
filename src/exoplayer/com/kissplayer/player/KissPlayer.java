package com.kissplayer.player;

import android.content.Context;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;

import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.Tracks;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.dash.DashMediaSource;
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager;
import androidx.media3.exoplayer.drm.DrmSessionManager;
import androidx.media3.exoplayer.drm.FrameworkMediaDrm;
import androidx.media3.exoplayer.drm.HttpMediaDrmCallback;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.source.MediaSource;
import androidx.media3.exoplayer.ima.ImaAdsLoader;
import androidx.media3.ui.PlayerView;

import java.util.ArrayList;
import java.util.List;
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

    /** Only non-null on a client-side-ads title. */
    private ImaAdsLoader adsLoader;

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
        attachListeners();

        player.setMediaSource(source);
        player.prepare();
        player.setPlayWhenReady(true);
        startHeartbeat();
    }

    /** The same listeners on both load paths, so a clear stream, a stitched
     *  one and a client-side-ads one all report in one column. */
    private void attachListeners() {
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
    }

    /**
     * Load a clear stream and have IMA insert ads into it.
     *
     * contracts/client-side-ads. The CONTENT TIMELINE IS UNTOUCHED - this
     * asset comes back from the mint with no breaks - so no break list is
     * passed anywhere and the shared conversion stays the identity, which is
     * what makes a BIF or a chapter list right on this title without anybody
     * remembering a rule.
     *
     * Note what this stack does NOT need, and the other two do. media3
     * inserts the ads into the SAME player through AdsMediaSource, so there
     * is no separate ad player to pause content for, no content-resume
     * callback to wire, and no "load paused so the SDK can start it" dance:
     * ExoPlayer plays ad periods and content periods out of one timeline.
     * The Apple and web clients both needed all three. Same contract,
     * genuinely less work here.
     *
     * `view` is the PlayerView, which media3 accepts directly as the
     * AdViewProvider - IMA renders into it and reports its own obstructions.
     */
    public void loadWithAds(String url, String adTag, PlayerView view) {
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory();

        // NEVER LOG THE TAG. Its query string carries cust_params, a
        // correlator and, in production, identifiers - the same rule as a
        // licence URL.
        log("ads: requesting (" + adTag.length() + "-character tag)");

        adsLoader = new ImaAdsLoader.Builder(context)
                .setAdEventListener(event -> {
                    switch (event.getType()) {
                        case LOADED:
                            log("ads: ad loaded");
                            break;
                        case CONTENT_PAUSE_REQUESTED:
                            log("ads: content paused for an ad");
                            break;
                        case CONTENT_RESUME_REQUESTED:
                            log("ads: content resumed");
                            break;
                        case STARTED:
                            if (event.getAd() != null) {
                                // TWO COUNTERS, not one. "Ad 1 of 3" is the
                                // position within this pod; the break's own
                                // index in the programme is a different
                                // number, and a client that logs only the
                                // first cannot say which break it is in.
                                // podIndex is 0-based and -1 for a postroll,
                                // which is IMA's way of saying "after the
                                // end" rather than a missing value.
                                com.google.ads.interactivemedia.v3.api.AdPodInfo pod =
                                        event.getAd().getAdPodInfo();
                                int breakNo = pod.getPodIndex();
                                log("ads: break " + (breakNo < 0 ? "postroll"
                                                : String.valueOf(breakNo + 1))
                                        + ", ad " + pod.getAdPosition()
                                        + " of " + pod.getTotalAds()
                                        + ", " + Math.round(event.getAd().getDuration()) + "s"
                                        + (event.getAd().isSkippable() ? ", skippable" : ""));
                            }
                            break;
                        case ALL_ADS_COMPLETED:
                            log("ads: all ads completed");
                            break;
                        default:
                            break;
                    }
                })
                // An ad that cannot play must not take the content down with
                // it, which is the extension's default - it logs and carries
                // on. Said out loud so a missing ad is explained.
                .setAdErrorListener(error ->
                        log("ads: ERROR " + error.getError().getMessage()))
                .build();

        DefaultMediaSourceFactory factory = new DefaultMediaSourceFactory(http)
                .setLocalAdInsertionComponents(unused -> adsLoader, view);

        player = new ExoPlayer.Builder(context).setMediaSourceFactory(factory).build();
        adsLoader.setPlayer(player);
        attachListeners();

        MediaItem item = new MediaItem.Builder()
                .setUri(url)
                .setAdsConfiguration(
                        new MediaItem.AdsConfiguration.Builder(Uri.parse(adTag)).build())
                .build();
        player.setMediaItem(item);
        player.prepare();
        player.setPlayWhenReady(true);
        startHeartbeat();
    }

    /** True while an ad period is playing. The transport reads it so seeking
     *  cannot run through a break. */
    public boolean isPlayingAd() {
        return player != null && player.isPlayingAd();
    }

    /**
     * Text tracks the stream carries, as language tags.
     *
     * Rendered by ExoPlayer's own text pipeline, which is what `mse` and
     * `avplayer` both had to abandon: those frameworks re-anchor cue times
     * when a track is enabled, so cues drift further out at every ad
     * boundary on a stitched stream. **Whether ExoPlayer does the same is
     * not known** -- nobody has watched cues across a splice here. Until
     * somebody does, this is subtitles that exist rather than subtitles
     * that are known to be in time. contracts/subtitles.
     */
    public List<String> textTracks() {
        List<String> out = new ArrayList<>();
        if (player == null) return out;
        for (Tracks.Group g : player.getCurrentTracks().getGroups()) {
            if (g.getType() != C.TRACK_TYPE_TEXT) continue;
            for (int i = 0; i < g.length; i++) {
                String lang = g.getTrackFormat(i).language;
                out.add(lang == null ? "und" : lang);
            }
        }
        return out;
    }

    /** Index into textTracks(), or -1 for off. */
    public void selectText(int index) {
        if (player == null) return;
        TrackSelectionParameters.Builder b =
                player.getTrackSelectionParameters().buildUpon();
        if (index < 0) {
            b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true);
            player.setTrackSelectionParameters(b.build());
            return;
        }
        b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false);
        int seen = 0;
        for (Tracks.Group g : player.getCurrentTracks().getGroups()) {
            if (g.getType() != C.TRACK_TYPE_TEXT) continue;
            for (int i = 0; i < g.length; i++) {
                if (seen++ == index) {
                    b.setOverrideForType(new TrackSelectionOverride(g.getMediaTrackGroup(), i));
                    player.setTrackSelectionParameters(b.build());
                    return;
                }
            }
        }
    }

    /**
     * Audio renditions, as language tags.
     *
     * The stitched demo title carries six, and until now no client but the
     * Roku let a viewer reach any of them. parity.json audio.discover.
     */
    public List<String> audioTracks() {
        List<String> out = new ArrayList<>();
        if (player == null) return out;
        for (Tracks.Group g : player.getCurrentTracks().getGroups()) {
            if (g.getType() != C.TRACK_TYPE_AUDIO) continue;
            for (int i = 0; i < g.length; i++) {
                String lang = g.getTrackFormat(i).language;
                out.add(lang == null ? "und" : lang);
            }
        }
        return out;
    }

    /** Index into audioTracks(). */
    public void selectAudio(int index) {
        if (player == null || index < 0) return;
        TrackSelectionParameters.Builder b =
                player.getTrackSelectionParameters().buildUpon();
        int seen = 0;
        for (Tracks.Group g : player.getCurrentTracks().getGroups()) {
            if (g.getType() != C.TRACK_TYPE_AUDIO) continue;
            for (int i = 0; i < g.length; i++) {
                if (seen++ == index) {
                    b.setOverrideForType(new TrackSelectionOverride(g.getMediaTrackGroup(), i));
                    player.setTrackSelectionParameters(b.build());
                    return;
                }
            }
        }
    }

    /** Seek to an absolute position, which is what a drag on the bar needs -
     *  skip(delta) cannot express "land here". */
    public void seekTo(double seconds) {
        if (player == null) return;
        long ms = Math.round(Math.max(0, seconds) * 1000.0);
        if (player.getDuration() > 0) ms = Math.min(ms, player.getDuration() - 1);
        player.seekTo(ms);
    }

    public double position() {
        return player == null ? 0 : player.getCurrentPosition() / 1000.0;
    }

    public double duration() {
        return player == null || player.getDuration() <= 0
                ? 0 : player.getDuration() / 1000.0;
    }

    public boolean isPlaying() {
        return player != null && player.isPlaying();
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
        // The ads loader is detached BEFORE the player is released: it holds
        // a reference to it, and releasing the player first leaves the loader
        // talking to a dead object across the next item.
        if (adsLoader != null) {
            adsLoader.setPlayer(null);
            adsLoader.release();
            adsLoader = null;
        }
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
