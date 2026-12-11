package com.kissplayer.player;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
import android.text.TextUtils;
import android.view.View;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * The player's own controls, drawn rather than assembled from widgets.
 *
 * ExoPlayer's default controller gives play/pause, a plain bar and a speed
 * menu. contracts/demo-layout asks for something else: one block per period
 * so a server-stitched stream looks like the sequence of blocks it actually
 * is, a badge while inside a break, and a scrub frame. A plain bar with thin
 * markers hides the thing a viewer is being asked to judge.
 *
 * A Canvas rather than a view hierarchy because the bar is a dozen
 * rectangles whose geometry comes from the ad breaks, and laying that out
 * with nested views would be more code describing the same picture.
 */
public final class KissControlsView extends View {

    private static final int AD      = 0xFFF2B01E;   // amber, ads
    private static final int AD_PLAYED = 0xFF8A6210; // an ad already watched
    private static final int PLAYED  = 0xFFE8365D;   // the played portion
    private static final int TRACK   = 0x44FFFFFF;   // content, unplayed
    private static final int CHAPTER = 0xCCFFFFFF;

    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF r = new RectF();

    private String title = "";
    private String meta = "";
    private double position, duration;
    private boolean playing;
    private List<TimeBase.Break> breaks = new ArrayList<>();
    private List<Chapter> chapters = new ArrayList<>();
    private Bitmap scrubFrame;
    private int safeX, safeY;

    /**
     * What the controls ask the player to do.
     *
     * The controls do not touch the player: they are a surface, and the app
     * owns the wiring. Without this the view was a DIAGNOSTIC OVERLAY - it
     * drew a timeline, ad blocks, chapter marks and a clock, and responded to
     * nothing on a handset, because every control it had was a key event a
     * phone never sends. contracts/demo-layout.
     */
    public interface Actions {
        void onTogglePlay();
        /** Land here. A drag needs an absolute position, not a delta. */
        void onSeek(double seconds);
        /** While dragging: the frame to preview, or null inside a break. */
        Bitmap onScrubPreview(double seconds);
        void onSubtitles();
        void onAudio();
        void onChapters();
    }

    private Actions actions;
    public void setActions(Actions a) { actions = a; }

    /**
     * Whether the controls are up.
     *
     * A touch player shows its chrome on a tap and takes it away again, because
     * the picture is the thing and a bar permanently across the bottom of it is
     * a debug overlay. A television does not: there is no tap, the D-pad is the
     * only way in, and chrome that vanished would be unreachable. So this is
     * true for the life of the view on a TV and timed on a handset.
     * contracts/demo-layout.
     */
    private boolean chrome = true;
    private final Runnable fade = () -> { chrome = false; postInvalidateOnAnimation(); };

    /** Bring the chrome up and start the clock on it again. Called on any
     *  touch, and by the app whenever it changes what the controls say. */
    public void poke() {
        if (isTelevision) return;
        chrome = true;
        removeCallbacks(fade);
        postDelayed(fade, 4000);
        postInvalidateOnAnimation();
    }

    /** Where the buttons ended up, so a touch can be matched to one. Filled
     *  in by onDraw, because that is where the geometry is decided. */
    private final RectF hitPlay = new RectF();
    private final RectF hitBack = new RectF();
    private final RectF hitFwd = new RectF();
    private final RectF hitSubs = new RectF();
    private final RectF hitAudio = new RectF();
    private final RectF hitChapters = new RectF();
    private final RectF hitBar = new RectF();

    /** Non-null while a finger is on the bar: the position it is heading to,
     *  which is drawn instead of the playhead so the bar follows the finger. */
    private Double scrubbing;
    private boolean showAudio, showSubs;
    /** Whether the chrome was already up when the current touch started. */
    private boolean wasUp;

    public void setTrackButtons(boolean subtitles, boolean audio) {
        showSubs = subtitles; showAudio = audio; postInvalidateOnAnimation();
    }

    public static final class Chapter {
        public final String title;
        public final double start;
        public Chapter(String title, double start) { this.title = title; this.start = start; }
    }

