/* مُعلّمي - نص جدول حصص الطالب: "السبت - الثلاثاء . الساعة : 8:30 م" */
(function (g) {
  'use strict';
  const NAMES = { 6: 'السبت', 0: 'الأحد', 1: 'الاثنين', 2: 'الثلاثاء', 3: 'الأربعاء', 4: 'الخميس', 5: 'الجمعة' };
  const ORDER = [6, 0, 1, 2, 3, 4, 5]; // Saturday first
  function time(t) { // "20:30" -> "8:30 م" ، "08:00" -> "8 ص"
    const [h, m] = t.split(':').map(Number), h12 = h % 12 || 12;
    return `${h12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h >= 12 ? 'م' : 'ص'}`;
  }
  // lectures: [{ days: [weekday..], time: 'HH:MM', group: bool }] -> one segment per time (days sharing a time are merged)
  function text(lectures) {
    const seg = new Map();
    (lectures || []).forEach(l => { const k = l.time + '|' + (l.group ? 1 : 0); const s = seg.get(k) || { time: l.time, group: !!l.group, days: new Set() }; (l.days || []).forEach(d => s.days.add(d)); seg.set(k, s); });
    const list = [...seg.values()].map(s => ({ ...s, days: ORDER.filter(d => s.days.has(d)) })).filter(s => s.days.length)
      .sort((a, b) => ORDER.indexOf(a.days[0]) - ORDER.indexOf(b.days[0]) || a.time.localeCompare(b.time));
    const many = list.length > 1;
    return list.map(s => `${s.days.map(d => NAMES[d]).join(' - ')}${many ? ' : الساعة ' : ' . الساعة : '}${time(s.time)}${s.group ? ' (جماعية)' : ''}`).join(' - ');
  }
  g.Sched = { text, time };
  if (typeof module !== 'undefined' && module.exports) module.exports = g.Sched;
})(typeof window !== 'undefined' ? window : globalThis);
