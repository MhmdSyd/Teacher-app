package com.teacherapp.muallimi;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.core.app.NotificationCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Meeting reminders that work with the app closed.
 *
 * For every meeting ONE alarm is pending at a time. When it fires, the notification (same id, so it replaces the previous one)
 * shows the real remaining time - "الاجتماع بعد 30 دقيقة", "الاجتماع بعد ساعتين" - with a live countdown clock that Android
 * keeps ticking by itself, and the next step is armed. At the start time it becomes "Now – الآن".
 * Steps: the lead time chosen by the teacher, then 180/120/60/30/15/10/5/1 minutes before when they are smaller, then the start.
 */
public final class MeetingReminders {
    static final String PREFS = "muallimi_reminders";
    static final String KEY_ITEMS = "items";
    static final String CHANNEL = "muallimi_meetings";
    private static final int[] STEPS = {180, 120, 60, 30, 15, 10, 5, 1};
    private static final long NOW_WINDOW_MS = 20000L;      // within 20 s of the start -> "Now"
    private static final long STALE_MS = 30 * 60000L;      // a start alarm that arrives 30+ minutes late is dropped

    private MeetingReminders() {}

    static int idOf(String key) { return key.hashCode(); }

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    static boolean canExact(Context c) {
        if (Build.VERSION.SDK_INT < 31) return true;
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        return am != null && am.canScheduleExactAlarms();
    }

    /** "الاجتماع بعد ..." for the remaining minutes (same wording as meetingIn() in app.js). */
    static String phrase(long mins) {
        if (mins >= 60) mins = Math.round(mins / 5.0) * 5;
        long h = mins / 60, m = mins % 60;
        String hp = h == 1 ? "ساعة" : h == 2 ? "ساعتين" : h <= 10 ? h + " ساعات" : h + " ساعة";
        String mp = m == 1 ? "دقيقة" : m == 2 ? "دقيقتين" : m <= 10 ? m + " دقائق" : m + " دقيقة";
        return "الاجتماع بعد " + (h > 0 ? hp + (m > 0 ? " و" + mp : "") : mp);
    }

    /** The earliest step of this meeting that is still in the future (-1 when none is left). */
    static long nextFire(long start, int lead, long now) {
        List<Integer> offsets = new ArrayList<>();
        offsets.add(lead);
        for (int s : STEPS) if (s < lead) offsets.add(s);
        offsets.add(0);
        long best = -1;
        for (int off : offsets) {
            long t = start - off * 60000L;
            if (t > now + 1500 && (best < 0 || t < best)) best = t;
        }
        return best;
    }

    private static Intent intentFor(Context c, JSONObject o) {
        Intent i = new Intent(c, MeetingReminderReceiver.class);
        i.putExtra("key", o.optString("key"));
        i.putExtra("start", o.optLong("start"));
        i.putExtra("lead", o.optInt("lead"));
        i.putExtra("who", o.optString("who"));
        return i;
    }

    private static void cancelAlarm(Context c, JSONObject o) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        PendingIntent pi = PendingIntent.getBroadcast(c, idOf(o.optString("key")), intentFor(c, o), PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
        if (pi != null) {
            if (am != null) am.cancel(pi);
            pi.cancel();
        }
    }

    static void armNext(Context c, JSONObject o) {
        long next = nextFire(o.optLong("start"), o.optInt("lead"), System.currentTimeMillis());
        if (next < 0) return;
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = PendingIntent.getBroadcast(c, idOf(o.optString("key")), intentFor(c, o), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        try {
            if (canExact(c)) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, pi);
            else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, pi);
        } catch (SecurityException e) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, pi);
        }
    }

    private static JSONArray load(Context c) {
        try { return new JSONArray(prefs(c).getString(KEY_ITEMS, "[]")); } catch (Exception e) { return new JSONArray(); }
    }

    /** Replaces the whole schedule with [items] ({key, start (ms), lead (min), who}); meetings that were removed are cancelled. */
    static synchronized void schedule(Context c, JSONArray items) {
        long now = System.currentTimeMillis();
        JSONArray fresh = new JSONArray();
        Set<String> keys = new HashSet<>();
        for (int i = 0; i < items.length(); i++) {
            JSONObject o = items.optJSONObject(i);
            if (o == null || o.optString("key").isEmpty() || o.optLong("start") <= now || o.optInt("lead") <= 0) continue;
            fresh.put(o);
            keys.add(o.optString("key"));
        }
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        JSONArray old = load(c);
        for (int i = 0; i < old.length(); i++) {
            JSONObject o = old.optJSONObject(i);
            if (o == null) continue;
            cancelAlarm(c, o);
            if (!keys.contains(o.optString("key")) && nm != null) nm.cancel(idOf(o.optString("key"))); // meeting deleted / cancelled / moved
        }
        for (int i = 0; i < fresh.length(); i++) armNext(c, fresh.optJSONObject(i));
        prefs(c).edit().putString(KEY_ITEMS, fresh.toString()).apply();
    }

    /** After a reboot / app update: arm the next step of every stored meeting again. */
    static synchronized void rearm(Context c) {
        JSONArray all = load(c);
        for (int i = 0; i < all.length(); i++) {
            JSONObject o = all.optJSONObject(i);
            if (o != null) armNext(c, o);
        }
    }

    /** An alarm fired: show the current state of the meeting and arm the next step. */
    static void fire(Context c, JSONObject o) {
        long start = o.optLong("start"), left = start - System.currentTimeMillis();
        if (left < -STALE_MS) return;
        boolean isNow = left <= NOW_WINDOW_MS;
        post(c, o, isNow, left);
        if (!isNow) armNext(c, o);
    }

    private static void post(Context c, JSONObject o, boolean isNow, long left) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "تنبيهات المواعيد", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("تذكير بالمواعيد القادمة مع الوقت المتبقي");
            nm.createNotificationChannel(ch);
        }
        String key = o.optString("key"), who = o.optString("who");
        String title = isNow ? "Now – الآن" : phrase(Math.max(1L, (long) Math.ceil(left / 60000.0)));
        int icon = c.getResources().getIdentifier("ic_stat_muallimi", "drawable", c.getPackageName());
        if (icon == 0) icon = android.R.drawable.ic_popup_reminder;
        Intent launch = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
                .setSmallIcon(icon)
                .setColor(0xFF0F766E)
                .setContentTitle(title)
                .setContentText(who)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(who))
                .setCategory(NotificationCompat.CATEGORY_EVENT)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setOnlyAlertOnce(!isNow) // the countdown updates silently; "Now" alerts again
                .setWhen(Long.valueOf(o.optLong("start")))
                .setShowWhen(true);
        if (!isNow) {
            // the clock in the notification counts down to the start by itself, between the text updates
            b.setUsesChronometer(true).setChronometerCountDown(true).setTimeoutAfter(Math.max(60000L, left + 5 * 60000L));
        }
        if (launch != null) b.setContentIntent(PendingIntent.getActivity(c, 0, launch, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        try { nm.notify(idOf(key), b.build()); } catch (Exception ignored) { /* notifications not allowed */ }
    }
}