    public KissControlsView(Context c) {
        super(c);
        setWillNotDraw(false);
        float d = getResources().getDisplayMetrics().density;
        text.setColor(Color.WHITE);
        text.setTextSize(16 * d);
        // A TELEVISION crops the edges of what it is sent, so nothing is
        // drawn in the outer 5%. A PHONE does not crop anything, and this
        // client runs on both - it was applying the television inset
        // unconditionally, which on a 1080x2340 handset is a 117px bottom
        // margin that put the bar under the navigation bar and pushed the
        // title off the right edge. The Apple client already distinguishes
        // the two (16pt on iOS, 96x54 on tvOS); this now does as well.
        // contracts/demo-layout.
        int uiMode = getResources().getConfiguration().uiMode
                & android.content.res.Configuration.UI_MODE_TYPE_MASK;
        isTelevision = uiMode == android.content.res.Configuration.UI_MODE_TYPE_TELEVISION;

        if (isTelevision) {
            safeX = Math.round(getResources().getDisplayMetrics().widthPixels * 0.05f);
            safeY = Math.round(getResources().getDisplayMetrics().heightPixels * 0.05f);
        } else {
            safeX = Math.round(16 * d);
            safeY = Math.round(16 * d);
        }
    }

    /** True on a leanback device. Decides the inset and the type scale: a
     *  10-foot layout on a handset is unreadable in the other direction. */
    private boolean isTelevision;

    /** The system bars a phone draws over the bottom of the picture. Read at
     *  draw time rather than construction because it is not known until the
     *  view is attached to a window. */
    private int bottomInset() { return inset(3); }
    private int leftInset() { return inset(0); }
    private int rightInset() { return inset(2); }
    private int topInset() { return inset(1); }

    /** 0 left, 1 top, 2 right, 3 bottom. In LANDSCAPE a handset puts its
     *  navigation bar down the SIDE, which is what clipped the title off the
     *  edge when only the bottom was accounted for. */
    private int inset(int which) {
        if (isTelevision) return 0;
        android.view.WindowInsets insets = getRootWindowInsets();
        if (insets == null) return 0;
        switch (which) {
            case 0: return insets.getSystemWindowInsetLeft();
            case 1: return insets.getSystemWindowInsetTop();
            case 2: return insets.getSystemWindowInsetRight();
            default: return insets.getSystemWindowInsetBottom();
        }
    }

    public void setTitle(String t, String m) { title = t == null ? "" : t; meta = m == null ? "" : m; }
    public void setBreaks(List<TimeBase.Break> b) { breaks = b == null ? new ArrayList<>() : b; }
    public void setChapters(List<Chapter> c) { chapters = c == null ? new ArrayList<>() : c; }
    public void setScrubFrame(Bitmap b) { scrubFrame = b; postInvalidateOnAnimation(); }

    public void setProgress(double pos, double dur, boolean isPlaying) {
        position = pos; duration = dur; playing = isPlaying;
        postInvalidateOnAnimation();
    }

    @Override
    protected void onDetachedFromWindow() {
        removeCallbacks(fade);
        super.onDetachedFromWindow();
    }

