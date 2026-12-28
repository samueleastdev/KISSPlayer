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
import androidx.media3.common.Format;
import androidx.media3.common.Player;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DecoderReuseEvaluation;
import androidx.media3.exoplayer.analytics.AnalyticsListener;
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

    /**
     * WHAT THIS DEVICE HAS ALREADY TAUGHT US, SUPPLIED BY THE HOST.
     *
     * The player never touches storage - SharedPreferences here, UserDefaults
     * on Apple, localStorage on the web - so the host loads a profile and
     * hands it over, which contracts/player-api's hostHoldsStorage rule
     * permits and nothing else. Null is the supported state and means a set
     * nobody has measured: no ceiling is applied, which is correct rather
     * than cautious.
     */
    private DeviceProfile deviceProfile;

    /**
     * ONE SPAN PER RENDITION, because Media3 will not attribute a drop.
     *
     * onDroppedVideoFrames(EventTime, count, elapsedMs) says how many frames
     * were lost and over how long, and NOT which rendition lost them -
     * verified against media3-exoplayer 1.11.0, and the question that gated
     * this work. AVFoundation attributes it for you; here the client has to,
     * by holding the Format that onVideoInputFormatChanged last reported and
     * closing the span when it changes.
     *
     * That makes the attribution only as good as this listener. A span left
     * open across a format change credits one rendition's drops to another -
     * which is exactly the mistake a sum makes, arrived at by a different
     * route, and the reason the span is closed in one place.
     */
    private final List<DeviceProfileObserver.Event> playbackSpans =
            new ArrayList<>();
    private DeviceProfileObserver.Event openSpan;
    private Runnable beat;

    public KissPlayer(Context context, Listener listener) {
        this.context = context;
        this.listener = listener;
    }

    /** Only non-null on a client-side-ads title. */
    private ImaAdsLoader adsLoader;

    public ExoPlayer player() { return player; }

    /**
     * Hand over what the host loaded, BEFORE load(). The ceiling is applied to
     * the track selector as soon as the player exists, and a profile supplied
     * after that has missed the decision it was for.
     */
    public void setDeviceProfile(DeviceProfile profile) {
        this.deviceProfile = profile;
    }

    /**
     * What this session observed, for the host to fold and store. Returned
     * rather than folded here for the same reason the profile is handed in
     * rather than loaded: the fold is pure and the storage is the host's, and
     * keeping both out of the player is what lets contracts/device-profile
     * check the fold at all.
     */
    public List<DeviceProfileObserver.Event> playbackSpans() {
        closeSpan();
        return new ArrayList<>(playbackSpans);
    }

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
        applyDecodeCeiling();
        attachListeners();

        player.setMediaSource(source);
        player.prepare();
        player.setPlayWhenReady(true);
        startHeartbeat();
    }

    /**
     * ACT ON WHAT THE SET HAS ALREADY FAILED TO DECODE.
     *
     * A learned number is worth nothing until something acts on it, and until
     * this the ceiling was learned, stored, and then the television was asked
     * the same question again.
     *
     * A CEILING IS NOT A FILTER. contracts/abr excludes a rendition AT OR
     * ABOVE the one that dropped frames, which is exact and needs the ladder;
     * Media3 owns the ladder and takes two inclusive ceilings instead. So this
     * stack cannot admit a 3Mbps 720p rendition while refusing a 3Mbps 1080p
     * one, and contracts/abr carries that divergence as a table.
     *
     * BOTH CEILINGS, because a decoder fails at a frame size. A 2016 set does
     * not fail at 3Mbps, it fails at 1080p50, and a bitrate limit only catches
     * that because the two correlate on a well-behaved ladder. setMaxVideoSize
     * caps a box, so the width is set wide and the height does the work -
     * inventing an aspect ratio to cap the width properly would be inventing a
     * measurement.
     *
     * The conversion from the exact rule to the inclusive number happens in
     * DeviceProfile.facts(), identically in three languages and checked by six
     * shared fixtures, so three clients cannot each get it subtly wrong.
     */
    private void applyDecodeCeiling() {
        if (player == null || deviceProfile == null) return;
        DeviceProfile.Facts facts = DeviceProfile.facts(deviceProfile, null, 0);
        if (facts.decodePeakBitRate <= 0 && facts.decodeMaxHeight <= 0) return;

        TrackSelectionParameters.Builder b =
                player.getTrackSelectionParameters().buildUpon();
        if (facts.decodePeakBitRate > 0) {
            b.setMaxVideoBitrate((int) facts.decodePeakBitRate);
        }
        if (facts.decodeMaxHeight > 0) {
            b.setMaxVideoSize(100000, (int) facts.decodeMaxHeight);
        }
        player.setTrackSelectionParameters(b.build());

        log("device: applying a learned decode ceiling of "
                + Math.round(facts.decodePeakBitRate / 1000.0) + "kbps"
                + (facts.decodeMaxHeight > 0
                   ? " and " + (int) facts.decodeMaxHeight + "p" : "")
                + " - this set dropped frames above it before");
    }

    /**
     * Close the span for the rendition being left and open one for the
     * rendition being entered. Called on every format change and once at the
     * end, which is the only way drops land against the right rendition.
     */
    private void beginSpan(Format format) {
        closeSpan();
        if (format == null) return;
        DeviceProfileObserver.Event e = new DeviceProfileObserver.Event();
        /* Format.NO_VALUE is Integer.MIN_VALUE, so a plain > 0 test is the
           guard - an absent bitrate must not become a negative one. */
        e.indicatedBitrate = format.bitrate > 0 ? format.bitrate : 0;
        e.height = format.height > 0 ? format.height : 0;
        e.frameRate = format.frameRate > 0 ? format.frameRate : 0;
        openSpan = e;
    }

    private void closeSpan() {
        if (openSpan == null) return;
        /* A span with no media watched taught nothing. The observer would
           discard it anyway; dropping it here keeps playbackSpans() readable
           on a stream that changed rendition twice in a second. */
        if (openSpan.durationWatched > 0) playbackSpans.add(openSpan);
        openSpan = null;
    }

    /** The same listeners on both load paths, so a clear stream, a stitched
     *  one and a client-side-ads one all report in one column. */
    private void attachListeners() {
        /* WHAT THE DECODER AND THE LINE ACTUALLY DID, which is the evidence
           contracts/device-profile folds and nothing on this stack collected.
           Media3 reports all of it and this client was discarding all of it -
           the same loop the memory cliff closed on the web and the access log
           closed on Apple. */
        player.addAnalyticsListener(new AnalyticsListener() {
            @Override
            public void onVideoInputFormatChanged(EventTime t, Format format,
                                                  DecoderReuseEvaluation unused) {
                beginSpan(format);
            }

            @Override
            public void onDroppedVideoFrames(EventTime t, int dropped, long elapsedMs) {
                if (openSpan == null) return;
                openSpan.numberOfDroppedVideoFrames += Math.max(0, dropped);
                /* elapsedMs is the window these drops happened over, and the
                   only duration Media3 offers against a drop count. It
                   accumulates into the span so the denominator covers the
                   same media the numerator does. */
                openSpan.durationWatched += Math.max(0, elapsedMs) / 1000.0;
            }

            @Override
            public void onBandwidthEstimate(EventTime t, int totalLoadTimeMs,
                                            long totalBytesLoaded, long bitrateEstimate) {
                /* The LAST estimate wins rather than a mean: the observer
                   takes the final span's figure, and within a span the latest
                   is where adaptation had got to. */
                if (openSpan != null && bitrateEstimate > 0) {
                    openSpan.observedBitrate = bitrateEstimate;
                }
            }

            @Override
            public void onPlaybackStateChanged(EventTime t, int state) {
                /* A rebuffer, not a startup buffer. STATE_BUFFERING before
                   anything has played is the player filling up for the first
                   time, which every stream does and which is not a stall. */
                if (state == Player.STATE_BUFFERING && openSpan != null
                        && openSpan.durationWatched > 0) {
                    openSpan.numberOfStalls++;
                }
            }
        });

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

            /**
             * How many breaks the tag resolved to.
             *
             * media3 does not hand the IMA cue point list through, but it
             * puts the same information in the timeline: one ad GROUP per
             * break. Reading it here means the badge can say "break 2 of 3"
             * instead of "break 2", without this file reaching into the SDK
             * behind the extension.
             */
            @Override
            public void onTimelineChanged(androidx.media3.common.Timeline timeline, int reason) {
                if (timeline.getPeriodCount() == 0) return;
                androidx.media3.common.Timeline.Period p =
                        timeline.getPeriod(0, new androidx.media3.common.Timeline.Period());
                int groups = p.getAdGroupCount();
                if (groups > 0 && groups != cueCount) {
                    cueCount = groups;
                    log("ads: " + groups + " break(s) on the timeline");
                }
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
                                onAdStarted(event.getAd());
                            }
                            break;
                        case COMPLETED:
                        case SKIPPED:
                            publishAd(null);
                            break;
                        case ALL_ADS_COMPLETED:
                            log("ads: all ads completed");
                            publishAd(null);
                            break;
                        case LOG:
                            // IMA reports a creative that would not play as a
                            // LOG event rather than an error, and then simply
                            // resumes content - so a break that yielded
                            // nothing looks identical to one that never
                            // existed. MEASURED on a Fire TV (AFTMA08C15),
                            // 2026-12-11: {errorCode=402, VAST media file
                            // loading reached a timeout of 8 seconds}, eight
                            // seconds of black, no STARTED and no badge. The
                            // same build played the same tag on a handset.
                            // A break yielding no ad is normal
                            // (contracts/client-side-ads) - being unable to
                            // tell is not.
                            if (event.getAdData() != null) {
                                log("ads: " + event.getAdData());
                            }
                            break;
                        default:
                            break;
                    }
                })
                // An ad that cannot play must not take the content down with
                // it, which is the extension's default - it logs and carries
                // on. Said out loud so a missing ad is explained.
                .setAdErrorListener(error -> {
                    log("ads: ERROR " + error.getError().getMessage());
                    publishAd(null);
                })
                .build();

        DefaultMediaSourceFactory factory = new DefaultMediaSourceFactory(http)
                .setLocalAdInsertionComponents(unused -> adsLoader, view);

        player = new ExoPlayer.Builder(context).setMediaSourceFactory(factory).build();
        adsLoader.setPlayer(player);
        applyDecodeCeiling();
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

    /**
     * The badge's state for a CLIENT-SIDE ad, or null when none is playing.
     *
     * A client-side title has no breaks on the content timeline - the mint
     * returns the asset clear - so the SSAI badge, which is derived from
     * that list, can never fire for it. The SDK is the only thing that
     * knows. contracts/demo-layout.
     */
    private AdBadge.State sdkAd;

    private void publishAd(AdBadge.State s) { sdkAd = s; }

    /**
     * The badge's state right now, with a LIVE countdown, or null when no
     * client-side ad is on screen.
     *
     * The countdown comes from the PLAYER, not from an SDK event. While an
     * inserted ad plays, ExoPlayer's own clock is the ad's - `getDuration`
     * and `getCurrentPosition` describe the creative, not the programme -
     * so the number is already there and correct. The Android IMA AdEvent
     * has no progress payload to read instead; reaching for one cost a
     * compile error and this is the better answer anyway, because it cannot
     * disagree with what is actually being decoded.
     */
    public AdBadge.State adBadgeState() {
        if (sdkAd == null) return null;
        if (player == null || !player.isPlayingAd()) return sdkAd;
        long dur = player.getDuration();
        if (dur <= 0) return sdkAd;
        double left = Math.max(0, (dur - player.getCurrentPosition()) / 1000.0);
        return new AdBadge.State(sdkAd.kind, left, sdkAd.podIndex, sdkAd.podCount,
                                 sdkAd.breakIndex, sdkAd.breakCount, sdkAd.skippable);
    }

    /**
     * Where a pod sits in the programme, from its scheduled OFFSET rather
     * than its index: the SDKs disagree about whether a pod index is
     * zero-based and an offset does not. 0 is a preroll, a negative offset
     * is a postroll - "the end" is not a number - and anything else is a
     * midroll.
     */
    private void onAdStarted(com.google.ads.interactivemedia.v3.api.Ad ad) {
        com.google.ads.interactivemedia.v3.api.AdPodInfo pod = ad.getAdPodInfo();
        double offset = pod.getTimeOffset();
        String kind = offset == 0 ? "preroll" : (offset < 0 ? "postroll" : "midroll");
        int breakIndex = pod.getPodIndex() + 1;
        if (offset < 0 && cueCount > 0) breakIndex = cueCount;
        log("ads: break " + breakIndex + " of " + cueCount
                + ", ad " + pod.getAdPosition() + " of " + pod.getTotalAds()
                + ", " + Math.round(ad.getDuration()) + "s"
                + (ad.isSkippable() ? ", skippable" : ""));
        publishAd(new AdBadge.State(kind, ad.getDuration(),
                pod.getAdPosition(), pod.getTotalAds(),
                breakIndex, cueCount, ad.isSkippable()));
    }

    /** How many breaks the tag resolved to, so the badge can say "of 3". */
    private int cueCount;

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
