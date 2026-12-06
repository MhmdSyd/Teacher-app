# مُعلّمي — Android app

The same app as the web version (same screens, Arabic/RTL, colors, Cairo font), packaged with **Capacitor**.
It runs **100% on the phone** — there is no server and no public URL:

| Web version | Android version |
|---|---|
| FastAPI + SQLite (`backend/`) | the same logic ported to JavaScript, stored on the device (`www/local-api.js`) |
| Google sign-in popup + client secret | native Google sign-in (Android Authorization API) — no secret, no redirect URL |
| Nightly backup thread in the server | Android WorkManager job + catch-up when the app opens |
| Browser notifications | real device notifications that fire even when the app is closed |

`www/` = the original `frontend/` files with only the data layer swapped (`fetch('/api')` → `LocalAPI.call`). Markup, CSS and screens are unchanged.

## 1) Build the APK (GitHub Actions)
Push the repo to GitHub → **Actions → "Build Android app" → Run workflow** (it also runs on every push that touches `mobile/`).
When it finishes, download the artifact **muallimi-android** → `muallimi.apk` (install on the phone) and `muallimi.aab` (for Play Store).
The run summary prints the **SHA-1** you need in step 2. Pushing a tag such as `v1.0.0` also attaches the APK to a GitHub Release.

## 2) One-time Google setup (login + Drive backup)
Google needs to know your app's package name and signing certificate. No client ID/secret is put in the code.

1. <https://console.cloud.google.com> → create a project.
2. **APIs & Services → Library** → enable **Google Drive API**.
3. **OAuth consent screen / Google Auth Platform** → *External*, app name + your email. Under *Data access / Scopes* add
   `openid`, `email`, `profile`, `https://www.googleapis.com/auth/drive.file`.
   Then **Publish app (In production)** — in *Testing* mode Google expires the permission after 7 days and automatic backup would stop. These scopes are non-sensitive; no Google review is needed.
4. **Credentials → Create credentials → OAuth client ID → Android**
   - Package name: `com.teacherapp.muallimi`
   - SHA-1: `FC:AF:E2:92:70:1B:0A:55:BE:15:E0:E8:AB:83:72:F1:47:55:5D:8F` (the key committed in `mobile/keystore/`; the workflow prints it too)

That's all. Open the app → **المتابعة بحساب Google**.

## How backup works
* File: `muallimi-backup.json` in the teacher's **own Google Drive** (visible in My Drive; the app only sees files it created — `drive.file` scope).
* **Manual**: Settings → النسخ الاحتياطي → *نسخ احتياطي الآن* / *استعادة من Google Drive*.
* **Automatic**: switch on *نسخ احتياطي تلقائي يومياً*. A background job uploads once a night (after 02:10, when the phone has internet), and the app also catches up the first time it is opened after 02:00 if the night job did not run.
* **New phone / reinstall**: sign in with the same Google account → the app offers to restore the Drive backup automatically.
* The backup format is the same JSON as the web app (`version: 1`).

## Local development
```bash
cd mobile
npm install
npm run android:init      # fonts + android project + native code + icons + sync
npm run android:open      # Android Studio
```
Requires Node 20+, JDK 21, Android SDK. `android/` is generated and git-ignored; native sources live in `native/`.
Quick UI check without a phone: serve `www/` (e.g. `npx serve www`) — local accounts work; Google/Drive/notifications need the Android app.

## Notes
* **Keystore**: `keystore/muallimi.keystore` (password `muallimi-teacher`) is committed so every build has the same SHA-1. That is fine for a private/sideloaded app. For Play Store, create your own key, add repo secrets `MU_KEYSTORE_B64` (base64 of the file), `MU_STORE_PASS`, `MU_KEY_ALIAS`, `MU_KEY_PASS`, and add a second Android OAuth client with that key's SHA-1.
* **Existing data**: the web app's SQLite data is not moved automatically. Export from the web app with its backup, or re-enter data; the web backup JSON format is accepted by *Restore*.
* The built-in test account `teacher` / `1234` still exists (as in the web app) — local to the phone.
* Reminders are scheduled for the next 14 days each time the app opens or data changes.