    @Override
    protected void onDraw(Canvas c) {
        int w = getWidth(), h = getHeight();
        if (w == 0 || duration <= 0) return;

        // EVERY OFFSET BELOW IS IN DENSITY UNITS. They were raw pixels, which
        // is a 10-foot layout on a television and a sixth of one in the hand:
        // on a 2.75-density handset a "110px" title gap is 40dp and a "260px"
        // scrub frame is 95dp wide - the tiny thumbnail reported on this
        // stack. A pixel constant is only ever right on one panel.
        float d = getResources().getDisplayMetrics().density;
        float left = safeX + leftInset(), right = w - safeX - rightInset();
        float span = (float) Math.max(duration, 0.001);

        // The badge is drawn whether or not the chrome is up: it says why an
        // advert is on screen, which is information rather than a control, and
        // a viewer who has let the bar fade still needs it.
        drawBadge(c, left, d, span);

        if (!chrome) { hitBar.setEmpty(); clearHits(); return; }

        // THE CONTROL BLOCK IS LAID OUT FROM THE BOTTOM UP: buttons first,
        // then the bar above them, then the clocks and title above that.
        // Deriving the bar from the bottom and then drawing the buttons below
        // it put every button off the screen, which is a layout that measures
        // fine and cannot be used.
        float btn = Math.max(48 * d, 48);
        float blockBottom = h - safeY - bottomInset();
        buttonsY = blockBottom - btn;
        float barH = Math.max(4 * d, 4);
        float barY = buttonsY - 16 * d - barH;

        // One block per period: ads amber, content grey, played on top.
        List<TimeBase.Break> sorted = new ArrayList<>(breaks);
        java.util.Collections.sort(sorted, (a, b) -> Double.compare(a.at, b.at));
        fill.setColor(TRACK);
        r.set(left, barY, right, barY + barH);
        c.drawRoundRect(r, barH / 2, barH / 2, fill);

        // While a finger is down the bar follows the FINGER, not the stream:
        // a scrub that only moves when the seek lands feels broken.
        double shown = scrubbing != null ? scrubbing : position;
        fill.setColor(PLAYED);
        float px = left + (right - left) * (float) (Math.min(shown, span) / span);
        r.set(left, barY, px, barY + barH);
        c.drawRoundRect(r, barH / 2, barH / 2, fill);

        // THE AD BLOCKS GO ON TOP OF THE PLAYED PORTION, not under it. Drawn
        // first they were painted over as the playhead passed, so a bar an
        // hour into a stitched stream showed no ads at all - and which parts
        // of this timeline are adverts is the one thing it exists to show. A
        // break already watched is drawn in a darker amber, so progress
        // through it is still legible.
        for (TimeBase.Break b : sorted) {
            float x0 = left + (right - left) * (float) (b.at / span);
            float x1 = left + (right - left) * (float) (Math.min(b.at + b.dur, span) / span);
            x1 = Math.max(x0 + 3 * d, x1);
            fill.setColor(AD);
            r.set(x0, barY, x1, barY + barH);
            c.drawRoundRect(r, barH / 2, barH / 2, fill);
            if (px > x0) {
                fill.setColor(AD_PLAYED);
                r.set(x0, barY, Math.min(px, x1), barY + barH);
                c.drawRoundRect(r, barH / 2, barH / 2, fill);
            }
        }

        fill.setColor(CHAPTER);
        for (Chapter ch : chapters) {
            float x = left + (right - left) * (float) (Math.min(ch.start, span) / span);
            c.drawRect(x - 1 * d, barY - 4 * d, x + 1 * d, barY + barH + 4 * d, fill);
        }

        fill.setColor(Color.WHITE);
        c.drawCircle(px, barY + barH / 2, scrubbing != null ? 10 * d : 7 * d, fill);

        // Stacked upward from the bar: clocks, then what the title is, then the
        // title. Each gap is a line of type rather than a number picked to look
        // right on one screenshot.
        float clockY = barY - 12 * d;
        c.drawText(clock(shown), left, clockY, text);
        String remain = "-" + clock(Math.max(0, duration - shown));
        c.drawText(remain, right - text.measureText(remain), clockY, text);

        // A 48dp-tall strip around the bar, because a 4dp bar is not a touch
        // target. The drawn bar stays thin; the thing you can hit is not.
        float grab = 24 * d;
        hitBar.set(left, barY - grab, right, barY + barH + grab);

        if (!title.isEmpty()) {
            Paint big = new Paint(text);
            // 1.9x is a 10-foot type scale and is far too large in the hand,
            // where it ran the title off the right edge of a handset.
            big.setTextSize(text.getTextSize() * (isTelevision ? 1.9f : 1.25f));
            float metaY = clockY - 22 * d;
            // Truncated to the width that is actually available, so a long
            // title ends in an ellipsis rather than off the screen.
            String titleShown = TextUtils.ellipsize(title, new android.text.TextPaint(big),
                    right - left, TextUtils.TruncateAt.END).toString();
            if (meta.isEmpty()) {
                c.drawText(titleShown, left, metaY, big);
            } else {
                c.drawText(titleShown, left, metaY - 24 * d, big);
                c.drawText(meta, left, metaY, text);
            }
        }

        drawButtons(c, left, right, btn, d);

        // LAST, so it sits over the title and the clocks rather than under
        // them: while a finger is down the preview is the only thing being
        // looked at.
        if (scrubFrame != null) {
            float fw = 160 * d, fh = 90 * d;
            float fx = left + (right - left)
                    * (float) ((scrubbing != null ? scrubbing : position) / span) - fw / 2f;
            fx = Math.max(left, Math.min(fx, right - fw));
            float fy = barY - grab - fh;
            Paint plate = new Paint(Paint.ANTI_ALIAS_FLAG);
            plate.setColor(0xFF000000);
            r.set(fx - 2 * d, fy - 2 * d, fx + fw + 2 * d, fy + fh + 2 * d);
            c.drawRoundRect(r, 4 * d, 4 * d, plate);
            c.drawBitmap(scrubFrame, null,
                    new Rect((int) fx, (int) fy, (int) (fx + fw), (int) (fy + fh)), null);
        }
    }

