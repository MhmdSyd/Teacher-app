# مُعلّمي - إدارة المحاضرات والمدفوعات (واجهة الجوال)

## التشغيل
```bash
cd teacher-app
python -m venv venv && source venv/bin/activate   # على ويندوز: venv\Scripts\activate
pip install -r backend/requirements.txt
uvicorn backend.main:app --reload
```
ثم افتح http://127.0.0.1:8000

حساب تجريبي: `teacher` / `1234` (أو أنشئ حساباً جديداً من صفحة الدخول).
قاعدة البيانات `teacher.db` تُنشأ تلقائياً.

## قواعد الدفع
- مقدم: من 1 إلى 5 "حان وقت الدفع"، بعدها "متأخر".
- مؤخر: من 25 لآخر الشهر "حان وقت الدفع"، وإذا انتهى الشهر دون دفع "متأخر".
