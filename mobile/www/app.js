const $ = id => document.getElementById(id);
const token = localStorage.getItem('token');
if (!token) location.href = 'index.html';
const app = $('app');
const L = 'ar-EG-u-nu-latn';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const day0 = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const weekStart = d => addDays(day0(d), -((d.getDay() + 1) % 7)); // Saturday
const tm = d => d.toLocaleTimeString(L, { hour: 'numeric', minute: '2-digit' });
const dLong = d => d.toLocaleDateString(L, { weekday: 'long', day: 'numeric', month: 'long' });
const dShort = d => d.toLocaleDateString(L, { day: 'numeric', month: 'long' });
const monthOf = ym => { const [y, m] = ym.split('-'); return new Date(+y, +m - 1, 1); };
const ymKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const shiftMonth = (M, n) => { const [y, m] = M.split('-').map(Number); return ymKey(new Date(y, m - 1 + n, 1)); };
const money = n => (+n || 0).toLocaleString(L, { maximumFractionDigits: 2 });

const STATUS = { paid: ['تم الدفع', 'g'], due: ['مستحق الدفع', 'o'], late: ['متأخر', 'rd'], not_due: ['غير مستحق الدفع', 'gr'] };
const TYPE = { prepaid: 'مقدم', postpaid: 'مؤخر' };
const CALC = { monthly: 'شهري', lessons: 'عدد حصص' };
const badge = st => `<span class="bd ${STATUS[st][1]}">${STATUS[st][0]}</span>`;

const S = {
  screen: localStorage.getItem('setup') ? 'setup' : 'home', day: new Date(), view: 'day',
  students: [], locations: [], settings: { default_reminder: 15, permanent_link: '' }, me: {},
  events: [], ev: null, edit: null, cur: null, filter: 'all', q: '', late: 0
};

/* ---------- helpers ---------- */
function logout() { ['token', 'name', 'setup', 'restore_offer', 'lateAlertDay'].forEach(k => localStorage.removeItem(k)); location.href = 'index.html'; }
async function api(path, method = 'GET', body) {
  try {
    const d = await LocalAPI.call(path, method, body);
    if (method !== 'GET' && /^\/(events|students|settings|backup\/restore)/.test(path)) scheduleReminders();
    return d;
  } catch (e) {
    if (e.status === 401) { logout(); throw new Error('انتهت الجلسة'); }
    throw e;
  }
}
const NATIVE = (window.Capacitor && Capacitor.Plugins) || {};
// small floating message above the bottom bar. With a key, a newer message replaces the older one of the same key (live countdown).
function toast(msg, type = '', key = '') {
  const box = $('toasts');
  [...box.children].forEach(c => { if (key && c.dataset.k === key) c.remove(); });
  while (box.children.length >= 3) box.firstChild.remove();
  const t = document.createElement('div'); t.className = 'toast ' + type; t.textContent = msg; t.dataset.k = key;
  box.appendChild(t); setTimeout(() => t.remove(), type === 'ok' && key ? 9000 : 5000);
}
/* "الاجتماع بعد 30 دقيقة" / "الاجتماع بعد ساعتين" / "Now – الآن" - the same wording is used by the device notifications (MeetingReminders.java) */
function meetingIn(mins) {
  if (mins <= 0) return 'Now – الآن';
  if (mins >= 60) mins = Math.round(mins / 5) * 5;
  const h = Math.floor(mins / 60), m = mins % 60;
  const hp = h === 1 ? 'ساعة' : h === 2 ? 'ساعتين' : h <= 10 ? `${h} ساعات` : `${h} ساعة`;
  const mp = m === 1 ? 'دقيقة' : m === 2 ? 'دقيقتين' : m <= 10 ? `${m} دقائق` : `${m} دقيقة`;
  return 'الاجتماع بعد ' + (h ? hp + (m ? ' و' + mp : '') : mp);
}
// the reminder "steps": at the chosen lead time, then again at these points, and finally at the start
const REM_STEPS = [180, 120, 60, 30, 15, 10, 5, 1];
const stepOf = (mins, lead) => mins <= 0 ? 0 : Math.min(...[...REM_STEPS.filter(o => o < lead), lead].filter(o => o >= mins));
const browserNotify = (t, b) => {
  const LN = NATIVE.LocalNotifications;
  if (LN) LN.schedule({ notifications: [{ id: 900000 + Math.floor(Math.random() * 90000), title: t, body: b, schedule: { at: new Date(Date.now() + 500) } }] }).catch(() => {});
  else if ('Notification' in window && Notification.permission === 'granted') new Notification(t, { body: b });
};
// hands the reminders of the next 14 days to the native side (MeetingReminders.java). Each meeting gets a notification at the
// chosen lead time whose text and live countdown are refreshed at every step, and "Now – الآن" at the start - even with the app closed.
let remTimer = null;
function scheduleReminders() {
  const MN = NATIVE.MuallimiNative, LN = NATIVE.LocalNotifications; if (!MN || !MN.setMeetingReminders) return;
  clearTimeout(remTimer);
  remTimer = setTimeout(async () => {
    try {
      const now = new Date(), evs = await LocalAPI.call(`/events?from=${ymd(now)}&to=${ymd(addDays(now, 14))}`);
      const items = [];
      for (const e of evs) {
        const start = new Date(e.start).getTime();
        if (!(e.reminder > 0) || e.cancelled || start <= Date.now()) continue;
        const who = e.kind === 'busy' ? (e.title || 'وقت مشغول') : (e.students.map(s => s.name).join('، ') || e.title || 'حصة');
        items.push({ key: `${e.id}|${e.start}`, start, lead: e.reminder, who });
        if (items.length >= 60) break;
      }
      await MN.setMeetingReminders({ items });
      if (LN) { // versions before 0.07 scheduled their reminders as plain local notifications: remove those so nothing fires twice
        const pend = await LN.getPending();
        const old = (pend.notifications || []).filter(n => n.id < 900000);
        if (old.length) await LN.cancel({ notifications: old.map(n => ({ id: n.id })) });
      }
    } catch (x) { /* ignore */ }
  }, 800);
}
// links: open in the system browser / dialer instead of inside the app
document.addEventListener('click', ev => {
  const a = ev.target.closest && ev.target.closest('a[href]'); if (!a) return;
  const h = a.getAttribute('href');
  if (/^https?:/i.test(h) && NATIVE.MuallimiNative) { ev.preventDefault(); NATIVE.MuallimiNative.openUrl({ url: h }).catch(() => {}); }
}, true);
function confirmDlg(title, body) {
  return new Promise(res => {
    const m = document.createElement('div'); m.className = 'm';
    m.innerHTML = `<div class="c" role="dialog" aria-modal="true"><b style="font-size:18px">${esc(title)}</b><span class="t">${esc(body)}</span>
      <div class="r"><button class="b" id="dok" style="flex:1">تأكيد</button><button class="s" id="dno" style="flex:1">إلغاء</button></div></div>`;
    app.appendChild(m);
    m.querySelector('#dok').onclick = () => { m.remove(); res(true); };
    m.querySelector('#dno').onclick = () => { m.remove(); res(false); };
    m.querySelector('#dno').focus();
  });
}
function passwordDlg(title, body, o = {}) { // resolves to the password, or null when cancelled
  return new Promise(res => {
    const m = document.createElement('div'); m.className = 'm';
    m.innerHTML = `<div class="c" role="dialog" aria-modal="true"><b style="font-size:18px">${esc(title)}</b><span class="t">${esc(body)}</span>
      <input class="i" id="pw1" type="password" dir="ltr" style="text-align:right" autocomplete="off" placeholder="كلمة السر" aria-label="كلمة السر">
      ${o.confirm ? '<input class="i" id="pw2" type="password" dir="ltr" style="text-align:right" autocomplete="off" placeholder="أعد كتابة كلمة السر" aria-label="تأكيد كلمة السر">' : ''}
      <div class="err" id="pwe" role="alert"></div>
      <div class="r"><button class="b" id="dok" style="flex:1">تأكيد</button><button class="s" id="dno" style="flex:1">إلغاء</button></div></div>`;
    app.appendChild(m); m.querySelector('#pw1').focus();
    const e = t => m.querySelector('#pwe').textContent = t;
    m.querySelector('#dok').onclick = () => {
      const v = m.querySelector('#pw1').value;
      if (!v && !o.optional) return e('أدخل كلمة السر');
      if (o.confirm && v.length < 8) return e('كلمة السر 8 أحرف على الأقل');
      if (o.confirm && v !== m.querySelector('#pw2').value) return e('كلمتا السر غير متطابقتين');
      m.remove(); res(v);
    };
    m.querySelector('#dno').onclick = () => { m.remove(); res(null); };
  });
}
const restorePassword = () => passwordDlg('كلمة سر النسخة', 'أدخل كلمة السر التي شُفّرت بها النسخة الاحتياطية (اتركها فارغة للنسخ القديمة غير المشفّرة).', { optional: true });
function choiceDlg(title, body, opts) { // opts: [[label, value, css]]
  return new Promise(res => {
    const m = document.createElement('div'); m.className = 'm';
    m.innerHTML = `<div class="c" role="dialog" aria-modal="true"><b style="font-size:18px">${esc(title)}</b><span class="t">${esc(body)}</span>
      ${opts.map(([l, v, c], i) => `<button class="${c}" data-i="${i}">${l}</button>`).join('')}<button class="s" data-i="x">إلغاء</button></div>`;
    app.appendChild(m);
    m.querySelectorAll('button').forEach(b => b.onclick = () => { m.remove(); res(b.dataset.i === 'x' ? null : opts[+b.dataset.i][1]); });
  });
}
const hdr = (title, o = {}) => o.back
  ? `<div class="h"><button class="bk" data-go="${o.back}">‹ رجوع</button><span>${title}</span><span></span></div>`
  : `<div class="h"><span>${title}</span>${o.act || ''}</div>`;
const fld = (label, id, o = {}) => `<label class="l" for="${id}">${label}</label>` +
  (o.area ? `<textarea class="i" id="${id}" rows="2">${esc(o.val)}</textarea>`
    : `<input class="i" id="${id}" type="${o.type || 'text'}" value="${esc(o.val)}" ${o.ph ? `placeholder="${o.ph}"` : ''} ${o.dir ? 'dir="ltr" style="text-align:right"' : ''} ${o.min != null ? `min="${o.min}"` : ''}>`);