    /**
     * What the AD SDK says is on screen, for a client-side title.
     *
     * THERE ARE TWO SOURCES AND THEY MUST NOT SHADOW EACH OTHER. A
     * server-stitched title derives the badge from the break list on the
     * content timeline, below; a client-side one has NO breaks there - the
     * mint returns the asset clear - so only the SDK knows. While this is
     * set it wins. contracts/demo-layout.
     */
    private AdBadge.State sdkAd;

    public void setSdkAd(AdBadge.State s) { sdkAd = s; postInvalidateOnAnimation(); }

    /** The ad badge, only while an advert is on screen, and drawn even when
     *  the chrome is down. */
    private void drawBadge(Canvas c, float left, float d, float span) {
        String label;
        if (sdkAd != null) {
            label = AdBadge.label(sdkAd);
        } else {
            int ad = TimeBase.adAt(position, breaks);
            if (ad < 0) return;
            List<TimeBase.Break> sorted = new ArrayList<>(breaks);
            java.util.Collections.sort(sorted, (a, b) -> Double.compare(a.at, b.at));
            TimeBase.Break b = sorted.get(ad);
            label = AdBadge.label(new AdBadge.State(
                    b.kind, b.at + b.dur - position,
                    // A stitched break is one ad as far as this client can
                    // tell, so there is no pod counter to show.
                    1, 1, ad + 1, sorted.size(), b.skippable));
        }
        Paint badge = new Paint(Paint.ANTI_ALIAS_FLAG);
        badge.setColor(0xCC000000);
        float tw = text.measureText(label);
        float top = safeY + topInset();
        r.set(left, top, left + tw + 24 * d, top + 32 * d);
        c.drawRoundRect(r, 6 * d, 6 * d, badge);
        Paint amber = new Paint(text);
        amber.setColor(AD);
        c.drawText(label, left + 12 * d, top + 21 * d, amber);
    }

    private void clearHits() {
        hitPlay.setEmpty(); hitBack.setEmpty(); hitFwd.setEmpty();
        hitSubs.setEmpty(); hitAudio.setEmpty(); hitChapters.setEmpty();
    }

    /** Where the button row sits, decided with the rest of the geometry. */
    private float buttonsY;

    /**
     * The transport, as things you can press.
     *
     * Drawn rather than assembled from widgets for the same reason the bar is
     * - the geometry is the point - but each one records where it landed so a
     * touch can be matched to it, and each target is at least 48dp.
     */
    private void drawButtons(Canvas c, float left, float right, float size, float d) {
        float gap = 10 * d;
        float y = buttonsY;

        float x = left;
        layout(hitBack, x, y, size);           x += size + gap;
        layout(hitPlay, x, y, size);           x += size + gap;
        layout(hitFwd, x, y, size);

        // Track controls to the right, where they are out of the way of the
        // transport but still on the same row.
        float rx = right - size;
        if (!chapters.isEmpty()) { layout(hitChapters, rx, y, size); rx -= size + gap; }
        else hitChapters.setEmpty();
        if (showAudio) { layout(hitAudio, rx, y, size); rx -= size + gap; }
        else hitAudio.setEmpty();
        if (showSubs) { layout(hitSubs, rx, y, size); }
        else hitSubs.setEmpty();

        glyph(c, hitBack, "-10", d);
        glyph(c, hitPlay, playing ? "II" : "\u25B6", d);
        glyph(c, hitFwd, "+10", d);
        glyph(c, hitSubs, "CC", d);
        glyph(c, hitAudio, "AUD", d);
        glyph(c, hitChapters, "CH", d);
    }

    private void layout(RectF rect, float x, float y, float size) {
        rect.set(x, y, x + size, y + size);
    }

