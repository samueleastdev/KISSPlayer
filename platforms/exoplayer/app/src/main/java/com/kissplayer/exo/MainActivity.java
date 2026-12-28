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
import com.kissplayer.player.DeviceProfile;
import com.kissplayer.player.DeviceProfileObserver;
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
    /** Kept so the chapter picker has something to list. */
    private java.util.List<KissControlsView.Chapter> chapters = new java.util.ArrayList<>();
    private java.util.List<TimeBase.Break> breaks = new java.util.ArrayList<>();
    private FrameLayout root;
    private java.util.List<Catalogue.Item> items = new java.util.ArrayList<>();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private Runnable progress;
    /** Which row is playing, so the list can mark it on return. */
    private String playingId;
    /** The row that was chosen. The player shows ITS title, not the mint's:
     *  the catalogue is what the viewer picked from, and a list that says
     *  "KISSPlayer SSAI Demo Video" opening a player that says "KISSPlayer
     *  Demo Video" reads as having played the wrong thing. The mint's own
     *  title is still logged, where it is evidence rather than chrome. */
    private Catalogue.Item playing;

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
        // The controls are a surface; this wires them to the player. Without
        // it they drew a timeline and answered nothing on a handset.
        // contracts/demo-layout.
        controls.setActions(new KissControlsView.Actions() {
            @Override public void onTogglePlay() {
                if (kiss != null) kiss.togglePlay();
            }

            @Override public void onSeek(double seconds) {
                if (kiss == null) return;
                // Seeking is blocked inside a break: the ad is the thing the
                // viewer is supposed to watch, and a bar that lets them past
                // it is a bar that lies about what it will do.
                if (kiss.isPlayingAd()) {
                    log("status: seeking is blocked during an ad break");
                    return;
                }
                kiss.seekTo(seconds);
            }

            @Override public android.graphics.Bitmap onScrubPreview(double seconds) {
                // Indexed by SOURCE time, converted from the playhead, and
                // null inside a break - there is no source frame there and
                // showing none is the correct answer.
                // contracts/thumbnail-scrubbing.
                if (thumbs == null) return null;
                return thumbs.frameAtStitched(seconds, breaks);
            }

            @Override public void onSubtitles() { pickSubtitles(); }

            @Override public void onAudio() { pickAudio(); }

            @Override public void onChapters() { pickChapter(); }
        });

        list = new ListView(this);
        list.setBackgroundColor(0xFF101418);
        // A real list: rows with their own ground, a divider, and no
        // highlight bleeding through from the platform theme.
        list.setDivider(new android.graphics.drawable.ColorDrawable(0xFF1B2127));
        list.setDividerHeight(1);
        list.setSelector(new android.graphics.drawable.ColorDrawable(0x00000000));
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
     * Keep UI out of the overscan -- on a television, and only there.
     *
     * A television crops the edges of what it is sent -- how much is the
     * panel's business, not the app's -- so anything drawn at the edge is
     * simply not on screen. Measured here: the clock and the settings button
     * were both half off a Technika panel. 5% a side is the usual allowance
     * and what Android TV asks for.
     *
     * A HANDSET CROPS NOTHING, and 5% of 2340 is a 117px band of nothing at
     * each end of the list. The controls already make this distinction;
     * the list did not. contracts/demo-layout.
     *
     * The video itself is deliberately NOT inset: it should fill the panel
     * and be cropped like any other picture. Only the UI moves in.
     */
    private void insetSafeArea(android.view.View v) {
        android.util.DisplayMetrics m = getResources().getDisplayMetrics();
        int x, y;
        if (isTelevision()) {
            x = Math.round(m.widthPixels * 0.05f);
            y = Math.round(m.heightPixels * 0.05f);
        } else {
            x = 0;
            y = Math.round(8 * m.density);
        }
        v.setPadding(x, y, x, y);
        // Only a ViewGroup can draw past its padding; a plain View cannot.
        if (v instanceof ViewGroup) ((ViewGroup) v).setClipToPadding(false);
    }

    /** A leanback device. Decides the insets, and whether the player is
     *  allowed to turn the screen on its side. */
    private boolean isTelevision() {
        return (getResources().getConfiguration().uiMode
                & android.content.res.Configuration.UI_MODE_TYPE_MASK)
                == android.content.res.Configuration.UI_MODE_TYPE_TELEVISION;
    }

    /** The list. Nothing plays until a row is chosen. */
    private void showCatalogue(OTNet.Config cfg) {
        items = Catalogue.load(this, Catalogue.streams(this), cfg != null);
        // TWO LINES PER ROW, not one TextView with a newline in it.
        // simple_list_item_1 with "title\nsubtitle" rendered both at the same
        // weight and size, which reads as a wall of text rather than a list -
        // and the other clients all show the title and what the item is for
        // as distinct things. contracts/demo-layout: "Title, what it is for,
        // what it showcases".
        list.setAdapter(new ArrayAdapter<Catalogue.Item>(this, 0, items) {
            @Override
            public android.view.View getView(int position, android.view.View convertView,
                                             android.view.ViewGroup parent) {
                float d = getResources().getDisplayMetrics().density;
                android.widget.LinearLayout row;
                if (convertView instanceof android.widget.LinearLayout) {
                    row = (android.widget.LinearLayout) convertView;
                } else {
                    row = new android.widget.LinearLayout(MainActivity.this);
                    row.setOrientation(android.widget.LinearLayout.VERTICAL);
                    row.setPadding(Math.round(20 * d), Math.round(16 * d),
                                   Math.round(20 * d), Math.round(16 * d));
                    android.widget.TextView t = new android.widget.TextView(MainActivity.this);
                    t.setId(1);
                    t.setTextColor(0xFFEDF1F5);
                    t.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 17);
                    android.widget.TextView sub = new android.widget.TextView(MainActivity.this);
                    sub.setId(2);
                    sub.setTextColor(0xFF8A94A0);
                    sub.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 13);
                    sub.setPadding(0, Math.round(3 * d), 0, 0);
                    row.addView(t);
                    row.addView(sub);
                }
                Catalogue.Item it = items.get(position);
                ((android.widget.TextView) row.findViewById(1)).setText(it.title);
                android.widget.TextView sub = row.findViewById(2);
                sub.setText(it.subtitle);
                sub.setVisibility(it.subtitle.isEmpty()
                        ? android.view.View.GONE : android.view.View.VISIBLE);
                // The row that is playing is marked, so returning to the list
                // does not lose your place.
                row.setBackgroundColor(it.id.equals(playingId) ? 0xFF1E2630 : 0xFF141A20);
                return row;
            }
        });
        list.setOnItemClickListener((parent, v, position, id) -> {
            playingId = items.get(position).id;
            playing = items.get(position);
            play(items.get(position), cfg);
        });
        log("status: ready — " + items.size() + " item(s). OTNet first.");
    }

    private void play(Catalogue.Item item, OTNet.Config cfg) {
        showPlayer();
        if (!item.isOtnet() && !item.isCsai()) {
            log("status: " + item.title);
            start(OTNet.direct(item.url));
            return;
        }
        final boolean csai = item.isCsai();
        log("status: " + (csai ? "minting clean content for client-side ads…"
                               : "minting OTNet session…"));
        new Thread(() -> {
            try {
                // A hint, not a decision: the mint answers with the protocol
                // and we obey it. See contracts/playback-negotiation.
                final OTNet.Session s = OTNet.resolve(cfg, item.contentId, "dash");
                ui.post(() -> {
                    if (csai) startWithAds(s, item);
                    else start(s);
                });
            } catch (Exception e) {
                ui.post(() -> { log("status: mint failed: " + e.getMessage()); showLibrary(); });
            }
        }).start();
    }

    /**
     * Client-side ads: clean content from the mint, ads from the ad server.
     *
     * NO BREAK LIST IS KEPT, which is the correctness argument rather than an
     * omission - this asset is returned unstitched, so the playhead already
     * IS source time and the shared conversion must stay the identity.
     * contracts/client-side-ads.
     */
    private void startWithAds(OTNet.Session s, Catalogue.Item item) {
        if (!"dash".equals(s.protocol)) {
            log("status: the mint chose " + s.protocol
                    + ", and this client only parses DASH");
            return;
        }
        // If a client-side title ever comes back stitched, say so rather than
        // playing it as though it were not.
        if (!s.adBreaks.isEmpty()) {
            log("status: WARNING this CSAI asset returned " + s.adBreaks.size()
                    + " stitched break(s); its ads are supposed to be client-side only");
        }
        log("status: " + (s.title == null ? "CSAI" : s.title) + " — client-side ads");

        // EMPTY break list, deliberately: the bar must not draw blocks for a
        // title whose ads are not in its timeline. Cue marks are the honest
        // picture here and are not drawn yet on this stack.
        breaks = new java.util.ArrayList<>();
        controls.setTitle(titleOf(s), "clear  ·  client-side ads");
        controls.setBreaks(breaks);
        // The chrome fades on a timer, and the mint has just spent a second or
        // two of it: bring it back now there is something to show.
        controls.poke();

        kiss = new KissPlayer(this, MainActivity::log);
        kiss.setDeviceProfile(loadDeviceProfile());
        // The PlayerView is handed over as the AdViewProvider: IMA renders
        // into it and reports its own obstructions to the viewability
        // measurement. That is the media3 way, and the reason this stack
        // needs no ad container of its own.
        kiss.loadWithAds(s.url, item.adTag, view);
        view.setPlayer(kiss.player());
        startProgress();
    }

    /** The track buttons only appear when there is something behind them -
     *  a control that cannot do anything is worse than no control. */
    private void refreshTrackButtons() {
        if (kiss == null) { controls.setTrackButtons(false, false); return; }
        controls.setTrackButtons(!kiss.textTracks().isEmpty(),
                                 kiss.audioTracks().size() > 1);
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
                    // The badge for a CLIENT-SIDE ad, which the content
                    // timeline knows nothing about. Null on every other
                    // title, where the badge comes from the break list
                    // instead. contracts/demo-layout.
                    controls.setSdkAd(kiss.adBadgeState());
                    // Tracks arrive after the manifest is parsed, not at load,
                    // so the buttons are reassessed on the same tick that
                    // drives the bar rather than once and wrongly.
                    refreshTrackButtons();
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
                ui.post(() -> { chapters = cs; controls.setChapters(cs); });
                log(cs.size() + " chapter(s) from the sidecar, source times converted");
            }).start();
        }
    }

    private void showLibrary() {
        list.setVisibility(android.view.View.VISIBLE);
        view.setVisibility(android.view.View.GONE);
        controls.setVisibility(android.view.View.GONE);
        systemBars(true);
        orientation(false);
        registerBack(false);
        list.requestFocus();
    }

    private void showPlayer() {
        list.setVisibility(android.view.View.GONE);
        view.setVisibility(android.view.View.VISIBLE);
        // The controls belong to the PLAYER surface. They were added to the
        // root once and never hidden, so they sat over the list as well.
        controls.setVisibility(android.view.View.VISIBLE);
        systemBars(false);
        orientation(true);
        registerBack(true);
        controls.poke();
        view.requestFocus();
    }

    /**
     * A full-screen player on a handset is a LANDSCAPE one.
     *
     * contracts/demo-layout asks for full screen, and hiding the system bars
     * is only half of it: in portrait a 16:9 programme is a band across the
     * middle of a 20:9 panel with the controls stranded at the bottom of the
     * screen, nowhere near the picture. Every player a viewer has used turns
     * the screen on its side instead. The list stays as the device is held.
     *
     * A television has no sensor and no portrait, so this does nothing there.
     */
    private void orientation(boolean player) {
        if (isTelevision()) return;
        setRequestedOrientation(player
                ? android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                : android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
    }

    /**
     * Hide the status and navigation bars while the player is up.
     *
     * contracts/demo-layout asks for a FULL-SCREEN player, and on a handset
     * that means immersive: the picture was letterboxed between a status bar
     * and a navigation bar, and in landscape the nav bar sat down the side of
     * it. Transient-by-swipe rather than permanently gone, so the viewer can
     * still get out.
     */
    private void systemBars(boolean visible) {
        android.view.Window win = getWindow();
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            android.view.WindowInsetsController ctl = win.getInsetsController();
            if (ctl == null) return;
            if (visible) {
                ctl.show(android.view.WindowInsets.Type.systemBars());
            } else {
                ctl.setSystemBarsBehavior(android.view.WindowInsetsController
                        .BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                ctl.hide(android.view.WindowInsets.Type.systemBars());
            }
        } else {
            win.getDecorView().setSystemUiVisibility(visible ? 0
                    : android.view.View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | android.view.View.SYSTEM_UI_FLAG_FULLSCREEN
                    | android.view.View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | android.view.View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | android.view.View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | android.view.View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
    }

    /**
     * Audio, subtitles and chapters, as a list you choose from.
     *
     * A dialog rather than a cycle: contracts/demo-layout says a cycle stops
     * being the right control once there are two dimensions - six audio
     * languages and six subtitle languages is twelve presses to get back to
     * where you started - and a cycle cannot show you what is selected.
     *
     * DARK, because the platform's default dialog is a white sheet over a
     * film. It is one argument to the builder and it is the difference
     * between a player and a test harness.
     */
    private android.app.AlertDialog.Builder sheet(String title) {
        return new android.app.AlertDialog.Builder(this,
                        android.R.style.Theme_Material_Dialog_Alert)
                .setTitle(title);
    }

    private void pickAudio() {
        if (kiss == null) return;
        final java.util.List<String> tracks = kiss.audioTracks();
        if (tracks.isEmpty()) { log("status: one audio track only"); return; }
        sheet("Audio")
                .setItems(tracks.toArray(new String[0]), (d, which) -> {
                    kiss.selectAudio(which);
                    log("status: audio " + tracks.get(which));
                })
                .show();
    }

    /**
     * Subtitles, with Off at the top and a tick on what is on.
     *
     * This was a cycle on the up key, which is the right control on a remote
     * and no control at all in the hand: there is no up key on a phone, and a
     * cycle never shows which track is running.
     */
    private void pickSubtitles() {
        if (kiss == null) return;
        final java.util.List<String> tracks = kiss.textTracks();
        if (tracks.isEmpty()) { log("status: this stream carries no subtitles"); return; }
        String[] rows = new String[tracks.size() + 1];
        rows[0] = "Off";
        for (int i = 0; i < tracks.size(); i++) rows[i + 1] = tracks.get(i);
        sheet("Subtitles")
                .setSingleChoiceItems(rows, subIndex + 1, (d, which) -> {
                    subIndex = which - 1;
                    kiss.selectText(subIndex);
                    log("status: subtitles " + (subIndex < 0 ? "off" : tracks.get(subIndex)));
                    d.dismiss();
                })
                .show();
    }

    private void pickChapter() {
        if (kiss == null || chapters.isEmpty()) {
            log("status: this title carries no chapters");
            return;
        }
        String[] rows = new String[chapters.size()];
        for (int i = 0; i < chapters.size(); i++) {
            KissControlsView.Chapter ch = chapters.get(i);
            rows[i] = clockOf(ch.start) + "  " + ch.title;
        }
        sheet("Chapters")
                .setItems(rows, (d, which) -> kiss.seekTo(chapters.get(which).start))
                .show();
    }

    /** What the player calls this title: the row that was chosen, falling
     *  back to the mint's own title for a direct URL with no row. */
    private String titleOf(OTNet.Session s) {
        if (playing != null && playing.title != null) return playing.title;
        return s.title == null ? "KissPlayer" : s.title;
    }

    private static String clockOf(double s) {
        int t = (int) Math.max(0, s);
        return String.format(java.util.Locale.UK, "%d:%02d", t / 60, t % 60);
    }

    /** Which subtitle track is on, -1 for off. Shared by the remote's cycle
     *  and the handset's picker so the two never disagree. */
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
    private void closePlayer() {
        if (kiss != null) { kiss.stop(); kiss = null; }
        showLibrary();
    }

    /**
     * Back, which on a modern Android is not onBackPressed any more.
     *
     * MEASURED on Android 16: back from the player left the app altogether
     * and the list never came back. With targetSdk 33 and up the platform
     * dispatches to an OnBackInvokedCallback and SKIPS onBackPressed
     * entirely, so an override of it is simply never called - it compiles,
     * reads correctly, and does nothing. The callback is registered only
     * while the player is up, which is also what makes back on the LIST fall
     * through to leaving the app.
     */
    private Object backCallback;

    private void registerBack(boolean playerUp) {
        if (android.os.Build.VERSION.SDK_INT < 33) return;
        android.window.OnBackInvokedDispatcher d = getOnBackInvokedDispatcher();
        if (playerUp) {
            if (backCallback != null) return;
            android.window.OnBackInvokedCallback cb = this::closePlayer;
            d.registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, cb);
            backCallback = cb;
        } else if (backCallback != null) {
            d.unregisterOnBackInvokedCallback(
                    (android.window.OnBackInvokedCallback) backCallback);
            backCallback = null;
        }
    }

    /** The pre-33 path, still live on a Fire TV. */
    @Override
    public void onBackPressed() {
        if (view.getVisibility() == android.view.View.VISIBLE) { closePlayer(); return; }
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
        // The break's TYPE comes along, because the badge says "before" and
        // "after" and inferring that from a position would be inventing data
        // the mint already supplies. contracts/demo-layout.
        for (OTNet.AdBreak b : s.adBreaks) {
            breaks.add(new TimeBase.Break(b.startTime, b.duration, b.type, false));
        }
        controls.setTitle(titleOf(s),
                (s.encrypted ? "DRM" : "clear") + "  ·  " + s.adBreaks.size() + " ad breaks");
        controls.setBreaks(breaks);
        controls.poke();

        kiss = new KissPlayer(this, MainActivity::log);
        kiss.setDeviceProfile(loadDeviceProfile());
        kiss.load(s.url, licence);
        view.setPlayer(kiss.player());
        startProgress();
        loadSidecars(s);
    }

    /**
     * WHAT THIS DEVICE HAS ALREADY TAUGHT THE PLAYER, loaded before the item
     * exists - the ceiling is applied to the track selector as the player is
     * built and cannot be applied retrospectively to one already playing.
     *
     * The host holds storage and the player does not, which is
     * contracts/player-api's hostHoldsStorage rule. Null is the supported
     * state: a set nobody has measured gets no ceiling, which is correct
     * rather than cautious.
     */
    private DeviceProfile loadDeviceProfile() {
        return DeviceProfileStore.load(this, DeviceProfileStore.platform());
    }

    /**
     * FOLD WHAT THIS SESSION OBSERVED AND KEEP IT.
     *
     * The spans come from the player, the fold is pure, and the storage is
     * this app's - three separations that exist so contracts/device-profile
     * can check the middle one. Called wherever the player is torn down,
     * because a span is only closed when something asks for it.
     */
    private void rememberWhatWeLearned() {
        if (kiss == null) return;
        DeviceProfile.Platform platform = DeviceProfileStore.platform();
        DeviceProfile before = DeviceProfileStore.load(this, platform);
        /* No session-level fallbacks: every span Media3 produces carries its
           own frame rate and height from the Format, so passing a session
           figure would only ever override nothing - or, worse, paper over a
           Format that declared no rate, which must produce no observation at
           all rather than a guessed one. */
        DeviceProfile after = DeviceProfileObserver.learn(
                before, kiss.playbackSpans(), 0, 0, platform);
        if (after == null || after == before) return;
        DeviceProfileStore.save(this, after, platform);

        DeviceProfile.Facts f = DeviceProfile.facts(after, platform, 0);
        StringBuilder line = new StringBuilder("device: learned from ")
                .append(kiss.playbackSpans().size()).append(" rendition span(s)");
        if (f.decodeDropBitrateBps > 0) {
            line.append("; drops at ")
                .append(Math.round(f.decodeDropBitrateBps / 1000.0)).append("kbps and above");
        }
        if (f.stalls > 0) line.append("; ").append(f.stalls).append(" stall(s) remembered");
        if (f.startupBps > 0) {
            line.append("; startup estimate ")
                .append(Math.round(f.startupBps / 1000.0)).append("kbps from ")
                .append(f.sessions).append(" session(s)");
        }
        log(line.toString());
    }

    @Override
    protected void onDestroy() {
        rememberWhatWeLearned();
        if (kiss != null) { kiss.stop(); kiss = null; }
        super.onDestroy();
    }
}
