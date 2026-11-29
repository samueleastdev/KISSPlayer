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
import android.widget.ArrayAdapter;
import android.widget.FrameLayout;
import android.widget.ListView;

import androidx.annotation.OptIn;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.ui.PlayerView;

import com.kissplayer.player.KissControlsView;
import com.kissplayer.player.KissPlayer;
import com.kissplayer.player.ThumbnailIndex;
import com.kissplayer.player.TimeBase;

@OptIn(markerClass = UnstableApi.class)
public class MainActivity extends Activity {

    private static final String TAG = "KissExo";

    private KissPlayer kiss;
    private PlayerView view;
    private ListView list;
    private KissControlsView controls;
    private ThumbnailIndex thumbs;
    private java.util.List<TimeBase.Break> breaks = new java.util.ArrayList<>();
    private FrameLayout root;
    private java.util.List<Catalogue.Item> items = new java.util.ArrayList<>();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private Runnable progress;

    private static void log(String s) { Log.i(TAG, s); }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Two surfaces: a list of what you can watch, and the player you
        // get to by picking one. contracts/demo-layout. Only one is up at a
        // time, and nothing plays until something is chosen.
        view = new PlayerView(this);
        // Controls. The probe never had any -- it rendered video and logged,
        // which is enough to measure a device and not enough to judge one.
        // contracts/demo-layout asks every client for play/pause and seek,
        // and on a television the D-pad drives ExoPlayer's own controller.
        // Our own controls, not ExoPlayer's. The default one gives a plain
        // bar and a speed menu; contracts/demo-layout asks for one block per
        // period, an ad badge and a scrub frame.
        view.setUseController(false);
        controls = new KissControlsView(this);

        list = new ListView(this);
        list.setBackgroundColor(0xFF101418);
        insetSafeArea(list);