const remSelect = (id, val) => `<select class="i" id="${id}">${[[0, 'بدون'], [5, '5 دقائق'], [10, '10 دقائق'], [15, '15 دقيقة'], [30, '30 دقيقة'], [60, 'ساعة'], [120, 'ساعتان']]
  .map(([v, t]) => `<option value="${v}" ${+val === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
const evEnd = e => new Date(e.start).getTime() + e.duration * 60000;
const isPast = e => evEnd(e) < Date.now();
const evTitle = e => e.kind === 'busy' ? 'وقت مشغول: ' + (e.title || '') : (e.title || (e.students.length === 1 ? e.students[0].name : 'حصة'));
const evWho = e => e.kind === 'busy' ? 'شخصي' : (e.students.map(s => s.name).join('، ') || '—');
const evKind = e => e.kind === 'busy' ? 'مشغول' : (e.students.length > 1 ? 'مجموعة' : 'فردي');
const evCard = e => `<div class="c tap" data-ev="${e.id}" style="border-right:6px solid ${e.kind === 'busy' ? '#8AA09D' : '#0F766E'}">
  <div class="r"><b>${esc(evTitle(e))}</b><span class="t">${tm(new Date(e.start))}</span></div>
  <span class="t">${esc(evWho(e))} · ${e.duration} د · ${evKind(e)}${e.location ? ' · ' + esc(e.location) : ''}${e.repeat === 'weekly' ? ' · ↻ أسبوعي' : ''}</span>
  ${e.link ? `<a class="link" href="${esc(e.link)}" target="_blank" rel="noopener">فتح رابط الاجتماع</a>` : ''}</div>`;

function nextText(s) {
  if (s.calc === 'lessons') return `الحصة ${s.lesson_count} من ${s.lessons_per}`;
  if (s.cycle_start) { // monthly, counted from a date
    const f = x => dShort(new Date(x + 'T00:00'));
    if (s.status === 'late') return 'عن دورة ' + f(s.cycle_start);
    return s.status === 'due' ? 'حتى ' + f(s.due_date) : f(s.due_date);
  }
  const now = new Date(), cur = now.toLocaleDateString(L, { month: 'long' });
  const nxt = new Date(now.getFullYear(), now.getMonth() + 1, 1).toLocaleDateString(L, { month: 'long' });
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  if (s.status === 'late') return 'عن شهر ' + monthOf(s.pay_month).toLocaleDateString(L, { month: 'long' });
  if (s.pay_type === 'prepaid') return s.status === 'due' ? `حتى 5 ${cur}` : `1 ${nxt}`;
  const open = (y, m) => new Date(y, m + 1, 0).getDate() - 4;   // postpaid: the last 5 days of the month
  return s.status === 'due' ? `حتى ${last} ${cur}` : s.status === 'paid' ? `${open(now.getFullYear(), now.getMonth() + 1)} ${nxt}` : `${open(now.getFullYear(), now.getMonth())} ${cur}`;
}
const loadStudents = async () => { S.students = await api('/students'); S.late = S.students.filter(s => s.status === 'late').length; };
const loadLocations = async () => { S.locations = await api('/locations'); };

/* ---------- navigation ---------- */
const ICONS = { home: 'M3 11l9-8 9 8v10H3z', day: 'M4 6h16v14H4zM4 10h16M9 3v4M15 3v4', students: 'M16 20v-2a4 4 0 00-8 0v2M12 12a3 3 0 100-6 3 3 0 000 6z', pay: 'M3 7h18v12H3zM3 11h18M7 15h3', settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM12 2v3M12 19v3M2 12h3M19 12h3' };
const TABS = [['home', 'الرئيسية', ['home']], ['day', 'الجدول', ['day', 'lecture', 'busy']], ['students', 'الطلاب', ['students', 'sform', 'sdet']], ['pay', 'المدفوعات', ['pay']], ['settings', 'الإعدادات', ['settings', 'notif', 'link', 'loc', 'profile', 'account', 'backup']]];
const NO_NAV = ['setup', 'lecture', 'busy', 'sform', 'notif', 'link', 'loc', 'profile', 'account', 'backup'];
const navHtml = () => `<nav class="nv">${TABS.map(([id, l, scr]) => `<button class="k ${scr.includes(S.screen) ? 'on' : ''}" data-go="${id}">
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[id]}"></path></svg>${l}
  ${id === 'pay' && S.late ? `<i class="dot" id="payDot">${S.late}</i>` : ''}</button>`).join('')}</nav>`;

function go(screen, p = {}) {
  if (['lecture', 'busy'].includes(screen) && !('ev' in p)) p.ev = null;
  if (screen === 'sform' && !('edit' in p)) p.edit = S.fromStudent ? S.edit : null; // coming back from a lecture opened in the student form
  if (!('fromStudent' in p)) p.fromStudent = false;
  if (!('preStudent' in p)) p.preStudent = null;
  Object.assign(S, p, { screen }); render();
}
let renderToken = 0;
async function render() {
  const tk = ++renderToken;
  let out;
  try { out = await SCREENS[S.screen](); }
  catch (e) { if (tk !== renderToken) return; out = [`${hdr('خطأ')}<div class="sc"><div class="c">${esc(e.message)}</div></div>`]; }
  if (tk !== renderToken) return;
  app.innerHTML = out[0] + (NO_NAV.includes(S.screen) ? '' : navHtml());
  const nv = app.querySelector('.nv'); document.documentElement.style.setProperty('--tb', (nv ? nv.offsetHeight + 10 : 84) + 'px'); // messages float just above the bottom bar (or above the main button on screens without one)
  app.querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
  app.querySelectorAll('[data-ev]').forEach(b => b.onclick = ev => {
    if (ev.target.closest('a,button')) return;
    const e = S.events.find(x => x.id === +b.dataset.ev); go(e.kind === 'busy' ? 'busy' : 'lecture', { ev: e });
  });
  if (out[1]) out[1]();
}
const err = m => { const e = $('err'); if (e) e.textContent = m; };

const SCREENS = {};

/* ---------- cancel / restore lectures (a cancelled lecture stays in the calendar, shown disabled) ---------- */
async function cancelOne(e, on, then) {
  if (on && !await confirmDlg('إلغاء الحصة', `سيتم إلغاء "${evTitle(e)}" الساعة ${tm(new Date(e.start))}${e.repeat === 'weekly' ? ' لهذا اليوم فقط' : ''}. تبقى ظاهرة في الجدول كملغاة ولا تُحتسب ضمن عدد حصص الطالب.`)) return;
  try { await api(`/events/${e.id}/cancel?occ=${e.start.slice(0, 10)}`, on ? 'POST' : 'DELETE'); } catch (x) { return toast(x.message, 'warn'); }
  toast(on ? 'تم إلغاء الحصة' : 'تمت إعادة تفعيل الحصة', 'ok'); then();
}
// what the one-tap "whole day" button does for the events of one day (null = nothing to do)
function dayAction(evs) {
  const lec = evs.filter(e => e.kind === 'lecture');
  const open = lec.filter(e => !e.cancelled && !isPast(e));
  if (open.length) return { undo: false, n: open.length, label: 'إلغاء كل حصص اليوم' };
  const cx = lec.filter(e => e.cancelled);
  return cx.length ? { undo: true, n: cx.length, label: 'إعادة تفعيل حصص اليوم' } : null;
}
async function runDayAction(day, a, then) {
  const ok = await confirmDlg(a.undo ? 'إعادة تفعيل الحصص' : 'إلغاء كل حصص اليوم',
    a.undo ? `سيتم إعادة تفعيل ${a.n} حصة ملغاة في هذا اليوم.` : `سيتم إلغاء ${a.n} حصة لم تنتهِ بعد في هذا اليوم. تبقى ظاهرة في الجدول كملغاة ولا تُحتسب ضمن عدد حصص الطلاب.`);
  if (!ok) return;
  try { await api(`/events/cancel-day?day=${day}${a.undo ? '&undo=1' : ''}`, 'POST'); } catch (x) { return toast(x.message, 'warn'); }
  toast(a.undo ? 'تمت إعادة التفعيل' : 'تم إلغاء الحصص', 'ok'); then();
}

/* ---------- home ---------- */
const lecRow = e => `<div class="c ${e.cancelled ? 'cx' : isPast(e) ? 'past' : ''}">
  <div class="r"><b>${esc(evTitle(e))}</b><span class="t">${tm(new Date(e.start))}</span></div>
  <span class="t">${esc(evWho(e))} · ${e.duration} دقيقة${e.location ? ' · ' + esc(e.location) : ''}</span>
  <div class="r" style="margin-top:4px">${e.cancelled ? '<span class="bd gr">ملغاة</span>' : isPast(e) ? '<span class="bd gr">انتهت</span>' : '<span></span>'}
    ${e.cancelled ? `<button class="s" style="min-height:40px" data-rx="${e.id}">إعادة تفعيل</button>` : `<button class="s danger" style="min-height:40px" data-cx="${e.id}">إلغاء الحصة</button>`}</div></div>`;
// lectures of today that are not cancelled and have not finished yet (a lecture in progress still counts)
const remainingOf = evs => evs.filter(e => e.kind === 'lecture' && !e.cancelled && evEnd(e) > Date.now()).length;
// the home page keeps itself current: when a lecture ends (or the day changes) it is redrawn
function homeTick() {
  const c = $('remCnt'); if (S.screen !== 'home' || !c) return;
  if (ymd(new Date()) !== c.dataset.day || remainingOf(S.events) !== +c.dataset.n) render();
}
setInterval(homeTick, 30000);
SCREENS.home = async () => {
  const t0 = new Date();
  const [evs] = await Promise.all([api(`/events?from=${ymd(t0)}&to=${ymd(addDays(t0, 1))}`), loadStudents()]);
  S.events = evs;
  const now = Date.now(), lectures = evs.filter(e => e.kind === 'lecture'), active = lectures.filter(e => !e.cancelled);
  const next = active.find(e => evEnd(e) >= now);
  const remaining = remainingOf(evs), da = dayAction(evs);
  return [`${hdr('مرحباً' + (S.me.name ? ' ' + esc(S.me.name) : ''), { act: `<span class="t" style="color:#CDEBE7">${dLong(t0)}</span>` })}
  <div class="sc">
    <div class="r"><div class="c" style="flex:1"><span class="t">حصص اليوم</span><b style="font-size:26px">${active.length}</b>${lectures.length > active.length ? `<span class="t">ملغاة: ${lectures.length - active.length}</span>` : ''}</div>
      <div class="c" style="flex:1"><span class="t">الحصص المتبقية اليوم</span><b id="remCnt" data-n="${remaining}" data-day="${ymd(t0)}" style="font-size:26px">${remaining}</b></div></div>
    <div class="l">الحصة القادمة</div>
    ${next ? `<div class="c" style="border-right:6px solid #0F766E"><b>${esc(evTitle(next))}</b>
      <span class="t">${tm(new Date(next.start))} · ${next.duration} دقيقة · ${esc(evWho(next))}${next.location ? ' · ' + esc(next.location) : ''}</span>
      ${next.link ? `<a class="b" style="min-height:40px;margin-top:6px" href="${esc(next.link)}" target="_blank" rel="noopener">فتح رابط الاجتماع</a>` : ''}</div>`
      : '<div class="c t">لا توجد حصص قادمة اليوم</div>'}
    ${lectures.length ? `<div class="r"><div class="l">جدول اليوم</div>${da ? `<button class="link" id="dayCx">${da.label}</button>` : ''}</div>${lectures.map(lecRow).join('')}` : ''}
    <div class="r"><button class="s" style="flex:1" data-go="lecture">+ حصة</button><button class="s" style="flex:1" data-go="busy">+ وقت مشغول</button></div>
  </div>`,
  () => {
    const again = () => render();
    app.querySelectorAll('[data-cx]').forEach(b => b.onclick = () => cancelOne(S.events.find(x => x.id === +b.dataset.cx), true, again));
    app.querySelectorAll('[data-rx]').forEach(b => b.onclick = () => cancelOne(S.events.find(x => x.id === +b.dataset.rx), false, again));
    if ($('dayCx')) $('dayCx').onclick = () => runDayAction(ymd(t0), da, again);
  }];
};

/* ---------- schedule ---------- */
const HH = 72; // px per hour in the daily calendar
function calGrid(evs, isToday) {
  const items = evs.map(e => { const st = new Date(e.start), a = st.getHours() * 60 + st.getMinutes(); return { e, a, b: Math.min(1440, a + Math.max(15, e.duration)) }; })
    .sort((x, y) => x.a - y.a || y.b - x.b);
  let cluster = [], end = 0;
  const flush = () => { const n = Math.max(...cluster.map(i => i.col)) + 1; cluster.forEach(i => i.n = n); cluster = []; };
  for (const it of items) { // side-by-side columns for overlapping events
    if (cluster.length && it.a >= end) { flush(); end = 0; }
    const used = cluster.filter(c => c.b > it.a).map(c => c.col);
    let col = 0; while (used.includes(col)) col++;
    it.col = col; cluster.push(it); end = Math.max(end, it.b);
  }
  if (cluster.length) flush();
  const lines = Array.from({ length: 24 }, (_, h) => `<div class="hr" style="top:${h * HH}px"><span>${h ? tm(new Date(2000, 0, 1, h)) : ''}</span></div>`).join('');
  const blocks = items.map(({ e, a, b, col, n }) => {
    const h = (b - a) * HH / 60, st = new Date(e.start), en = new Date(st.getTime() + e.duration * 60000);
    return `<div class="ce ${e.kind === 'busy' ? 'busy' : ''} ${e.cancelled ? 'cx' : isPast(e) ? 'past' : ''}" data-ev="${e.id}" style="top:${a * HH / 60}px;height:${Math.max(18, h - 2)}px;right:${col / n * 100}%;width:calc(${100 / n}% - 3px)">
      <b>${e.cancelled ? 'ملغاة · ' : ''}${esc(evTitle(e))}${e.repeat === 'weekly' ? ' ↻' : ''}</b>
      ${h >= 34 ? `<span>${tm(st)} - ${tm(en)}${e.location ? ' · ' + esc(e.location) : ''}</span>` : ''}
      ${h >= 52 && e.link && !e.cancelled ? `<a class="cl" href="${esc(e.link)}" target="_blank" rel="noopener">فتح رابط الاجتماع</a>` : ''}</div>`;
  }).join('');
  const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
  const scrollMin = items.length ? items[0].a : (isToday ? Math.max(0, nowMin - 60) : 7 * 60);
  return { html: `<div class="cal" id="cal"><div class="cal-in" style="height:${24 * HH}px">${lines}<div class="cal-ev">${blocks}</div>
    ${isToday ? `<div class="now" id="nowLine" style="top:${nowMin * HH / 60}px"></div>` : ''}</div></div>`, scrollTop: Math.max(0, scrollMin * HH / 60 - 30) };
}
let nowTimer = null;
SCREENS.day = async () => {
  const wk = S.view === 'week', from = wk ? weekStart(S.day) : day0(S.day), to = addDays(from, wk ? 7 : 1);
  const evs = S.events = await api(`/events?from=${ymd(from)}&to=${ymd(to)}`);
  const da = wk ? null : dayAction(evs);
  const label = wk ? `${dShort(from)} - ${dShort(addDays(to, -1))}` : dLong(from);
  let body, grid = null;
  if (!wk) {
    grid = calGrid(evs, ymd(from) === ymd(new Date()));
    body = (evs.length ? '' : '<div class="t" style="text-align:center">لا توجد حصص في هذا اليوم</div>') + grid.html;
  } else {
    const todayK = ymd(new Date());
    body = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(from, i), k = ymd(d), list = evs.filter(e => e.start.startsWith(k));
      const cls = k === todayK ? 'today' : k < todayK ? 'pastday' : '';           // today: light green, earlier days: gray
      const act = list.filter(e => !e.cancelled).length, cx = list.length - act;
      const chips = list.map(e => `<span class="wk ${e.cancelled ? 'cx' : isPast(e) ? 'past' : e.kind === 'busy' ? 'busy' : ''}">${tm(new Date(e.start))}</span>`).join('');
      return `<div class="c tap ${cls}" data-day="${k}"><div class="r"><b>${d.toLocaleDateString(L, { weekday: 'long' })} ${dShort(d)}</b><span class="t">${act} مواعيد${cx ? ` · ${cx} ملغاة` : ''}</span></div>
        ${chips ? `<div class="wrap" style="gap:6px">${chips}</div>` : '<span class="t">يوم فارغ</span>'}</div>`;
    }).join('');
  }
  return [`${hdr('الجدول', { act: `<span class="r" style="gap:6px"><button class="ch ${wk ? 'ghost' : ''}" data-v="day">يومي</button><button class="ch ${wk ? '' : 'ghost'}" data-v="week">أسبوعي</button></span>` })}
  <div class="sc" ${wk ? '' : 'style="overflow:hidden"'}><div class="r"><button class="ch" id="prev">السابق ›</button><b>${label}</b><button class="ch" id="next">‹ التالي</button></div>
  <div class="r"><button class="link" id="today">اليوم</button><button class="link" data-go="lecture">+ حصة</button><button class="link" data-go="busy">+ وقت مشغول</button></div>${da ? `<button class="s ${da.undo ? '' : 'danger'}" id="dayCx" style="min-height:40px;flex:none">${da.label}</button>` : ''}${body}</div>`,
  () => {
    app.querySelectorAll('[data-v]').forEach(b => b.onclick = () => { S.view = b.dataset.v; render(); });
    const step = wk ? 7 : 1;
    $('prev').onclick = () => { S.day = addDays(S.day, -step); render(); };
    $('next').onclick = () => { S.day = addDays(S.day, step); render(); };
    $('today').onclick = () => { S.day = new Date(); render(); };
    app.querySelectorAll('[data-day]').forEach(b => b.onclick = () => { S.day = new Date(b.dataset.day + 'T00:00'); S.view = 'day'; render(); });
    if ($('dayCx')) $('dayCx').onclick = () => runDayAction(ymd(from), da, () => render());
    clearInterval(nowTimer);
    if (grid) {
      $('cal').scrollTop = grid.scrollTop;
      nowTimer = setInterval(() => { const l = $('nowLine'); if (!l) return clearInterval(nowTimer); const n = new Date(); l.style.top = (n.getHours() * 60 + n.getMinutes()) * HH / 60 + 'px'; }, 60000);
    }
  }];
};

