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
When it finishes, download the artifact **muallimi-android** → `muallimi.apk` (install it on the phone). Only the APK is built; the `.aab` (Google Play upload format) is not needed for installing and is no longer produced.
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
In the حصة form, **إنشاء رابط Google Meet** creates a new, unique Meet meeting (Meet REST API, anyone with the link can join) and saves the link with the حصة. The first time, Google asks the teacher to allow Meet access; **روابطي المحفوظة** or pasting a link still works for existing links. Works for accounts signed in with Google.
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
  **مقدم**: مستحق الدفع during the first 5 days of each cycle, متأخر after that. **مؤخر**: مستحق الدفع during the **last 5 days** of the cycle (the cycle runs from the reference date to the same date next month, 28–31 days); if a cycle is paid only after it has already ended (the student was متأخر), the student shows تم الدفع right away and stays so until the last-5-days window of the current cycle opens, متأخر once the next cycle starts unpaid. Otherwise غير مستحق الدفع / تم الدفع.
* **عدد حصص** (v0.07) — the counter goes +1 for every حصة (with the student) that has finished in the calendar. The rules apply **only to students who have not paid**; a student who paid is "تم الدفع" immediately, at any counter value, and the payment history is never touched.
  * **مقدم**: counter 0–2 → مستحق الدفع, more than 2 → متأخر. When the counter reaches the number of lectures of the period (e.g. 8) it **resets to 0** and a new, unpaid cycle starts (extra lectures counted at once carry over: 7 + 3 → 2). A payment does not change the counter.
  * **مؤخر**: below the agreed number (e.g. 0–7) → غير مستحق الدفع, exactly the number → مستحق الدفع, above it → متأخر. Confirming a payment subtracts the agreed number from the counter (e.g. 17 of 8 → 9 carried, status تم الدفع).
  * Exactly 2 for مقدم is not defined in the request; it is treated as مستحق الدفع (متأخر starts after 2). Change `PREPAID_GRACE` in `local-api.js` to move that limit.
* Students saved by the previous version keep the old calendar-month rules until their form is opened and saved once (the form pre-fills the date).

## Cancelling lectures (v0.06)
* **From the main tab (الرئيسية)**: "جدول اليوم" lists today's lectures, each with **إلغاء الحصة**. **إلغاء كل حصص اليوم** cancels every lecture of the day that has not finished yet, in one tap (the same button is on the الجدول day view). After that the button becomes **إعادة تفعيل حصص اليوم**.
* A cancelled lecture is **not deleted**: it stays in the calendar shown disabled (gray, struck through, "ملغاة") and can be restored with **إعادة تفعيل**. A weekly lecture is cancelled for that day only, never the whole series. The lecture form also has إلغاء / إعادة تفعيل.
* Cancelled lectures send no reminder notification and are kept inside the encrypted backup (`cancelled_days` per event; older backups still restore).
* **Lesson counter ("عدد حصص")**: a lecture adds +1 after its end time **unless it is cancelled**. If it was already counted and is then cancelled, the +1 is taken back; restoring it gives the +1 back. Lectures added after the fact (their time had already passed when they were created) are never counted, as before.
* **Schedule colors** (like Google Calendar / Teams): in the weekly view today is light green and earlier days are gray; lectures that already ended are light gray (also in the daily view); cancelled ones are lighter and struck through.

## Meeting reminders and in-app messages (v0.07)
* Each lecture's reminder is a device notification that shows the real remaining time — "الاجتماع بعد 30 دقيقة", "الاجتماع بعد ساعتين" — with a live countdown clock, refreshed at 3h / 2h / 1h / 30 / 15 / 10 / 5 / 1 minutes (only the steps below the chosen lead time) and replaced by **"Now – الآن"** at the start. Lead times: 5, 10, 15, 30 minutes, 1 or 2 hours.
* Implemented natively (`native/java/MeetingReminders.java`, an AlarmManager chain: one pending alarm per meeting, re-armed after reboot). On Android 12+ the app asks (Settings → الإشعارات) for the "Alarms & reminders" permission so "Now" arrives on the minute; without it Android may delay alarms by a few minutes.
* The wording lives in two places that must match: `meetingIn()` in `www/app.js` (in-app) and `MeetingReminders.phrase()` (device notification).
* In-app messages are small, centered pills just above the bottom bar, 50% transparent; a newer message about the same meeting replaces the older one.

