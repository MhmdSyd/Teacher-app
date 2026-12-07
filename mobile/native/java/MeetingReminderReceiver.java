package com.teacherapp.muallimi;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import org.json.JSONObject;

/** Fired by AlarmManager at every reminder step of a meeting (see MeetingReminders). */
public class MeetingReminderReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        try {
            String key = intent.getStringExtra("key");
            if (key == null || key.isEmpty()) return;
            JSONObject o = new JSONObject();
            o.put("key", key);
            o.put("start", intent.getLongExtra("start", 0L));
            o.put("lead", intent.getIntExtra("lead", 0));
            o.put("who", intent.getStringExtra("who") == null ? "" : intent.getStringExtra("who"));
            MeetingReminders.fire(context, o);
        } catch (Exception ignored) { /* never crash from a receiver */ }
    }
}