/* ---------- lecture / busy forms ---------- */
async function saveEvent(body) {
  try {
    await api(S.ev ? `/events/${S.ev.id}?occ=${S.ev.occ}` : '/events', S.ev ? 'PUT' : 'POST', body);
    toast('تم الحفظ', 'ok'); S.fromStudent ? go('sform') : go('day', { view: 'day', day: new Date(body.start.slice(0, 10) + 'T00:00') });
  } catch (x) { err(x.message); }
}
async function deleteEvent() {
  let scope = 'all';
  if (S.ev.repeat === 'weekly') {
    scope = await choiceDlg('حذف موعد متكرر', 'ماذا تريد أن تحذف؟', [['هذا الموعد فقط', 'one', 's danger'], ['كل المواعيد المتكررة', 'all', 'b']]);
    if (!scope) return;
  } else if (!await confirmDlg('حذف الموعد', 'سيتم حذف هذا الموعد نهائياً.')) return;
  await api(`/events/${S.ev.id}?occ=${S.ev.occ}&scope=${scope}`, 'DELETE'); toast('تم الحذف'); S.fromStudent ? go('sform') : go('day');
}
const DURS = [15, 30, 45, 60];
const WEEK = [[6, 'السبت'], [0, 'الأحد'], [1, 'الاثنين'], [2, 'الثلاثاء'], [3, 'الأربعاء'], [4, 'الخميس'], [5, 'الجمعة']]; // [JS weekday, name], Saturday first
SCREENS.lecture = async () => {
  let links = []; // the teacher's saved meeting links (name + url)
  await Promise.all([loadStudents(), loadLocations(), api('/links').then(r => { links = r; }, () => {})]);
  const e = S.ev, now = new Date();
  const savedHit = e && e.link ? links.find(l => l.url === e.link) : null; // editing a lecture whose link is one of the saved ones
  const sel = new Set(e ? e.students.map(s => s.id) : S.preStudent ? [S.preStudent] : []);
  const names = Object.fromEntries(S.students.map(s => [s.id, s.name]));
  const autoName = ids => ids.length === 1 ? (names[ids[0]] || '') : ''; // one student: his name is the default title
  const locs = S.locations.map(l => l.name); if (e && e.location && !locs.includes(e.location)) locs.push(e.location);
  const dur = e ? e.duration : 30, custom = !DURS.includes(dur);
  const e0 = e;
  // days of the weekly repeat: the saved ones, else the weekday of the lecture's date (a lecture saved by the old version has no list)
  const day0Of = e ? new Date(e.start.slice(0, 10) + 'T00:00') : S.day;
  const repSel = new Set(e && e.repeat === 'weekly' && e.repeat_days && e.repeat_days.length ? e.repeat_days : [day0Of.getDay()]);
  return [`${hdr(e ? 'تعديل حصة' : 'حصة جديدة', { back: S.fromStudent ? 'sform' : 'day' })}
  <div class="sc">
    ${e && e.cancelled ? '<div class="c t" style="background:#F1F3F3">هذه الحصة ملغاة؛ تظهر في الجدول بشكل معطّل ولا تُحتسب ضمن عدد حصص الطالب.</div>' : ''}<div class="l">الطلاب (فردي أو مجموعة)</div>
    ${S.students.length ? `<button type="button" class="i msb" id="msBtn" aria-haspopup="true" aria-expanded="false"><span id="msTxt"></span><span aria-hidden="true">▾</span></button>
    <div class="msp" id="msPanel" hidden>
      <input class="i" id="msQ" type="search" placeholder="ابحث باسم الطالب" aria-label="بحث عن طالب" autocomplete="off">
      <div class="msl" id="msList" role="group" aria-label="الطلاب">${S.students.map(s => `<label class="msr" data-name="${esc(s.name)}"><input type="checkbox" data-sid="${s.id}" ${sel.has(s.id) ? 'checked' : ''}><span>${esc(s.name)}</span></label>`).join('')}<div class="t msnone" id="msNone" hidden>لا يوجد طالب بهذا الاسم</div></div>
      <div class="r"><button type="button" class="link" id="msClear">مسح الاختيار</button><button type="button" class="b" id="msDone" style="flex:none;min-height:40px;padding:0 26px">تم</button></div></div>
    <div class="wrap" id="msChips"></div>` : '<span class="t">أضف طلاباً أولاً من صفحة الطلاب</span>'}
    ${fld('عنوان الحصة', 'ftl', { val: e ? (e.title || autoName([...sel])) : '', ph: 'اسم الطالب أو عنوان الحصة' })}
    <label class="l" for="fl">مكان الحصة</label>
    <div class="r"><select class="i" id="fl"><option value="">بدون مكان</option>${locs.map(n => `<option ${e && n === e.location ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
      <button class="s" id="addLoc" type="button" style="min-height:44px" aria-label="إضافة مكان جديد">+</button></div>
    <div class="r"><div style="flex:1">${fld('التاريخ', 'fd', { type: 'date', val: e ? e.start.slice(0, 10) : ymd(S.day) })}</div>
      <div style="flex:1">${fld('البداية', 'ft', { type: 'time', val: e ? e.start.slice(11, 16) : `${pad(Math.min(23, now.getHours() + 1))}:00` })}</div></div>
    <label class="l" for="fdu">المدة</label>
    <div class="r"><select class="i" id="fdu">${DURS.map(v => `<option value="${v}" ${!custom && dur === v ? 'selected' : ''}>${v} دقيقة</option>`).join('')}<option value="custom" ${custom ? 'selected' : ''}>قيمة أخرى…</option></select>
      <input class="i" id="fduc" type="number" min="5" inputmode="numeric" placeholder="بالدقائق" aria-label="مدة الحصة بالدقائق" value="${custom ? dur : ''}" style="${custom ? '' : 'display:none'}"></div>
    <div class="l">التكرار</div>
    <div class="seg" id="rep"><button type="button" data-r="weekly" class="${(e ? e.repeat : 'weekly') === 'weekly' ? 'act' : ''}">متكرر أسبوعياً</button><button type="button" data-r="none" class="${e && e.repeat !== 'weekly' ? 'act' : ''}">مرة واحدة</button></div>
    <div id="repX" style="display:flex;flex-direction:column;gap:6px">
      <div class="l" style="margin:0">أيام التكرار</div>
      <div class="wrap" id="repDays">${WEEK.map(([n, nm]) => `<button type="button" class="ch ${repSel.has(n) ? 'sel' : ''}" data-d="${n}" aria-pressed="${repSel.has(n)}">${nm}</button>`).join('')}</div>
      <div class="t" id="repHint"></div>
      ${fld('ينتهي في (اختياري)', 'fu', { type: 'date', val: e ? e.repeat_until : '' })}
      ${e && e.repeat === 'weekly' ? '<div class="t">التعديل يُطبَّق على هذا الموعد وما بعده.</div>' : ''}</div>
    <div class="l">رابط الاجتماع</div>
    <div class="r"><button class="${savedHit ? 'b' : 's'}" id="lmSaved" type="button" style="flex:1;min-height:44px">رابط محفوظ</button><button class="s" id="lmNew" type="button" style="flex:1;min-height:44px;font-size:14px">إنشاء رابط جوجل</button></div>
    <div id="lmSelWrap" style="${savedHit ? '' : 'display:none'}"><label class="l" for="lmSel">اختر من روابطك المحفوظة</label>
      <select class="i" id="lmSel"><option value="">اختر رابطاً…</option>${links.map(l => `<option value="${esc(l.url)}" ${savedHit && savedHit.id === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>
    <input class="i" id="flk" dir="ltr" style="text-align:right" placeholder="الصق رابطاً أو اختر من الأعلى" value="${esc(e ? e.link : '')}" aria-label="رابط الاجتماع">
    <label class="l" for="fr">التنبيه قبل الموعد</label>${remSelect('fr', e ? e.reminder : S.settings.default_reminder)}
    <div class="err" id="err" role="alert"></div>
    <div style="flex:1"></div><button class="b" id="save">حفظ الحصة</button>${e ? (e.cancelled ? '<button class="s" id="rx">إعادة تفعيل الحصة</button>' : `<button class="s danger" id="cx">${e.repeat === 'weekly' ? 'إلغاء حصة هذا اليوم فقط' : 'إلغاء الحصة'}</button>`) : ''}${e ? '<button class="s danger" id="del">حذف الموعد</button>' : ''}
  </div>`,
  () => {
    let touched = !!(e0 && e0.title);
    $('ftl').oninput = () => { touched = true; };
    // students: multi-select dropdown with a name search (Arabic-friendly: أ/إ/آ, ى/ي, ة/ه and diacritics are ignored)
    const norm = t => String(t || '').toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim();
    const selected = new Set(sel);
    const picked = () => S.students.filter(s => selected.has(s.id)).map(s => s.id);
    const paintMs = () => {
      if (!$('msBtn')) return;
      const arr = S.students.filter(s => selected.has(s.id));
      $('msTxt').textContent = !arr.length ? 'اختر الطلاب' : arr.length <= 2 ? arr.map(s => s.name).join('، ') : `${arr[0].name}، ${arr[1].name} +${arr.length - 2}`;
      $('msTxt').className = arr.length ? '' : 't';
      $('msChips').innerHTML = arr.map(s => `<button type="button" class="ch sel" data-rm="${s.id}" aria-label="إزالة ${esc(s.name)}">${esc(s.name)} ✕</button>`).join('');
      $('msChips').querySelectorAll('[data-rm]').forEach(b => b.onclick = () => toggleStu(+b.dataset.rm, false));
    };
    const toggleStu = (id, on) => {
      if (on) selected.add(id); else selected.delete(id);
      const cb = $('msList').querySelector(`[data-sid="${id}"]`); if (cb) cb.checked = on;
      if (!touched) $('ftl').value = autoName(picked());
      paintMs();
    };
    const filterMs = () => {
      const toks = norm($('msQ').value).split(' ').filter(Boolean); let shown = 0;
      $('msList').querySelectorAll('.msr').forEach(r => { const n = norm(r.dataset.name), ok = toks.every(t => n.includes(t)); r.hidden = !ok; if (ok) shown++; });
      $('msNone').hidden = shown > 0;
    };
    if ($('msBtn')) {
      paintMs();
      $('msBtn').onclick = () => {
        const open = $('msPanel').hidden; $('msPanel').hidden = !open; $('msBtn').setAttribute('aria-expanded', open);
        if (open) { $('msQ').value = ''; filterMs(); setTimeout(() => { const q = $('msQ'); if (q) q.focus(); }, 0); }
      };
      $('msQ').oninput = filterMs;
      $('msList').onchange = ev => { const cb = ev.target.closest('[data-sid]'); if (cb) toggleStu(+cb.dataset.sid, cb.checked); };
      $('msClear').onclick = () => { [...selected].forEach(id => toggleStu(id, false)); };
      $('msDone').onclick = () => { $('msPanel').hidden = true; $('msBtn').setAttribute('aria-expanded', 'false'); };
    }
    $('fdu').onchange = () => { const c = $('fdu').value === 'custom'; $('fduc').style.display = c ? '' : 'none'; if (c) $('fduc').focus(); };
    const mode = on => { $('lmSelWrap').style.display = on === 's' ? '' : 'none'; $('lmSaved').className = on === 's' ? 'b' : 's'; $('lmNew').className = on === 'n' ? 'b' : 's'; $('lmSaved').style.cssText = 'flex:1;min-height:44px'; $('lmNew').style.cssText = 'flex:1;min-height:44px;font-size:14px'; };
    $('lmSaved').onclick = () => {
      if (!links.length) return toast('لم تحفظ أي رابط بعد. أضفه من الإعدادات.', 'warn');
      mode('s'); $('lmSel').focus();
    };
    $('lmSel').onchange = () => { if ($('lmSel').value) $('flk').value = $('lmSel').value; };
    $('lmNew').onclick = async () => {
      const b = $('lmNew'), txt = b.textContent; b.disabled = true; b.textContent = 'جارٍ الإنشاء…';
      try { const r = await api('/meet/new', 'POST'); $('flk').value = r.url; mode('n'); toast('تم إنشاء رابط اجتماع جوجل', 'ok'); }
      catch (x) { toast(x.message, 'warn'); }
      b.disabled = false; b.textContent = txt;
    };
    $('flk').oninput = () => { mode(''); $('lmSel').value = ''; };
    let rep = e0 ? e0.repeat : 'weekly', daysTouched = !!(e0 && e0.repeat === 'weekly' && e0.repeat_days && e0.repeat_days.length > 1);
    const days = new Set(repSel);
    const dateOf = () => ($('fd').value ? new Date($('fd').value + 'T00:00') : null);
    const paintRep = () => {
      $('rep').querySelectorAll('[data-r]').forEach(b => b.classList.toggle('act', b.dataset.r === rep));
      $('repX').style.display = rep === 'weekly' ? 'flex' : 'none';
      $('repDays').querySelectorAll('[data-d]').forEach(b => { const on = days.has(+b.dataset.d); b.classList.toggle('sel', on); b.setAttribute('aria-pressed', on); });
      const dd = dateOf(), names = WEEK.filter(([n]) => days.has(n)).map(([, nm]) => nm);
      if (!dd || !names.length) { $('repHint').textContent = names.length ? '' : 'اختر يوماً واحداً على الأقل'; return; }
      let first = new Date(dd); while (!days.has(first.getDay())) first = addDays(first, 1);   // the first lecture is on the first chosen day from the date
      $('repHint').textContent = `يتكرر كل ${names.join(' و')} في نفس الوقت` + (first.getTime() !== dd.getTime() ? ` · أول حصة: ${first.toLocaleDateString(L, { weekday: 'long', day: 'numeric', month: 'long' })}` : '');
    };
    $('rep').querySelectorAll('[data-r]').forEach(b => b.onclick = () => { rep = b.dataset.r; paintRep(); });
    $('repDays').querySelectorAll('[data-d]').forEach(b => b.onclick = () => {
      const n = +b.dataset.d; daysTouched = true;
      if (days.has(n)) { if (days.size > 1) days.delete(n); } else days.add(n);    // at least one day stays selected
      paintRep();
    });
    $('fd').onchange = () => { // until the teacher picks days himself, the repeat day simply follows the date
      const dd = dateOf(); if (dd && !daysTouched) { days.clear(); days.add(dd.getDay()); }
      paintRep();
    };
    paintRep();
    $('addLoc').onclick = async () => {
      const n = (prompt('اسم المكان الجديد') || '').trim(); if (!n) return;
      try { await api('/locations', 'POST', { name: n }); await loadLocations(); const o = document.createElement('option'); o.textContent = n; $('fl').appendChild(o); $('fl').value = n; }
      catch (x) { toast(x.message, 'warn'); }
    };
    $('save').onclick = () => {
      if (!$('fd').value || !$('ft').value) return err('اختر التاريخ والوقت');
      const dv = $('fdu').value === 'custom' ? +$('fduc').value : +$('fdu').value;
      if (!(dv >= 5)) return err('مدة الحصة 5 دقائق على الأقل');
      saveEvent({ kind: 'lecture', title: (sel.size === 1 && $('ftl').value.trim() === autoName([...sel])) ? '' : $('ftl').value.trim(), location: $('fl').value, start: `${$('fd').value}T${$('ft').value}`, duration: Math.floor(dv), link: $('flk').value.trim(), reminder: +$('fr').value, repeat: rep, repeat_until: rep === 'weekly' ? $('fu').value : '', repeat_days: rep === 'weekly' ? [...days] : [], student_ids: picked() });
    };
    if ($('del')) $('del').onclick = deleteEvent;
    const back = () => go('day', { view: 'day', day: new Date(e0.start) });
    if ($('cx')) $('cx').onclick = () => cancelOne(e0, true, back);
    if ($('rx')) $('rx').onclick = () => cancelOne(e0, false, back);
  }];
};
SCREENS.busy = async () => {
  const e = S.ev, now = new Date();
  const st = e ? new Date(e.start) : new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.min(22, now.getHours() + 1));
  const en = new Date(st.getTime() + (e ? e.duration : 60) * 60000);
  const t = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return [`${hdr(e ? 'تعديل وقت مشغول' : 'وقت مشغول', { back: 'day' })}
  <div class="sc">${fld('السبب', 'bt', { val: e ? e.title : '', ph: 'مثال: موعد طبيب' })}
    <div class="r"><div style="flex:1">${fld('التاريخ', 'bd', { type: 'date', val: e ? e.start.slice(0, 10) : ymd(S.day) })}</div>
      <div style="flex:1">${fld('من', 'bf', { type: 'time', val: t(st) })}</div><div style="flex:1">${fld('إلى', 'bto', { type: 'time', val: t(en) })}</div></div>
    <label class="l" for="br">التنبيه قبل الموعد</label>${remSelect('br', e ? e.reminder : S.settings.default_reminder)}
    <div class="c t">لن يظهر أي طالب في هذا الوقت، وسيُحجز في الجدول.</div>
    <div class="err" id="err" role="alert"></div>
    <div style="flex:1"></div><button class="b" id="save">حفظ</button>${e ? '<button class="s danger" id="del">حذف الموعد</button>' : ''}</div>`,
  () => {
    $('save').onclick = () => {
      const a = $('bf').value, b = $('bto').value;
      if (!$('bd').value || !a || !b) return err('اختر التاريخ والوقت');
      const mins = (+b.slice(0, 2) * 60 + +b.slice(3)) - (+a.slice(0, 2) * 60 + +a.slice(3));
      if (mins <= 0) return err('وقت النهاية يجب أن يكون بعد البداية');
      saveEvent({ kind: 'busy', title: $('bt').value.trim(), start: `${$('bd').value}T${a}`, duration: mins, link: '', reminder: +$('br').value, student_ids: [] });
    };
    if ($('del')) $('del').onclick = deleteEvent;
  }];
};

/* ---------- students ---------- */
const stCard = s => `<div class="c tap" data-sd="${s.id}"><div class="r"><b>${esc(s.name)}</b>${badge(s.status)}</div>
  <span class="t">${s.age ?? '-'} سنة · ${s.fee} ج.م · ${CALC[s.calc] || CALC.monthly} · ${TYPE[s.pay_type]} · القادم: ${nextText(s)}</span>
  ${s.lectures && s.lectures.length ? `<span class="t" style="color:var(--pri);font-weight:600">${esc(Sched.text(s.lectures))}</span>` : ''}</div>`;
function stList() {
  const list = S.students.filter(s => (S.filter === 'all' || s.status === S.filter) && s.name.includes(S.q.trim()));
  $('stList').innerHTML = !S.students.length
    ? `<div class="c empty"><b>لم تضف أي طالب بعد</b><span class="t">أضف طلابك لتبدأ بجدولة الحصص ومتابعة المدفوعات</span><button class="b" data-go="sform" style="margin-top:8px">+ إضافة أول طالب</button></div>`
    : list.map(stCard).join('') || '<div class="c t">لا توجد نتائج</div>';
  $('stList').querySelectorAll('[data-sd]').forEach(b => b.onclick = () => go('sdet', { cur: +b.dataset.sd }));
  $('stList').querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
}
SCREENS.students = async () => {
  await loadStudents();
  const F = [['all', 'الكل'], ['paid', 'تم الدفع'], ['due', 'مستحق الدفع'], ['late', 'متأخر']];
  return [`${hdr('الطلاب', { act: '<button class="ch" data-go="sform">+ إضافة</button>' })}
  <div class="sc"><input class="i" id="q" placeholder="ابحث باسم الطالب…" aria-label="بحث" value="${esc(S.q)}">
  <div class="wrap" id="fl">${F.map(([k, l]) => `<button class="ch ${S.filter === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}</div>
  <div id="stList" style="display:flex;flex-direction:column;gap:12px"></div></div>`,
  () => {
    $('q').oninput = () => { S.q = $('q').value; stList(); };
    $('fl').querySelectorAll('[data-f]').forEach(b => b.onclick = () => { S.filter = b.dataset.f; $('fl').querySelectorAll('.ch').forEach(x => x.classList.toggle('on', x === b)); stList(); });
    stList();
  }];
};
SCREENS.sdet = async () => {
  await loadStudents();
  const s = S.students.find(x => x.id === S.cur); if (!s) { S.screen = 'students'; return SCREENS.students(); }
  const pays = await api(`/students/${s.id}/payments`);
  const mlabel = ym => monthOf(ym).toLocaleDateString(L, { month: 'long', year: 'numeric' });
  const lessons = s.calc === 'lessons', dated = !lessons && !!s.cycle_start, f = x => dShort(new Date(x + 'T00:00'));
  const period = lessons ? `${s.fee} ج.م لكل ${s.lessons_per} حصص` : dated ? `${s.fee} ج.م شهرياً`
    : (s.pay_type === 'prepaid' ? `${s.fee} ج.م شهرياً · الفترة 1–5 من الشهر` : `${s.fee} ج.م شهرياً · الفترة آخر 5 أيام من الشهر`);
  const cur = lessons ? `الحصة ${s.lesson_count} من ${s.lessons_per}` : dated ? 'دورة ' + f(s.cycle_start) : mlabel(s.pay_month);
  const info = [s.qualification, s.address].filter(Boolean).map(esc).join(' · ');
  const legacy = s.parent_name || s.parent_phone;
  return [`${hdr(esc(s.name), { back: 'students' }).replace('<span></span></div>', '<button class="bk" id="edit">تعديل</button></div>')}
  <div class="sc"><div class="c"><div class="r"><span class="t">الحالة</span>${badge(s.status)}</div>
    <span class="t">${s.age ?? '-'} سنة · ${period} · ${CALC[s.calc] || CALC.monthly} · ${TYPE[s.pay_type]}</span>
    ${s.lectures && s.lectures.length ? `<span class="t" style="color:var(--pri);font-weight:600">${esc(Sched.text(s.lectures))}</span>` : ''}
    ${lessons ? `<b>الحصة ${s.lesson_count} من ${s.lessons_per}</b>` : dated ? `<span class="t">${s.status === 'late' ? 'متأخر عن' : s.status === 'due' ? 'آخر موعد' : 'الدفعة القادمة'}: ${s.status === 'late' ? f(s.cycle_start) : f(s.due_date)}</span>` : ''}</div>
  ${info || s.phone ? `<div class="c"><span class="t">بيانات الطالب</span>${info ? `<b>${info}</b>` : ''}${s.phone ? `<a class="link" dir="ltr" style="text-align:right" href="tel:${esc(s.phone)}">${esc(s.phone)}</a>` : ''}</div>` : ''}
  ${legacy ? `<div class="c"><span class="t">ولي الأمر</span><b>${esc(s.parent_name) || '-'}</b>${s.parent_phone ? `<a class="link" dir="ltr" style="text-align:right" href="tel:${esc(s.parent_phone)}">${esc(s.parent_phone)}</a>` : ''}</div>` : ''}
  ${s.notes ? `<div class="c"><span class="t">ملاحظات</span>${esc(s.notes)}</div>` : ''}
  <div class="l">سجل المدفوعات</div>
  ${s.status !== 'paid' ? `<div class="c"><div class="r"><span>${cur}</span>${badge(s.status)}</div></div>` : ''}
  ${pays.map(p => `<div class="c"><div class="r"><span>${p.lessons ? `دفعة ${p.lessons} حصص` : (dated || /^\d{4}-\d{2}$/.test(p.month) ? mlabel(p.month) : '')} · ${dShort(new Date(p.paid_date + 'T00:00'))}</span><span class="bd g">تم الدفع</span></div></div>`).join('')}
  <div style="flex:1"></div>
  ${s.status !== 'paid' ? '<button class="b" id="pay">تسجيل دفعة</button>' : ''}<button class="s danger" id="del">حذف الطالب</button></div>`,
  () => {
    $('edit').onclick = () => go('sform', { edit: s });
    if ($('pay')) $('pay').onclick = async () => {
      const body = lessons ? (s.pay_type === 'prepaid' ? `سيتم تسجيل دفعة ${s.name} بقيمة ${s.fee} ج.م وتغيير الحالة إلى تم الدفع حتى نهاية الدورة الحالية.`
          : `سيتم تسجيل دفعة ${s.name} بقيمة ${s.fee} ج.م وخصم ${s.lessons_per} حصص من العداد (الحصة ${s.lesson_count}) وبدء دورة جديدة.`)
        : `سيتم تسجيل دفعة ${s.name} بقيمة ${s.fee} ج.م وتغيير الحالة إلى تم الدفع.`;
      if (!await confirmDlg('تأكيد تسجيل الدفعة', body)) return;
      try { await api(`/students/${s.id}/pay`, 'POST', { amount: s.fee }); toast('تم تسجيل الدفعة', 'ok'); checkNotifs(); render(); } catch (x) { toast(x.message, 'warn'); }
    };
    $('del').onclick = async () => {
      if (!await confirmDlg('حذف الطالب', `سيتم حذف ${s.name} وسجل مدفوعاته نهائياً ولا يمكن التراجع.`)) return;
      await api('/students/' + s.id, 'DELETE'); toast('تم حذف الطالب'); go('students');
    };
  }];
};
SCREENS.sform = async () => {
  const s = S.edit || {};
  const isOld = s.id && !s.anchor_kind && s.calc !== 'lessons'; // saved before payment dates existed
  return [`${hdr(S.edit ? 'تعديل طالب' : 'طالب جديد', { back: S.edit ? 'sdet' : 'students' })}
  <div class="sc">${fld('الاسم', 'sn', { val: s.name })}${fld('السن', 'sa', { type: 'number', val: s.age, min: 1 })}
  ${fld('المؤهل', 'sq', { val: s.qualification })}${fld('العنوان', 'sad', { val: s.address })}
  ${fld('رقم الموبايل', 'sph', { val: s.phone, dir: 1, type: 'tel' })}
  ${fld('المبلغ (ج.م)', 'sf', { type: 'number', val: s.fee ?? '', min: 0 })}
  <div class="l">طريقة الحساب</div>
  <div class="r"><button type="button" class="b" id="cm" style="flex:1;min-height:44px">شهري</button><button type="button" class="s" id="cl" style="flex:1;min-height:44px">عدد حصص</button></div>
  <div class="l">نوع الدفع</div>
  <div class="r"><button type="button" class="b" id="tp" style="flex:1;min-height:44px">مقدم</button><button type="button" class="s" id="tq" style="flex:1;min-height:44px">مؤخر</button></div>
  <div id="mBox" style="display:flex;flex-direction:column;gap:6px">
    <div class="l">يُحسب موعد الدفع من</div>
    <div class="r"><button type="button" class="b" id="k2" style="flex:1;min-height:44px">تاريخ أول حصة</button><button type="button" class="s" id="k1" style="flex:1;min-height:44px">تاريخ آخر دفعة</button></div>
    ${fld('التاريخ (مطلوب)', 'sdt', { type: 'date', val: s.anchor_date || (isOld ? (s.start_date || s.created_at) : '') })}
    <div class="t" id="mHint"></div></div>
  <div id="lBox" style="display:none;flex-direction:column;gap:6px">
    ${fld('عدد الحصص في الدورة', 'slp', { type: 'number', val: s.lessons_per ?? 8, min: 1 })}
    ${fld('رقم الحصة الحالية / الأخيرة', 'slc', { type: 'number', val: s.lesson_count ?? 0, min: 0 })}
    <div class="t">مثال: 3 من 8. يزيد العداد تلقائياً مع كل حصة تنتهي في الجدول.</div>
    <div class="t" id="lHint"></div></div>
  <div class="l">الحصص المتكررة</div>
  <div id="sLec" style="display:flex;flex-direction:column;gap:8px">${s.id ? '<span class="t">جاري التحميل…</span>' : '<div class="c t">احفظ الطالب أولاً ثم عدّل الحصص من هنا.</div>'}</div>
  ${fld('ملاحظات (اختياري)', 'sno', { val: s.notes, area: 1 })}
  <div class="err" id="err" role="alert"></div><div style="flex:1"></div><button class="b" id="save">حفظ الطالب</button></div>`,
  () => {
    let calc = s.calc || 'monthly', type = s.pay_type || 'prepaid', kind = s.anchor_kind || 'first_lesson';
    const st = (id, on) => { $(id).className = on ? 'b' : 's'; $(id).style.cssText = 'flex:1;min-height:44px'; };
    const paint = () => {
      st('cm', calc === 'monthly'); st('cl', calc === 'lessons'); st('tp', type === 'prepaid'); st('tq', type === 'postpaid'); st('k2', kind === 'first_lesson'); st('k1', kind === 'last_payment');
      $('mBox').style.display = calc === 'monthly' ? 'flex' : 'none'; $('lBox').style.display = calc === 'lessons' ? 'flex' : 'none';
      $('lHint').textContent = type === 'prepaid'
        ? 'مقدم: العداد من 0 إلى 2 «مستحق الدفع»، وأكثر من 2 «متأخر». عند وصول العداد إلى عدد حصص الدورة يعود إلى 0 وتبدأ دورة جديدة. بعد تسجيل الدفعة تصبح الحالة «تم الدفع» فوراً.'
        : 'مؤخر: أقل من عدد الحصص المتفق عليه «غير مستحق الدفع»، عند الوصول إليه «مستحق الدفع»، وأكثر منه «متأخر». بعد تسجيل الدفعة تصبح الحالة «تم الدفع» فوراً.';
      $('mHint').textContent = kind === 'last_payment' ? 'الدفعة القادمة بعد شهر من تاريخ آخر دفعة، وتتكرر كل شهر.' : 'تبدأ دورة الدفع الأولى من تاريخ أول حصة، وتتكرر كل شهر.';
    };
    paint();
    [['cm', () => calc = 'monthly'], ['cl', () => calc = 'lessons'], ['tp', () => type = 'prepaid'], ['tq', () => type = 'postpaid'], ['k2', () => kind = 'first_lesson'], ['k1', () => kind = 'last_payment']]
      .forEach(([id, fn]) => $(id).onclick = () => { fn(); paint(); });
    const collect = () => {
      const body = { name: $('sn').value.trim(), age: $('sa').value ? +$('sa').value : null, qualification: $('sq').value.trim(), address: $('sad').value.trim(), phone: $('sph').value.trim(),
        fee: +$('sf').value || 0, calc, pay_type: type, notes: $('sno').value.trim() };
      if (calc === 'monthly') { if (!$('sdt').value) { err('حدد تاريخ ' + (kind === 'last_payment' ? 'آخر دفعة' : 'أول حصة')); return null; } Object.assign(body, { anchor_kind: kind, anchor_date: $('sdt').value }); }
      else Object.assign(body, { lessons_per: +$('slp').value || 8, lesson_count: +$('slc').value || 0 });
      return body;
    };
    $('save').onclick = async () => {
      const body = collect(); if (!body) return;
      try {
        await api(S.edit ? '/students/' + S.edit.id : '/students', S.edit ? 'PUT' : 'POST', body);
        toast('تم حفظ الطالب', 'ok'); S.edit ? go('sdet', { cur: S.edit.id }) : go('students');
      } catch (x) { err(x.message); }
    };
    if (S.edit) api(`/students/${S.edit.id}/lectures`).then(ls => {
      // open the lecture screen; the form is saved first so nothing typed here is lost
      const open = async (ev) => {
        const body = collect(); if (!body) return;
        try { await api('/students/' + S.edit.id, 'PUT', body); } catch (x) { return err(x.message); }
        S.edit = { ...S.edit, ...body };
        go('lecture', { ev, fromStudent: true, preStudent: S.edit.id });
      };
      $('sLec').innerHTML = (ls.length ? ls.map(l => `<div class="c"><div class="r"><span class="t" style="color:var(--pri);font-weight:600;flex:1">${esc(Sched.text([{ days: l.repeat_days && l.repeat_days.length ? l.repeat_days : [new Date(l.start.slice(0, 10) + 'T00:00').getDay()], time: l.start.slice(11, 16), group: l.group }]))}</span>
        <button type="button" class="ch" data-le="${l.id}">تعديل</button></div>${l.title ? `<span class="t">${esc(l.title)}</span>` : ''}</div>`).join('')
        : '<div class="c t">لا توجد حصص متكررة لهذا الطالب.</div>') + '<button type="button" class="s" id="addLec" style="min-height:44px">+ حصة جديدة لهذا الطالب</button>';
      $('sLec').querySelectorAll('[data-le]').forEach(b => b.onclick = () => open(ls.find(x => x.id === +b.dataset.le)));
      $('addLec').onclick = () => open(null);
    }).catch(x => { $('sLec').innerHTML = `<div class="c t">${esc(x.message)}</div>`; });
  }];
};

/* ---------- payments ---------- */
SCREENS.pay = async () => {
  S.payMonth = S.payMonth || ymKey(new Date());          // the month whose financial summary is shown
  const [sm] = await Promise.all([api('/payments/summary?month=' + S.payMonth), loadStudents()]);
  const curM = ymKey(new Date()), remCls = sm.remaining > 0 ? (S.payMonth < curM ? 'rd' : 'o') : 'g';   // red = unpaid amount of a month that is over
  const c = k => S.students.filter(s => s.status === k).length;
  const need = S.students.filter(s => s.status === 'late' || s.status === 'due').sort((a, b) => (a.status === 'late' ? 0 : 1) - (b.status === 'late' ? 0 : 1));
  return [`${hdr('المدفوعات')}<div class="sc">
  <div class="r"><div class="c" style="flex:1"><span class="t">إجمالي الطلاب</span><b style="font-size:24px">${S.students.length}</b></div><div class="c g" style="flex:1"><span class="t">تم الدفع</span><b style="font-size:24px">${c('paid')}</b></div></div>
  <div class="r"><div class="c o" style="flex:1"><span class="t">مستحق الدفع</span><b style="font-size:24px">${c('due')}</b></div><div class="c rd" style="flex:1"><span class="t">متأخر</span><b style="font-size:24px">${c('late')}</b></div></div>
  <div class="mb"><button class="mbb" id="mPrev" aria-label="الشهر السابق">‹</button>
    <div class="mc"><b>${monthOf(S.payMonth).toLocaleDateString(L, { month: 'long', year: 'numeric' })}</b>${S.payMonth === curM ? '<span class="t">الشهر الحالي</span>' : '<button class="link" id="mNow">العودة للشهر الحالي</button>'}</div>
    <button class="mbb" id="mNext" aria-label="الشهر التالي">›</button></div>
  <div class="fin">
    <div class="c"><span class="t">المبلغ المتوقع</span><b>${money(sm.expected)}</b><span class="t">ج.م · ${sm.students} طالب</span></div>
    <div class="c g"><span class="t">المبلغ المُحصل</span><b>${money(sm.collected)}</b><span class="t">ج.م</span></div>
    <div class="c ${remCls}"><span class="t">المبلغ المتبقي</span><b>${money(sm.remaining)}</b><span class="t">ج.م</span></div></div>
  <span class="t" style="font-size:12px;text-align:center">تُحسب كل دفعة في الشهر الذي يحين فيه موعد استحقاقها حسب دورة كل طالب · طلاب «عدد الحصص» حسب شهر الدفع</span>
  <div class="l">يحتاجون متابعة</div>
  ${need.length ? need.map(s => `<div class="c tap" data-sd="${s.id}"><div class="r"><b>${esc(s.name)}</b>${badge(s.status)}</div><span class="t">${s.fee} ج.م · ${TYPE[s.pay_type]} · ${nextText(s)}</span></div>`).join('') : '<div class="c t">لا توجد مدفوعات مستحقة 👍</div>'}</div>`,
  () => {
    app.querySelectorAll('[data-sd]').forEach(b => b.onclick = () => go('sdet', { cur: +b.dataset.sd }));
    $('mPrev').onclick = () => { S.payMonth = shiftMonth(S.payMonth, -1); render(); };
    $('mNext').onclick = () => { S.payMonth = shiftMonth(S.payMonth, 1); render(); };
    if ($('mNow')) $('mNow').onclick = () => { S.payMonth = ymKey(new Date()); render(); };
  }];
};
// coming back to the app: statuses (and so the amounts) may have changed while it was in the background
document.addEventListener('visibilitychange', () => { if (!document.hidden && (S.screen === 'pay' || S.screen === 'home')) render(); });

/* ---------- settings ---------- */
SCREENS.settings = async () => [`${hdr('الإعدادات')}<div class="sc">
  <div class="c"><b>أ. ${esc(S.me.name)}</b><span class="t">${esc(S.me.subject || '')} ${S.me.subject ? '·' : ''} <span dir="ltr">${esc(S.me.google ? S.me.email : S.me.username)}</span></span></div>
  ${[['notif', 'الإشعارات'], ['link', 'روابط الاجتماعات المحفوظة'], ['loc', 'خيارات العنوان'], ['backup', 'النسخ الاحتياطي (Google Drive)'], ['profile', 'الملف الشخصي']].concat(S.me.google ? [] : [['account', 'الحساب (اسم المستخدم وكلمة المرور)']])
    .map(([k, l]) => `<button class="c tap" data-go="${k}" style="text-align:start;font:inherit;color:inherit"><div class="r"><b>${l}</b><span>›</span></div></button>`).join('')}
  <div style="flex:1"></div><button class="s danger" id="out">تسجيل الخروج</button></div>`,
  () => $('out').onclick = async () => { if (await confirmDlg('تسجيل الخروج', 'هل تريد تسجيل الخروج من حسابك؟')) logout(); }];

SCREENS.notif = async () => {
  const LN = NATIVE.LocalNotifications;
  const permTxt = LN ? ({ granted: 'مفعّلة', denied: 'محظورة من إعدادات الجهاز', prompt: 'غير مفعّلة', 'prompt-with-rationale': 'غير مفعّلة' })[(await LN.checkPermissions().catch(() => ({}))).display] || 'غير مفعّلة'
    : 'Notification' in window ? ({ granted: 'مفعّلة', denied: 'محظورة من إعدادات المتصفح', default: 'غير مفعّلة' })[Notification.permission] : 'غير مدعومة';
  const MN = NATIVE.MuallimiNative;
  const rs = MN && MN.reminderStatus ? await MN.reminderStatus().catch(() => null) : null; // exact alarms are needed for "Now – الآن" to arrive on time
  return [`${hdr('الإشعارات', { back: 'settings' })}<div class="sc">
  <div class="c"><b>التذكير قبل الحصة</b><span class="t">التنبيه الافتراضي للمواعيد الجديدة. يظهر الوقت المتبقي (مثل «الاجتماع بعد 30 دقيقة») ويتحدّث تلقائياً، وعند بداية الموعد تظهر «Now – الآن».</span>${remSelect('rem', S.settings.default_reminder)}</div>
  <div class="c"><b>${LN ? 'إشعارات الجهاز' : 'إشعارات المتصفح'}</b><span class="t" id="perm">${permTxt}</span>
    <button class="s" id="askPerm" style="margin-top:6px">تفعيل الإشعارات</button></div>
  ${rs && rs.exact === false ? `<div class="c"><b>التنبيه في الوقت بالضبط</b><span class="t">لكي يصل تنبيه «الآن» في لحظة بدء الموعد بالضبط، اسمح للتطبيق بـ «التنبيهات والتذكيرات» من إعدادات الجهاز. بدون ذلك قد تتأخر التنبيهات بضع دقائق.</span>
    <button class="s" id="exactPerm" style="margin-top:6px">فتح الإعداد</button></div>` : ''}
  <div class="c t">يتم تنبيهك تلقائياً بالطلاب المتأخرين في الدفع وبالحصة القادمة قبل موعدها.</div>
  <div style="flex:1"></div><button class="b" id="save">حفظ</button></div>`,
  () => {
    if ($('exactPerm')) $('exactPerm').onclick = () => MN.openExactAlarmSettings().catch(() => {});
    $('askPerm').onclick = async () => { if (LN) { await LN.requestPermissions(); scheduleReminders(); render(); } else if ('Notification' in window) { await Notification.requestPermission(); render(); } };
    $('save').onclick = async () => { S.settings.default_reminder = +$('rem').value; await api('/settings', 'PUT', S.settings); toast('تم الحفظ', 'ok'); };
  }];
};
// add / edit dialog for a fixed meeting link; submit(values) resolves '' on success or an error text that is shown inside the dialog
function linkDlg(l, submit) {
  return new Promise(res => {
    const m = document.createElement('div'); m.className = 'm';
    m.innerHTML = `<div class="c" role="dialog" aria-modal="true"><b style="font-size:18px">${l ? 'تعديل الرابط' : 'إضافة رابط'}</b>
      <label class="l" for="ldn">اسم الرابط</label><input class="i" id="ldn" maxlength="60" placeholder="مثال: رابط الصف الأول" value="${esc(l && l.name)}">
      <label class="l" for="ldu">الرابط</label><input class="i" id="ldu" dir="ltr" style="text-align:right" placeholder="https://..." value="${esc(l && l.url)}">
      <div class="err" id="lde" role="alert"></div>
      <div class="r"><button class="b" id="dok" style="flex:1">حفظ</button><button class="s" id="dno" style="flex:1">إلغاء</button></div></div>`;
    app.appendChild(m); m.querySelector('#ldn').focus();
    m.querySelector('#dno').onclick = () => { m.remove(); res(false); };
    m.querySelector('#dok').onclick = async () => {
      const e = await submit({ name: m.querySelector('#ldn').value, url: m.querySelector('#ldu').value });
      if (e) m.querySelector('#lde').textContent = e; else { m.remove(); res(true); }
    };
  });
}
const tryApi = async (...a) => { try { await api(...a); return ''; } catch (x) { return x.message; } };
SCREENS.link = async () => {
  const links = await api('/links');
  return [`${hdr('روابط الاجتماعات', { back: 'settings' })}<div class="sc">
  ${links.length ? links.map(l => `<div class="c"><div class="r"><b>${esc(l.name)}</b><span class="r" style="gap:4px">
      <button class="link" data-le="${l.id}" aria-label="تعديل ${esc(l.name)}">✎ تعديل</button><button class="link" data-ld="${l.id}" style="color:#991B1B" aria-label="حذف ${esc(l.name)}">✕ حذف</button></span></div>
    <span class="t" dir="ltr" style="text-align:right;word-break:break-all">${esc(l.url)}</span></div>`).join('') : '<div class="c empty"><b>لا توجد روابط محفوظة</b><span class="t">أضف روابط اجتماعاتك الثابتة (لكل رابط اسم) لتختارها بسرعة عند إضافة حصة.</span></div>'}
  <div class="c t">تظهر هذه الروابط في نموذج الحصة عند الضغط على «روابطي المحفوظة».</div>
  <div style="flex:1"></div><button class="b" id="addLink">+ إضافة رابط</button></div>`,
  () => {
    $('addLink').onclick = async () => { if (await linkDlg(null, v => tryApi('/links', 'POST', v))) { toast('تمت إضافة الرابط', 'ok'); render(); } };
    app.querySelectorAll('[data-le]').forEach(b => b.onclick = async () => {
      const l = links.find(x => x.id === +b.dataset.le);
      if (await linkDlg(l, v => tryApi('/links/' + l.id, 'PUT', v))) { toast('تم تعديل الرابط', 'ok'); render(); }
    });
    app.querySelectorAll('[data-ld]').forEach(b => b.onclick = async () => {
      const l = links.find(x => x.id === +b.dataset.ld);
      if (!await confirmDlg('حذف الرابط', `سيتم حذف "${l.name}" من الروابط المحفوظة. الحصص التي استخدمته لا تتأثر.`)) return;
      try { await api('/links/' + l.id, 'DELETE'); toast('تم حذف الرابط'); render(); } catch (x) { toast(x.message, 'warn'); }
    });
  }];
};
SCREENS.loc = async () => {
  await loadLocations();
  return [`${hdr('خيارات العنوان', { back: 'settings' })}<div class="sc">
  <div class="wrap">${S.locations.map(l => `<span class="ch">${esc(l.name)} <button class="link" data-le="${l.id}" style="padding:0 4px" aria-label="تعديل ${esc(l.name)}">✎</button><button class="link" data-l="${l.id}" style="color:#991B1B;padding:0 4px" aria-label="حذف ${esc(l.name)}">✕</button></span>`).join('') || '<span class="t">لا توجد خيارات</span>'}</div>
  ${fld('إضافة خيار جديد', 'ln', { ph: 'مثال: اسم مدينة' })}<button class="b" id="add">إضافة</button></div>`,
  () => {
    $('add').onclick = async () => { const n = $('ln').value.trim(); if (!n) return; try { await api('/locations', 'POST', { name: n }); toast('تمت الإضافة', 'ok'); render(); } catch (x) { toast(x.message, 'warn'); } };
    app.querySelectorAll('[data-le]').forEach(b => b.onclick = async () => {
      const cur = S.locations.find(l => l.id === +b.dataset.le), n = (prompt('تعديل اسم العنوان', cur.name) || '').trim(); if (!n || n === cur.name) return;
      try { await api('/locations/' + cur.id, 'PUT', { name: n }); toast('تم التعديل', 'ok'); render(); } catch (x) { toast(x.message, 'warn'); }
    });
    app.querySelectorAll('[data-l]').forEach(b => b.onclick = async () => { if (await confirmDlg('حذف الخيار', 'المواعيد القديمة لن تتأثر.')) { await api('/locations/' + b.dataset.l, 'DELETE'); render(); } });
  }];
};
SCREENS.profile = async () => [`${hdr('الملف الشخصي', { back: 'settings' })}<div class="sc">
  ${fld('الاسم الكامل', 'pn', { val: S.me.name })}${fld('المادة', 'ps', { val: S.me.subject })}${fld('رقم الهاتف', 'pp', { val: S.me.phone, dir: 1 })}
  <div class="err" id="err" role="alert"></div><div style="flex:1"></div><button class="b" id="save">حفظ</button></div>`,
  () => $('save').onclick = async () => {
    try { await api('/profile', 'PUT', { name: $('pn').value, subject: $('ps').value, phone: $('pp').value }); await loadMe(); toast('تم الحفظ', 'ok'); go('settings'); } catch (x) { err(x.message); }
  }];
SCREENS.account = async () => [`${hdr('الحساب', { back: 'settings' })}<div class="sc">
  ${fld('اسم المستخدم', 'au', { val: S.me.username, dir: 1 })}${fld('كلمة المرور الحالية', 'ac', { type: 'password', dir: 1 })}
  ${fld('كلمة المرور الجديدة (اتركها فارغة بدون تغيير)', 'an', { type: 'password', dir: 1 })}
  <div class="err" id="err" role="alert"></div><div style="flex:1"></div><button class="b" id="save">حفظ بيانات الحساب</button></div>`,
  () => $('save').onclick = async () => {
    try { await api('/account', 'PUT', { username: $('au').value.trim(), current_password: $('ac').value, new_password: $('an').value }); await loadMe(); toast('تم تحديث بيانات الحساب', 'ok'); go('settings'); } catch (x) { err(x.message); }
  }];
SCREENS.backup = async () => {
  const back = { back: 'settings' };
  if (!S.me.google) return [`${hdr('النسخ الاحتياطي', back)}<div class="sc"><div class="c">يتطلب النسخ الاحتياطي تسجيل الدخول بحساب Google. سجّل الخروج ثم ادخل بحساب Google.</div></div>`];
  const st = await api('/backup/status');
  let remote; try { remote = await api('/backup/remote'); } catch (x) { remote = { exists: false, error: x.message }; }
  const fmt = iso => iso ? new Date(iso).toLocaleString(L, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  const ready = st.can_backup && st.has_key;
  return [`${hdr('النسخ الاحتياطي', back)}<div class="sc">
  <div class="c"><span class="t">الحساب</span><b dir="ltr" style="text-align:right">${esc(S.me.email)}</b>
    <span class="t">آخر نسخة من هذا الجهاز: ${fmt(st.last_backup)}</span>
    <span class="t">النسخة على Google Drive: ${remote.exists ? fmt(remote.modified) : 'لا توجد'}</span></div>
  <div class="c"><b>كلمة سر النسخة الاحتياطية</b>
    <span class="t">${st.has_key ? 'مفعّلة: تُشفَّر النسخة قبل رفعها إلى Google Drive، ولا يمكن فتحها أو استعادتها بدون كلمة السر.' : 'مطلوبة: تُشفَّر بها النسخة قبل رفعها إلى Google Drive.'}</span>
    <span class="t" style="color:#991B1B">احتفظ بها في مكان آمن. إذا نسيتها لا يمكن استعادة النسخة.</span>
    <button class="s" id="setkey" style="margin-top:6px">${st.has_key ? 'تغيير كلمة السر' : 'تعيين كلمة السر'}</button></div>
  ${!st.can_backup ? '<div class="c rd">لا يوجد تصريح من Google. سجّل الخروج ثم ادخل بحساب Google مرة أخرى.</div>' : ''}
  ${st.error ? `<div class="c rd">آخر خطأ: ${esc(st.error)}</div>` : ''}
  ${remote.error && st.can_backup ? `<div class="c rd">${esc(remote.error)}</div>` : ''}
  <label class="c" style="flex-direction:row;align-items:center;justify-content:space-between;gap:12px"><span><b>نسخ احتياطي تلقائي يومياً</b><br><span class="t">يتم كل ليلة بعد الساعة ${st.hour}:00 ويحدّث نفس الملف</span></span>
    <input type="checkbox" id="auto" ${st.auto_backup ? 'checked' : ''} ${ready ? '' : 'disabled'} style="width:24px;height:24px"></label>
  <div style="flex:1"></div>
  <button class="b" id="now" ${ready ? '' : 'disabled'}>نسخ احتياطي الآن</button>
  <button class="s" id="restore" ${remote.exists ? '' : 'disabled'}>استعادة من Google Drive</button></div>`,
  () => {
    $('setkey').onclick = async () => {
      const pw = await passwordDlg(st.has_key ? 'تغيير كلمة السر' : 'تعيين كلمة السر', st.has_key
        ? 'النسخ القادمة تُشفَّر بالكلمة الجديدة. النسخة الحالية على Drive تبقى بكلمة السر القديمة حتى تُستبدل بنسخة جديدة.'
        : 'ستُستخدم لتشفير النسخة قبل رفعها وتُطلب عند الاستعادة. 8 أحرف على الأقل.', { confirm: true });
      if (pw === null) return;
      try { await api('/backup/key', 'PUT', { password: pw }); toast('تم حفظ كلمة السر', 'ok'); render(); } catch (x) { toast(x.message, 'warn'); }
    };
    $('auto').onchange = async () => { try { await api('/backup/settings', 'PUT', { auto_backup: $('auto').checked }); toast($('auto').checked ? 'تم تفعيل النسخ التلقائي' : 'تم إيقاف النسخ التلقائي', 'ok'); } catch (x) { $('auto').checked = false; toast(x.message, 'warn'); } };
    $('now').onclick = async () => { $('now').disabled = true; $('now').textContent = 'جارٍ الحفظ…'; try { await api('/backup/now', 'POST'); toast('تم حفظ النسخة المشفّرة على Google Drive', 'ok'); } catch (x) { toast(x.message, 'warn'); } render(); };
    $('restore').onclick = async () => {
      if (!await confirmDlg('استعادة النسخة', 'سيتم استبدال الطلاب والمواعيد والمدفوعات الحالية بما في النسخة. لا يمكن التراجع.')) return;
      const pw = await restorePassword(); if (pw === null) return;
      try { await api('/backup/restore', 'POST', { password: pw }); await loadMe(); S.settings = await api('/settings'); toast('تمت الاستعادة', 'ok'); go('home'); } catch (x) { toast(x.message, 'warn'); }
    };
  }];
};
SCREENS.setup = async () => [`${hdr('إعداد الملف الشخصي')}<div class="sc">
  ${fld('الاسم الكامل', 'pn', { val: S.me.name })}${fld('المادة', 'ps', { val: S.me.subject })}${fld('رقم الهاتف', 'pp', { val: S.me.phone, dir: 1 })}
  ${fld('رابط اجتماع ثابت (اختياري)', 'lk', { val: '', dir: 1, ph: 'https://...' })}
  <div class="t">يمكنك إضافة روابط أخرى بأسماء مختلفة لاحقاً من الإعدادات.</div>
  <div class="err" id="err" role="alert"></div><div style="flex:1"></div><button class="b" id="save">حفظ والانتقال للرئيسية</button></div>`,
  () => $('save').onclick = async () => {
    try {
      await api('/profile', 'PUT', { name: $('pn').value, subject: $('ps').value, phone: $('pp').value });
      const u = $('lk').value.trim();
      if (u && !(await api('/links')).length) await api('/links', 'POST', { name: 'رابط الاجتماع', url: u });
      localStorage.removeItem('setup'); await loadMe(); go('home');
    } catch (x) { err(x.message); }
  }];

/* ---------- notifications (poll every 30s) ---------- */
const shownEv = new Map(); let lastLate = -1, lastDue = -1;
async function checkNotifs() {
  let n; try { n = await api('/notifications'); } catch { return; }
  S.late = n.late.length;
  const dot = $('payDot'); if (dot) dot.textContent = S.late || '';
  // late-payment alert (in-app pill + device notification): once per calendar day, however often the app is opened
  const today = new Date().toLocaleDateString('en-CA'); let seen = ''; try { seen = localStorage.getItem('lateAlertDay') || ''; } catch { /* ignore */ }
  if (n.late.length > 0 && seen !== today) {
    try { localStorage.setItem('lateAlertDay', today); } catch { /* ignore */ }
    const m = `لديك ${n.late.length} طالب متأخر في الدفع`; toast(m, 'warn'); browserNotify('تنبيه الدفع', m);
  }
  lastLate = n.late.length;
  if (n.due.length > lastDue && lastDue >= 0) { const m = `لديك ${n.due.length} طالب مستحق للدفع`; toast(m, 'warn'); browserNotify('تنبيه الدفع', m); }
  lastDue = n.due.length;
  n.upcoming.forEach(e => { // live countdown: a new message replaces the previous one of the same meeting at every step, "Now – الآن" at the start
    const key = e.id + '|' + e.start, step = stepOf(e.minutes, e.reminder);
    if (shownEv.get(key) === step) return; shownEv.set(key, step);
    const who = e.kind === 'busy' ? (e.title || 'وقت مشغول') : (e.students.map(s => s.name).join('، ') || e.title || 'حصة');
    const m = `${meetingIn(e.minutes)} · ${who}`; toast(m, e.minutes <= 0 ? 'ok' : '', key);
    if (!NATIVE.MuallimiNative) browserNotify('موعد قادم', m); // on Android the native reminder already shows the device notification
  });
}
document.addEventListener('click', () => {
  const LN = NATIVE.LocalNotifications;
  if (LN) LN.checkPermissions().then(p => { if (p.display === 'prompt' || p.display === 'prompt-with-rationale') LN.requestPermissions().then(scheduleReminders); }).catch(() => {});
  else if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
}, { once: true });

/* ---------- Android back button ---------- */
const BACK = { lecture: 'day', busy: 'day', sdet: 'students', notif: 'settings', link: 'settings', loc: 'settings', profile: 'settings', account: 'settings', backup: 'settings' };
if (NATIVE.App) NATIVE.App.addListener('backButton', () => {
  const m = app.querySelector('.m'); if (m) { const b = m.querySelector('#dno,[data-i="x"]'); if (b) b.click(); else m.remove(); return; }
  const to = S.screen === 'sform' ? (S.edit ? 'sdet' : 'students') : BACK[S.screen] || (['setup', 'home'].includes(S.screen) ? null : 'home');
  if (to) go(to); else NATIVE.App.exitApp();
});

/* ---------- init ---------- */
async function loadMe() { S.me = await api('/me'); localStorage.setItem('name', S.me.name); }
(async () => {
  [S.settings] = await Promise.all([api('/settings'), loadMe()]);
  const offer = localStorage.getItem('restore_offer');
  if (offer) { // new device / fresh install: a Drive backup exists
    localStorage.removeItem('restore_offer');
    if (await confirmDlg('نسخة احتياطية موجودة', `وجدنا نسخة على Google Drive بتاريخ ${new Date(offer).toLocaleString(L, { dateStyle: 'medium', timeStyle: 'short' })}. هل تريد استعادتها؟`)) {
      const pw = await restorePassword();
      try { if (pw === null) throw new Error('تم إلغاء الاستعادة'); await api('/backup/restore', 'POST', { password: pw }); localStorage.removeItem('setup'); S.screen = 'home'; await loadMe(); S.settings = await api('/settings'); toast('تمت استعادة النسخة', 'ok'); }
      catch (x) { toast(x.message, 'warn'); }
    }
  }
  render(); checkNotifs(); setInterval(checkNotifs, 30000);
  scheduleReminders(); LocalAPI.autoBackupIfDue(); setInterval(() => LocalAPI.autoBackupIfDue(), 30 * 60000);
})();