## Fixed meeting links (v0.07)
Settings → روابط الاجتماعات keeps any number of links, each with a name and a URL (add / edit / delete). In the حصة form, **روابطي المحفوظة** lists them. The single link of older versions becomes the first entry automatically; backups carry the list (older backups still restore).

## App logo (v0.07)
A mortarboard over a schedule card whose gold cell is the next lecture. Source: `branding/logo.svg` (`branding/make_logo.py` regenerates the PNGs in `assets/`: launcher icon, adaptive foreground/background, splash). The login-page logo is animated (tap it).

## Financial summary per month (المدفوعات tab, v0.09)
* Under the student counters: a month switcher (‹ ›, plus "العودة للشهر الحالي") and three cards for the selected month: **المبلغ المتوقع** (sum of the students' "المبلغ" for every payment that falls due that month), **المبلغ المُحصل** (what was paid for those payments) and **المبلغ المتبقي** (what is still owed; red when the month is already over, amber otherwise, green when nothing is left).
* A payment belongs to the month in which it **becomes due**, following the student's own cycle (the reference date): مقدم + شهري → the cycle start; مؤخر + شهري → 5 days before the cycle ends (the last-5-days window). Each student has exactly one such payment in every month. A payment made late still counts in the month it was due, not in the month it was made.
* "عدد الحصص" students have no calendar cycle: a payment counts in the month it was made, and in the **current** month they are also counted while مستحق الدفع / متأخر. A future month cannot be predicted for them, so it only contains the monthly students.
* Students from before dated cycles (no reference date) use calendar months from the month they joined. Partial payments are collected as paid and the rest stays in المتبقي. Everything is recalculated every time the tab is opened, after each payment and when the app comes back to the foreground. API: `GET /payments/summary?month=YYYY-MM`. Tests: `tests/summary.test.js`.

## الرئيسية + new-lecture form (v0.11)
* **الرئيسية**: the greeting is just "مرحباً". The second card is now **الحصص المتبقية اليوم** (today's lectures that have not ended yet and are not cancelled; one in progress still counts). It redraws itself when a lecture ends, when the day changes and when the app comes back to the foreground.
* **Lecture form**
  * **الطلاب**: a dropdown with several selections and a name search (أ/إ/آ, ى/ي, ة/ه and diacritics are ignored; several words work in any order). Selected students appear as removable chips; with exactly one student his name is still the default title.
  * **مكان الحصة** (was "العنوان"; the student's own address field is unchanged). The place options are still managed in Settings → "خيارات العنوان".
  * **التكرار → متكرر أسبوعياً**: choose the days (السبت … الجمعة). The weekday of the date is preselected and follows the date until you pick days yourself; at least one day stays selected. The lecture repeats on every chosen day at the same time. If the date is not one of the chosen days, the first lecture is on the first chosen day after it (shown under the buttons). Series saved by older versions keep repeating every 7 days.
    * "Cancel this day" / "delete this one" act on a single day. Editing "this and following" closes the old series the day before and starts a new one; editing the first lecture changes the whole series. Changing the days of a series forgets its single-day cancellations.
    * Data: events carry `repeat_days` (JS weekdays, 0 = Sunday … 6 = Saturday); it is included in the encrypted backup. Tests: `tests/events.test.js`.
  * **رابط الاجتماع → رابط محفوظ**: shows a dropdown of the links saved in Settings; choosing one fills the link field. When you edit a lecture whose link is a saved one, it is pre-selected.
* UI checks: `npm i --no-save jsdom && node tests/ui/run.js` (headless, not part of `npm test`).

## Tests
`npm test` runs the unit tests (payment cycles, lesson counter incl. the prepaid/postpaid rules, links, encryption, migration of old data) with plain Node, no install needed.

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

## v0.14 (changes since v0.11)
* **الرئيسية**: the greeting shows the teacher's name ("مرحباً محمد").
* **Late-payment alert** (in-app message and device notification) appears once per day.
* **Student ↔ lectures**: the student card and details show the repeating schedule (e.g. `السبت - الثلاثاء . الساعة : 8:30 م`, group lectures marked «جماعية»). In the student edit form, a section lists his repeating lectures with **تعديل** and **+ حصة جديدة لهذا الطالب**; the form is saved first and the lecture screen returns to it. A single-student lecture whose title is the student's name is stored with no title, so it follows renames (`www/sched.js` builds the text).
* **Student card line 2**: `fee · cycle - type (next payment)`, e.g. `300 ج.م · شهري - مقدم (10 ديسمبر)`; no age, no «القادم:» and no «حتى».
