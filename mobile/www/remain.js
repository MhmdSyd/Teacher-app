/* مُعلّمي - صياغة الوقت المتبقي للموعد (تُستخدم في الإشعارات وفي شريط التنبيه داخل التطبيق).
 * fmt(30) -> "30 دقيقة" ، fmt(120) -> "ساعتين" ، fmt(0) -> "Now – الآن" */
(function (g) {
  'use strict';
  const NOW = 'Now – الآن';
  const unit = (n, one, two, few, many) => n === 1 ? one : n === 2 ? two : n >= 3 && n <= 10 ? `${n} ${few}` : `${n} ${many}`;
  const mins = n => unit(n, 'دقيقة', 'دقيقتين', 'دقائق', 'دقيقة');
  const hours = n => unit(n, 'ساعة', 'ساعتين', 'ساعات', 'ساعة');
  // minutes remaining -> readable text (already without the word "بعد")
  function fmt(m) {
    m = Math.ceil(+m || 0);
    if (m <= 0) return NOW;
    if (m < 60) return mins(m);
    const h = Math.floor(m / 60), r = m % 60;
    return r ? `${hours(h)} و${mins(r)}` : hours(h);
  }
  // whole minutes left until `startMs` (rounded up, so "1 minute" is shown until the very start)
  const left = (startMs, nowMs = Date.now()) => Math.max(0, Math.ceil((startMs - nowMs) / 60000));
  // full sentence: "موعدك القادم بعد 30 دقيقة: سارة"  /  "Now – الآن: سارة"
  const msg = (m, who) => m <= 0 ? `${NOW}: ${who}` : `موعدك القادم بعد ${fmt(m)}: ${who}`;
  g.Remain = { NOW, fmt, left, msg };
  if (typeof module !== 'undefined' && module.exports) module.exports = g.Remain;
})(typeof window !== 'undefined' ? window : globalThis);