    /** A round-rect plate and a label. Nothing clever: it has to read at
     *  arm's length on a phone and across a room on a television. */
    private void glyph(Canvas c, RectF rect, String label, float d) {
        if (rect.isEmpty()) return;
        Paint plate = new Paint(Paint.ANTI_ALIAS_FLAG);
        plate.setColor(0x99000000);
        c.drawRoundRect(rect, 8 * d, 8 * d, plate);
        Paint t = new Paint(text);
        t.setTextSize(text.getTextSize() * 0.95f);
        t.setColor(Color.WHITE);
        float tw = t.measureText(label);
        c.drawText(label, rect.centerX() - tw / 2f,
                rect.centerY() + t.getTextSize() * 0.36f, t);
    }

    @Override
    public boolean onTouchEvent(android.view.MotionEvent e) {
        if (actions == null || duration <= 0) return false;
        float x = e.getX(), y = e.getY();

        switch (e.getActionMasked()) {
            case android.view.MotionEvent.ACTION_DOWN:
                // With the chrome down there is nothing to hit, and the tap
                // means "show me the controls" rather than "press whatever
                // used to be under my finger". Whether it was up is also what
                // decides the gesture on the way back up: a tap that BROUGHT
                // the chrome up must not take it away again on release, which
                // made the picture untappable.
                wasUp = chrome;
                poke();
                if (!wasUp) return true;
                if (hitBar.contains(x, y)) {
                    scrubbing = timeAt(x);
                    scrubFrame = actions.onScrubPreview(scrubbing);
                    postInvalidateOnAnimation();
                    // The parent must not steal the gesture once a scrub has
                    // started, or a drag turns into a page swipe.
                    getParent().requestDisallowInterceptTouchEvent(true);
                    return true;
                }
                // Always consumed: the gesture is ours whether or not it
                // landed on a control, because a tap on the picture is itself
                // a control. Returning false here meant ACTION_UP never
                // arrived and the chrome could be shown but never dismissed.
                return true;

            case android.view.MotionEvent.ACTION_MOVE:
                if (scrubbing != null) {
                    scrubbing = timeAt(x);
                    scrubFrame = actions.onScrubPreview(scrubbing);
                    postInvalidateOnAnimation();
                    return true;
                }
                return false;

            case android.view.MotionEvent.ACTION_UP:
                if (scrubbing != null) {
                    double target = scrubbing;
                    scrubbing = null;
                    scrubFrame = null;
                    actions.onSeek(target);
                    postInvalidateOnAnimation();
                    return true;
                }
                if (fire(x, y)) return true;
                // A tap on the picture takes the chrome away again, the same
                // gesture that brought it up.
                if (!isTelevision && wasUp) {
                    removeCallbacks(fade);
                    fade.run();
                }
                return true;

            case android.view.MotionEvent.ACTION_CANCEL:
                // A cancelled drag abandons the scrub rather than seeking
                // somewhere the viewer did not lift their finger on.
                scrubbing = null;
                scrubFrame = null;
                postInvalidateOnAnimation();
                return true;

            default:
                return false;
        }
    }

    private boolean fire(float x, float y) {
        if (hitPlay.contains(x, y)) { actions.onTogglePlay(); return true; }
        if (hitBack.contains(x, y)) { actions.onSeek(Math.max(0, position - 10)); return true; }
        if (hitFwd.contains(x, y)) { actions.onSeek(position + 10); return true; }
        if (hitSubs.contains(x, y)) { actions.onSubtitles(); return true; }
        if (hitAudio.contains(x, y)) { actions.onAudio(); return true; }
        if (hitChapters.contains(x, y)) { actions.onChapters(); return true; }
        return false;
    }

    /** Where on the timeline an x coordinate points. */
    private double timeAt(float x) {
        float left = hitBar.left, right = hitBar.right;
        if (right <= left) return 0;
        double f = Math.max(0, Math.min(1, (x - left) / (right - left)));
        return f * duration;
    }

    private static String clock(double s) {
        if (!(s >= 0) || Double.isNaN(s)) return "0:00";
        int t = (int) s;
        return t >= 3600
                ? String.format(Locale.UK, "%d:%02d:%02d", t / 3600, (t % 3600) / 60, t % 60)
                : String.format(Locale.UK, "%d:%02d", t / 60, t % 60);
    }
}
