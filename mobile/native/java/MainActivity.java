package com.teacherapp.muallimi;

import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.LayerDrawable;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.Window;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final int TEAL = 0xFF0F766E;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MuallimiNativePlugin.class);
        super.onCreate(savedInstanceState);
        setupInsets();
    }

    @Override
    public void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == MuallimiNativePlugin.REQ_AUTH) MuallimiNativePlugin.handleResult(resultCode, data);
    }

    /** Draws the app under the system bars (same on every Android version) and keeps the content clear of them / the keyboard. */
    private void setupInsets() {
        Window w = getWindow();
        WindowCompat.setDecorFitsSystemWindows(w, false);
        w.setStatusBarColor(Color.TRANSPARENT);
        w.setNavigationBarColor(Color.TRANSPARENT);
        WindowInsetsControllerCompat ctl = WindowCompat.getInsetsController(w, w.getDecorView());
        ctl.setAppearanceLightStatusBars(false);     // white status icons on the teal header colour
        ctl.setAppearanceLightNavigationBars(true);  // dark nav icons on the white bottom bar
        View content = findViewById(android.R.id.content);
        ViewCompat.setOnApplyWindowInsetsListener(content, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            LayerDrawable bg = new LayerDrawable(new Drawable[]{new ColorDrawable(Color.WHITE), new ColorDrawable(TEAL)});
            bg.setLayerGravity(1, Gravity.TOP);
            bg.setLayerHeight(1, bars.top);
            w.getDecorView().setBackground(bg);
            return WindowInsetsCompat.CONSUMED;
        });
    }
}
