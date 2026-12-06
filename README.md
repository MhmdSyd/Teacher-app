# مُعلّمي - إدارة المحاضرات والمدفوعات

## التشغيل
```bash
python -m venv venv && source venv/bin/activate   # ويندوز: venv\Scripts\activate
pip install -r backend/requirements.txt
cp .env.example .env        # ثم ضع بيانات Google (الخطوات بالأسفل)
uvicorn backend.main:app --reload
```
افتح http://localhost:8000 . بدون إعداد Google يمكنك الدخول بالحساب المحلي التجريبي `teacher` / `1234` (زر "دخول بحساب محلي").

## إعداد Google (تسجيل الدخول + النسخ الاحتياطي)
1. افتح https://console.cloud.google.com وأنشئ مشروعاً جديداً.
2. APIs & Services > Library > فعّل **Google Drive API**.
3. OAuth consent screen (أو Google Auth Platform): اختر **External**، اكتب اسم التطبيق وبريدك. من Data Access/Scopes أضف:
   `openid` و `email` و `profile` و `https://www.googleapis.com/auth/drive.file`.
4. اضغط **Publish app** (In production). مهم: في وضع Testing تنتهي صلاحية التصريح الدائم بعد 7 أيام فيتوقف النسخ التلقائي. هذه الصلاحيات غير حساسة فلا تحتاج مراجعة من Google.
5. Credentials > Create credentials > **OAuth client ID** > Web application.
   - Authorized JavaScript origins: `http://localhost:8000` وعنوان موقعك الحقيقي `https://your-domain.com`.
   - Authorized redirect URIs: اتركها فارغة.
6. انسخ Client ID و Client secret إلى ملف `.env`، ثم أعد تشغيل الخادم.

ملاحظة: جوجل لا تقبل عنوان IP محلي مثل `http://192.168.1.5:8000`. للاستخدام من الجوال استخدم نطاقاً بـ HTTPS (استضافة، أو Cloudflare Tunnel / ngrok).

## قواعد الدفع
- مسبق: من 1 إلى 5 "حان وقت الدفع"، بعدها "متأخر".
- آجل: من 25 لآخر الشهر "حان وقت الدفع"، وإذا انتهى الشهر دون دفع "متأخر".

## النسخ الاحتياطي
الملف `muallimi-backup.json` يُحفظ في Google Drive الخاص بالمعلم (نفس البريد). النسخ التلقائي يعمل ليلاً بعد الساعة `BACKUP_HOUR` (الافتراضي 2) ما دام الخادم يعمل.

## تطبيق الأندرويد
مجلد `mobile/` يحوي نسخة أندرويد من نفس التطبيق تعمل بدون خادم أو رابط عام، مع بناء تلقائي عبر GitHub Actions (`.github/workflows/android.yml`). التفاصيل في `mobile/README.md`.
