package com.kissplayer.player;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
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
    private static final int PLAYED  = 0xFFE8365D;   // the played portion
    private static final int TRACK   = 0x44FFFFFF;   // content, unplayed
    private static final int CHAPTER = 0xCCFFFFFF;

    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint sub  = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF r = new RectF();

    private String title = "";
    private String meta = "";
    private double position, duration;
    private boolean playing;
    private List<TimeBase.Break> breaks = new ArrayList<>();
    private List<Chapter> chapters = new ArrayList<>();
    private Bitmap scrubFrame;
    private String cue = "";
    private int safeX, safeY;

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
        sub.setColor(Color.WHITE);
        sub.setTextSize(20 * d);
        sub.setShadowLayer(4 * d, 0, 0, Color.BLACK);
        // A television crops the edges of what it is sent, so nothing is
        // drawn in the outer 5%. The video underneath is full bleed.
        safeX = Math.round(getResources().getDisplayMetrics().widthPixels * 0.05f);
        safeY = Math.round(getResources().getDisplayMetrics().heightPixels * 0.05f);
    }

    public void setTitle(String t, String m) { title = t == null ? "" : t; meta = m == null ? "" : m; }
    public void setBreaks(List<TimeBase.Break> b) { breaks = b == null ? new ArrayList<>() : b; }
    public void setChapters(List<Chapter> c) { chapters = c == null ? new ArrayList<>() : c; }
    public void setCue(String c) { cue = c == null ? "" : c; postInvalidateOnAnimation(); }
    public void setScrubFrame(Bitmap b) { scrubFrame = b; postInvalidateOnAnimation(); }

    public void setProgress(double pos, double dur, boolean isPlaying) {
        position = pos; duration = dur; playing = isPlaying;
        postInvalidateOnAnimation();
    }

    @Override
    protected void onDraw(Canvas c) {
        int w = getWidth(), h = getHeight();
        if (w == 0 || duration <= 0) return;

        float left = safeX, right = w - safeX;
        float barY = h - safeY - 40;
        float barH = 10;
        float span = (float) Math.max(duration, 0.001);

        // The cue sits above the controls, not behind them.
        if (!cue.isEmpty()) {
            float cw = sub.measureText(cue);
            c.drawText(cue, (w - cw) / 2f, barY - 150, sub);
        }

        if (scrubFrame != null) {
            float fw = 260, fh = 146;
            float fx = left + (right - left) * (float) (position / span) - fw / 2f;
            fx = Math.max(left, Math.min(fx, right - fw));
            c.drawBitmap(scrubFrame, null, new Rect((int) fx, (int) (barY - fh - 28),
                    (int) (fx + fw), (int) (barY - 28)), null);
        }

        // One block per period: ads amber, content grey, played on top.
        List<TimeBase.Break> sorted = new ArrayList<>(breaks);
        java.util.Collections.sort(sorted, (a, b) -> Double.compare(a.at, b.at));
        fill.setColor(TRACK);
        r.set(left, barY, right, barY + barH);
        c.drawRoundRect(r, barH / 2, barH / 2, fill);

        fill.setColor(AD);
        for (TimeBase.Break b : sorted) {
            float x0 = left + (right - left) * (float) (b.at / span);
            float x1 = left + (right - left) * (float) (Math.min(b.at + b.dur, span) / span);
            r.set(x0, barY, Math.max(x0 + 3, x1), barY + barH);
            c.drawRoundRect(r, barH / 2, barH / 2, fill);
        }

        fill.setColor(PLAYED);
        float px = left + (right - left) * (float) (Math.min(position, span) / span);
        r.set(left, barY, px, barY + barH);
        c.drawRoundRect(r, barH / 2, barH / 2, fill);

        fill.setColor(CHAPTER);
        for (Chapter ch : chapters) {
            float x = left + (right - left) * (float) (Math.min(ch.start, span) / span);
            c.drawRect(x - 1, barY - 6, x + 1, barY + barH + 6, fill);
        }

        fill.setColor(Color.WHITE);
        c.drawCircle(px, barY + barH / 2, 14, fill);

        c.drawText(clock(position), left, barY - 18, text);
        String remain = "-" + clock(Math.max(0, duration - position));
        c.drawText(remain, right - text.measureText(remain), barY - 18, text);

        if (!title.isEmpty()) {
            Paint big = new Paint(text);
            big.setTextSize(text.getTextSize() * 1.9f);
            c.drawText(title, left, barY - 110, big);
            if (!meta.isEmpty()) c.drawText(meta, left, barY - 74, text);
        }

        // The ad badge, only while inside a break.
        int ad = TimeBase.adAt(position, breaks);
        if (ad >= 0) {
            TimeBase.Break b = sorted.get(ad);
            int leftS = (int) Math.ceil(b.at + b.dur - position);
            String label = "Ad  " + (ad + 1) + " of " + sorted.size() + "  " + leftS + "s left";
            Paint badge = new Paint(Paint.ANTI_ALIAS_FLAG);
            badge.setColor(0xCC000000);
            float tw = text.measureText(label);
            r.set(left, safeY, left + tw + 48, safeY + 64);
            c.drawRoundRect(r, 8, 8, badge);
            Paint amber = new Paint(text);
            amber.setColor(AD);
            c.drawText(label, left + 24, safeY + 41, amber);
        }

        String state = playing ? "Playing" : "Paused";
        c.drawText(state, left, barY + 46, text);
    }

    private static String clock(double s) {
        if (!(s >= 0) || Double.isNaN(s)) return "0:00";
        int t = (int) s;
        return t >= 3600
                ? String.format(Locale.UK, "%d:%02d:%02d", t / 3600, (t % 3600) / 60, t % 60)
                : String.format(Locale.UK, "%d:%02d", t / 60, t % 60);
    }
}
