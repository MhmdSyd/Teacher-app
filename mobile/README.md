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
2. **APIs & Services → Library** → enable **Google Drive API** and **Google Meet REST API** (the second one creates the Meet links).
3. **OAuth consent screen / Google Auth Platform** → *External*, app name + your email. Under *Data access / Scopes* add
   `openid`, `email`, `profile`, `https://www.googleapis.com/auth/drive.file` and `https://www.googleapis.com/auth/meetings.space.created`.
   Then **Publish app (In production)** — in *Testing* mode Google expires the permission after 7 days and automatic backup would stop. These scopes are non-sensitive; no Google review is needed.
4. **Credentials → Create credentials → OAuth client ID → Android**
   - Package name: `com.teacherapp.muallimi`
   - SHA-1: `FC:AF:E2:92:70:1B:0A:55:BE:15:E0:E8:AB:83:72:F1:47:55:5D:8F` (the key committed in `mobile/keystore/`; the workflow prints it too)

That's all. Open the app → **المتابعة بحساب Google**.

## Google Meet links
In the حصة form, **إنشاء رابط Google Meet** creates a new, unique Meet meeting (Meet REST API, anyone with the link can join) and saves the link with the حصة. The first time, Google asks the teacher to allow Meet access; **رابط محفوظ** or pasting a link still works for existing links. Works for accounts signed in with Google.
If Google marks the Meet scope as sensitive for your project, the consent screen shows an "unverified app" warning; add the teacher's Google account under *Test users* (or submit for verification).

## How backup works
* **Encrypted**: before upload the data is encrypted with AES-256-GCM using a key derived (PBKDF2-SHA256, 310,000 rounds) from a **backup password** the teacher sets in Settings → النسخ الاحتياطي. Anyone who downloads the file from Drive sees only ciphertext. The password is asked for on every restore (and is **not recoverable** — if it is lost the backup cannot be opened). Backups made by older versions (plain JSON) can still be restored once, and are replaced by an encrypted one at the next backup.
* File: `muallimi-backup.json` in the teacher's **own Google Drive** (visible in My Drive; the app only sees files it created — `drive.file` scope).
* **Manual**: Settings → النسخ الاحتياطي → *نسخ احتياطي الآن* / *استعادة من Google Drive*.
* **Automatic**: switch on *نسخ احتياطي تلقائي يومياً*. A background job uploads once a night (after 02:10, when the phone has internet), and the app also catches up the first time it is opened after 02:00 if the night job did not run.
* **New phone / reinstall**: sign in with the same Google account → the app offers to restore the Drive backup automatically.
* Inside the encryption the data is the same JSON as the web app, plus the new fields (`version: 2`; `version: 1` files are accepted).

## Payments (how statuses are calculated)
* **شهري** — the teacher enters the *last payment date* or the *first lesson date*; cycles repeat monthly from that date.
  **مقدم**: مستحق الدفع during the first 5 days of each cycle, متأخر after that. **مؤخر**: مستحق الدفع from day 25 of the cycle until it ends, متأخر once the next cycle starts unpaid. Otherwise غير مستحق الدفع / تم الدفع.
* **عدد حصص** — the counter goes +1 for every حصة (with the student) that has finished in the calendar. The status rules for مقدم / مؤخر are described under *What's new in v0.07*.
* Students saved by the previous version keep the old calendar-month rules until their form is opened and saved once (the form pre-fills the date).

## Cancelling lectures (v0.06)
* **From the main tab (الرئيسية)**: "جدول اليوم" lists today's lectures, each with **إلغاء الحصة**. **إلغاء كل حصص اليوم** cancels every lecture of the day that has not finished yet, in one tap (the same button is on the الجدول day view). After that the button becomes **إعادة تفعيل حصص اليوم**.
* A cancelled lecture is **not deleted**: it stays in the calendar shown disabled (gray, struck through, "ملغاة") and can be restored with **إعادة تفعيل**. A weekly lecture is cancelled for that day only, never the whole series. The lecture form also has إلغاء / إعادة تفعيل.
* Cancelled lectures send no reminder notification and are kept inside the encrypted backup (`cancelled_days` per event; older backups still restore).
* **Lesson counter ("عدد حصص")**: a lecture adds +1 after its end time **unless it is cancelled**. If it was already counted and is then cancelled, the +1 is taken back; restoring it gives the +1 back. Lectures added after the fact (their time had already passed when they were created) are never counted, as before.
* **Schedule colors** (like Google Calendar / Teams): in the weekly view today is light green and earlier days are gray; lectures that already ended are light gray (also in the daily view); cancelled ones are lighter and struck through.

## What's new in v0.07
* **Dynamic reminders**: the device notification says exactly how long is left when it fires ("موعدك القادم بعد 30 دقيقة" / "بعد ساعتين"), and a second one fires at the start: **Now – الآن**. While the app is open, a live banner counts down ("بعد 29 دقيقة" … "Now – الآن") and updates by itself. Reminder choices now include ساعة and ساعتان.
* **In-app notifications** are small, floating, centered pills at the bottom just above the navigation bar, with a ~50 % transparent background.
* **New logo** (graduation cap + open book + gold coin tassel): app icon, splash, status-bar icon and an animated login logo (tap it). Source: `scripts/build-logo.py`.
* **Several fixed meeting links** (الإعدادات → روابط الاجتماعات المحفوظة): each has a name and a URL, with add / edit / delete. In the حصة form, **رابط محفوظ** lets you pick one. They are included in the encrypted backup; the old single link is migrated automatically.
* **Payment status by lecture count** (students counted by **عدد حصص**; monthly students are unchanged):
  * **مقدم**: count 0-2 → مستحق الدفع, more than 2 → متأخر. When the count reaches the lessons of the period it resets to 0 and a new unpaid cycle starts.
  * **مؤخر**: 0…N-1 → غير مستحق الدفع, N → مستحق الدفع, more than N → متأخر.
  * A payment at any time makes the student **تم الدفع** immediately. Payment history is only ever added to. A postpaid payment made while a cycle is complete carries the extra lectures over; a postpaid payment made early covers the running cycle.
  * Statuses only change for students who have not paid; they are re-evaluated whenever the counter or a payment changes (finished lectures, cancel/restore, editing the student).

## Tests
`npm test` runs the unit tests (payment cycles, lesson counter, encryption, migration of old data) with plain Node, no install needed.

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