        root = new FrameLayout(this);
        root.addView(list, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(view, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(controls, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        showLibrary();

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

        showCatalogue(cfg);
    }

    /**
     * Keep UI out of the overscan.
     *
     * A television crops the edges of what it is sent -- how much is the
     * panel's business, not the app's -- so anything drawn at the edge is
     * simply not on screen. Measured here: the clock and the settings button
     * were both half off a Technika panel. 5% a side is the usual allowance
     * and what Android TV asks for.
     *
     * The video itself is deliberately NOT inset: it should fill the panel
     * and be cropped like any other picture. Only the controls move in.
     */
    private void insetForOverscan(PlayerView v) {
        android.view.View controller = v.findViewById(androidx.media3.ui.R.id.exo_controller);
        if (controller != null) insetSafeArea(controller);
    }

    private void insetSafeArea(android.view.View v) {
        android.util.DisplayMetrics m = getResources().getDisplayMetrics();
        int x = Math.round(m.widthPixels * 0.05f);
        int y = Math.round(m.heightPixels * 0.05f);
        v.setPadding(x, y, x, y);
        // Only a ViewGroup can draw past its padding; a plain View cannot.
        if (v instanceof ViewGroup) ((ViewGroup) v).setClipToPadding(false);
    }

    /** The list. Nothing plays until a row is chosen. */
    private void showCatalogue(OTNet.Config cfg) {
        items = Catalogue.load(this, Catalogue.streams(this), cfg != null);
        String[] rows = new String[items.size()];
        for (int i = 0; i < items.size(); i++) {
            Catalogue.Item it = items.get(i);
            rows[i] = it.subtitle.isEmpty() ? it.title : it.title + "\n" + it.subtitle;
        }
        list.setAdapter(new ArrayAdapter<>(this,
                android.R.layout.simple_list_item_1, rows));
        list.setOnItemClickListener((parent, v, position, id) -> play(items.get(position), cfg));
        log("status: ready — " + items.size() + " item(s). OTNet first.");
    }

    private void play(Catalogue.Item item, OTNet.Config cfg) {
        showPlayer();
        if (!item.isOtnet()) {
            log("status: " + item.title);
            start(OTNet.direct(item.url));
            return;
        }
        log("status: minting OTNet session…");
        new Thread(() -> {
            try {
                // A hint, not a decision: the mint answers with the protocol
                // and we obey it. See contracts/playback-negotiation.
                final OTNet.Session s = OTNet.resolve(cfg, item.contentId, "dash");
                ui.post(() -> start(s));
            } catch (Exception e) {
                ui.post(() -> { log("status: mint failed: " + e.getMessage()); showLibrary(); });
            }
        }).start();
    }

    /** Drive the controls off the player's clock. */
    private void startProgress() {
        if (progress != null) ui.removeCallbacks(progress);
        progress = new Runnable() {
            @Override public void run() {
                if (kiss != null && kiss.player() != null) {
                    controls.setProgress(kiss.player().getCurrentPosition() / 1000.0,
                            Math.max(0, kiss.player().getDuration()) / 1000.0,
                            kiss.player().isPlaying());
                }
                ui.postDelayed(this, 250);
            }
        };
        ui.post(progress);
    }

    /** Scrub thumbnails and chapters. Both optional; a title with neither
     *  plays exactly as before. */
    private void loadSidecars(OTNet.Session s) {
        if (s.bifUrl != null) {
            new Thread(() -> {
                ThumbnailIndex idx = ThumbnailIndex.load(s.bifUrl);
                if (idx == null) return;
                thumbs = idx;
                log("thumbnails: " + idx.count + " frame(s), " + idx.interval + "s apart");
            }).start();
        }
        if (s.metadataUrl != null) {
            new Thread(() -> {
                java.util.List<KissControlsView.Chapter> cs =
                        Chapters.load(s.metadataUrl, breaks);
                if (cs.isEmpty()) return;
                ui.post(() -> controls.setChapters(cs));
                log(cs.size() + " chapter(s) from the sidecar, source times converted");
            }).start();
        }
    }

    private void showLibrary() {
        list.setVisibility(android.view.View.VISIBLE);
        view.setVisibility(android.view.View.GONE);
        list.requestFocus();
    }

    private void showPlayer() {
        list.setVisibility(android.view.View.GONE);
        view.setVisibility(android.view.View.VISIBLE);
        view.requestFocus();
    }

    /** Subtitles cycle on the up key: off, then each track the stream has. */
    private int subIndex = -1;

    private void cycleSubtitles() {
        if (kiss == null) return;
        java.util.List<String> tracks = kiss.textTracks();
        if (tracks.isEmpty()) { log("status: this stream carries no subtitles"); return; }
        subIndex = subIndex + 1 >= tracks.size() ? -1 : subIndex + 1;
        kiss.selectText(subIndex);
        log("status: subtitles " + (subIndex < 0 ? "off" : tracks.get(subIndex)));
    }

    @Override
    public boolean onKeyDown(int code, android.view.KeyEvent e) {
        if (view.getVisibility() == android.view.View.VISIBLE && kiss != null) {
            if (code == android.view.KeyEvent.KEYCODE_DPAD_CENTER
                    || code == android.view.KeyEvent.KEYCODE_ENTER) {
                kiss.togglePlay(); return true;
            }
            if (code == android.view.KeyEvent.KEYCODE_DPAD_LEFT)  { kiss.skip(-10); return true; }
            if (code == android.view.KeyEvent.KEYCODE_DPAD_RIGHT) { kiss.skip(10);  return true; }
            if (code == android.view.KeyEvent.KEYCODE_DPAD_UP)    { cycleSubtitles(); return true; }
        }
        return super.onKeyDown(code, e);
    }

    /** Back closes the player and stops it, rather than leaving audio behind
     *  a list with nothing on screen to pause it. */
    @Override
    public void onBackPressed() {
        if (view.getVisibility() == android.view.View.VISIBLE) {
            if (kiss != null) { kiss.stop(); kiss = null; }
            showLibrary();
            return;
        }
        super.onBackPressed();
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

        String licence = null;
        if (s.encrypted) {
            licence = s.licenceUrl("widevine");
            if (licence == null) {
                log("status: encrypted but the mint returned no session token");
                return;
            }
        }

        // Playback is the player's. This activity supplies a URL and a
        // licence endpoint and renders the surface; it does not build a
        // MediaSource or decide how a stitch is keyed.
        breaks = new java.util.ArrayList<>();
        for (OTNet.AdBreak b : s.adBreaks) breaks.add(new TimeBase.Break(b.startTime, b.duration));
        controls.setTitle(s.title == null ? "OTNet" : s.title,
                (s.encrypted ? "DRM" : "clear") + "  ·  " + s.adBreaks.size() + " ad breaks");
        controls.setBreaks(breaks);

        kiss = new KissPlayer(this, MainActivity::log);
        kiss.load(s.url, licence);
        view.setPlayer(kiss.player());
        startProgress();
        loadSidecars(s);
    }

    @Override
    protected void onDestroy() {
        if (kiss != null) { kiss.stop(); kiss = null; }
        super.onDestroy();
    }
}
