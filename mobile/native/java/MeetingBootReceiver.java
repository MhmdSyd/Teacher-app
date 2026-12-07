package com.teacherapp.muallimi;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Alarms are lost on reboot / app update: re-arm the reminders that were scheduled before. */
public class MeetingBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        try { MeetingReminders.rearm(context); } catch (Exception ignored) { /* never crash from a receiver */ }
    }
}
