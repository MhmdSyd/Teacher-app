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

const STATUS = { paid: ['تم الدفع', 'g'], due: ['حان وقت الدفع', 'o'], late: ['متأخر', 'rd'], not_due: ['بانتظار الدفع', 'gr'] };
const TYPE = { prepaid: 'مسبق الدفع', postpaid: 'آجل الدفع' };
const badge = st => `<span class="bd ${STATUS[st][1]}">${STATUS[st][0]}</span>`;

const S = {
  screen: localStorage.getItem('setup') ? 'setup' : 'home', day: new Date(), view: 'day',
  students: [], locations: [], settings: { default_reminder: 15, permanent_link: '' }, me: {},
  events: [], ev: null, edit: null, cur: null, filter: 'all', q: '', late: 0
};

/* ---------- helpers ---------- */
function logout() { ['token', 'name', 'setup', 'restore_offer'].forEach(k => localStorage.removeItem(k)); location.href = 'index.html'; }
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
function toast(msg, type = '') {
  const t = document.createElement('div'); t.className = 'toast ' + type; t.textContent = msg;
  $('toasts').appendChild(t); setTimeout(() => t.remove(), 5000);
}
const browserNotify = (t, b) => {
  const LN = NATIVE.LocalNotifications;
  if (LN) LN.schedule({ notifications: [{ id: 900000 + Math.floor(Math.random() * 90000), title: t, body: b, schedule: { at: new Date(Date.now() + 500) } }] }).catch(() => {});
  else if ('Notification' in window && Notification.permission === 'granted') new Notification(t, { body: b });
};
// schedules the reminders of the next 14 days as real device notifications (they fire even when the app is closed)
let remTimer = null;
function scheduleReminders() {
  const LN = NATIVE.LocalNotifications; if (!LN) return;
  clearTimeout(remTimer);
  remTimer = setTimeout(async () => {
    try {
      const now = new Date(), evs = await LocalAPI.call(`/events?from=${ymd(now)}&to=${ymd(addDays(now, 14))}`);
      const list = [];
      for (const e of evs) {
        if (!(e.reminder > 0)) continue;
        const at = new Date(new Date(e.start).getTime() - e.reminder * 60000);
        if (at <= now) continue;
        const who = e.kind === 'busy' ? (e.title || 'وقت مشغول') : (e.students.map(s => s.name).join('، ') || e.title || 'محاضرة');
        list.push({ id: 1 + list.length, title: 'موعد قادم', body: `موعدك القادم بعد ${e.reminder} دقيقة: ${who}`, schedule: { at, allowWhileIdle: true } });
        if (list.length >= 60) break;
      }
      const pend = await LN.getPending();
      const old = (pend.notifications || []).filter(n => n.id < 900000);
      if (old.length) await LN.cancel({ notifications: old.map(n => ({ id: n.id })) });
      if (list.length) await LN.schedule({ notifications: list });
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
const remSelect = (id, val) => `<select class="i" id="${id}">${[[0, 'بدون'], [5, '5 دقائق'], [10, '10 دقائق'], [15, '15 دقيقة'], [30, '30 دقيقة']]
  .map(([v, t]) => `<option value="${v}" ${+val === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
const evTitle = e => e.kind === 'busy' ? 'وقت مشغول: ' + (e.title || '') : (e.title || 'محاضرة');
const evWho = e => e.kind === 'busy' ? 'شخصي' : (e.students.map(s => s.name).join('، ') || '—');
const evKind = e => e.kind === 'busy' ? 'مشغول' : (e.students.length > 1 ? 'مجموعة' : 'فردي');
const evCard = e => `<div class="c tap" data-ev="${e.id}" style="border-right:6px solid ${e.kind === 'busy' ? '#8AA09D' : '#0F766E'}">
  <div class="r"><b>${esc(evTitle(e))}</b><span class="t">${tm(new Date(e.start))}</span></div>
  <span class="t">${esc(evWho(e))} · ${e.duration} د · ${evKind(e)}${e.repeat === 'weekly' ? ' · ↻ أسبوعي' : ''}</span>
  ${e.link ? `<a class="link" href="${esc(e.link)}" target="_blank" rel="noopener">فتح رابط الاجتماع</a>` : ''}</div>`;
const newLink = () => 'https://meet.jit.si/' + Array.from(crypto.getRandomValues(new Uint8Array(12)), b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');

function nextText(s) {
  const now = new Date(), cur = now.toLocaleDateString(L, { month: 'long' });
  const nxt = new Date(now.getFullYear(), now.getMonth() + 1, 1).toLocaleDateString(L, { month: 'long' });
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  if (s.status === 'late') return 'عن شهر ' + monthOf(s.pay_month).toLocaleDateString(L, { month: 'long' });
  if (s.pay_type === 'prepaid') return s.status === 'due' ? `حتى 5 ${cur}` : `1 ${nxt}`;
  return s.status === 'due' ? `حتى ${last} ${cur}` : s.status === 'paid' ? `25 ${nxt}` : `25 ${cur}`;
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
  if (screen === 'sform' && !('edit' in p)) p.edit = null;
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
  app.querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
  app.querySelectorAll('[data-ev]').forEach(b => b.onclick = ev => {
    if (ev.target.closest('a')) return;
    const e = S.events.find(x => x.id === +b.dataset.ev); go(e.kind === 'busy' ? 'busy' : 'lecture', { ev: e });
  });
  if (out[1]) out[1]();
}
const err = m => { const e = $('err'); if (e) e.textContent = m; };

const SCREENS = {};

/* ---------- home ---------- */
SCREENS.home = async () => {
  const t0 = new Date();
  const [evs] = await Promise.all([api(`/events?from=${ymd(t0)}&to=${ymd(addDays(t0, 1))}`), loadStudents()]);
  S.events = evs;
  const now = Date.now(), lectures = evs.filter(e => e.kind === 'lecture');
  const next = lectures.find(e => new Date(e.start).getTime() + e.duration * 60000 >= now);
  const need = S.students.filter(s => s.status === 'due' || s.status === 'late').length;
  return [`${hdr('مرحباً أ. ' + esc((S.me.name || localStorage.getItem('name') || '')), { act: `<span class="t" style="color:#CDEBE7">${dLong(t0)}</span>` })}
  <div class="sc">
    <div class="r"><div class="c" style="flex:1"><span class="t">محاضرات اليوم</span><b style="font-size:26px">${lectures.length}</b></div>
      <div class="c tap" style="flex:1" data-go="pay"><span class="t">طلاب بحاجة للدفع</span><b style="font-size:26px;color:${need ? '#991B1B' : 'inherit'}">${need}</b></div></div>
    <div class="l">المحاضرة القادمة</div>
    ${next ? `<div class="c" style="border-right:6px solid #0F766E"><b>${esc(evTitle(next))}</b>
      <span class="t">${tm(new Date(next.start))} · ${next.duration} دقيقة · ${esc(evWho(next))}</span>
      ${next.link ? `<a class="b" style="min-height:40px;margin-top:6px" href="${esc(next.link)}" target="_blank" rel="noopener">فتح رابط الاجتماع</a>` : ''}</div>`
      : '<div class="c t">لا توجد محاضرات قادمة اليوم</div>'}
    <div class="r"><button class="s" style="flex:1" data-go="lecture">+ محاضرة</button><button class="s" style="flex:1" data-go="busy">+ وقت مشغول</button></div>
  </div>`];
};

/* ---------- schedule ---------- */
SCREENS.day = async () => {
  const wk = S.view === 'week', from = wk ? weekStart(S.day) : day0(S.day), to = addDays(from, wk ? 7 : 1);
  const evs = S.events = await api(`/events?from=${ymd(from)}&to=${ymd(to)}`);
  const label = wk ? `${dShort(from)} - ${dShort(addDays(to, -1))}` : dLong(from);
  let body;
  if (!wk) {
    body = evs.length ? evs.map(evCard).join('') : `<div class="c empty"><b>لا توجد محاضرات في هذا اليوم</b><span class="t">ابدأ بجدولة محاضرة جديدة لطلابك</span><button class="b" data-go="lecture" style="margin-top:8px">+ إضافة محاضرة</button></div>`;
  } else {
    body = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(from, i), k = ymd(d), list = evs.filter(e => e.start.startsWith(k));
      return `<div class="c tap" data-day="${k}"><div class="r"><b>${d.toLocaleDateString(L, { weekday: 'long' })} ${dShort(d)}</b><span class="t">${list.length} مواعيد</span></div>
        <span class="t">${list.map(e => tm(new Date(e.start))).join(' · ') || 'يوم فارغ'}</span></div>`;
    }).join('');
  }
  return [`${hdr('الجدول', { act: `<span class="r" style="gap:6px"><button class="ch ${wk ? 'ghost' : ''}" data-v="day">يومي</button><button class="ch ${wk ? '' : 'ghost'}" data-v="week">أسبوعي</button></span>` })}
  <div class="sc"><div class="r"><button class="ch" id="prev">السابق ›</button><b>${label}</b><button class="ch" id="next">‹ التالي</button></div>
  <div class="r"><button class="link" id="today">اليوم</button><button class="link" data-go="lecture">+ محاضرة</button><button class="link" data-go="busy">+ وقت مشغول</button></div>${body}</div>`,
  () => {
    app.querySelectorAll('[data-v]').forEach(b => b.onclick = () => { S.view = b.dataset.v; render(); });
    const step = wk ? 7 : 1;
    $('prev').onclick = () => { S.day = addDays(S.day, -step); render(); };
    $('next').onclick = () => { S.day = addDays(S.day, step); render(); };
    $('today').onclick = () => { S.day = new Date(); render(); };
    app.querySelectorAll('[data-day]').forEach(b => b.onclick = () => { S.day = new Date(b.dataset.day + 'T00:00'); S.view = 'day'; render(); });
  }];
};

/* ---------- lecture / busy forms ---------- */
async function saveEvent(body) {
  try {
    await api(S.ev ? `/events/${S.ev.id}?occ=${S.ev.occ}` : '/events', S.ev ? 'PUT' : 'POST', body);
    toast('تم الحفظ', 'ok'); go('day', { view: 'day', day: new Date(body.start.slice(0, 10) + 'T00:00') });
  } catch (x) { err(x.message); }
}
async function deleteEvent() {
  let scope = 'all';
  if (S.ev.repeat === 'weekly') {
    scope = await choiceDlg('حذف موعد متكرر', 'ماذا تريد أن تحذف؟', [['هذا الموعد فقط', 'one', 's danger'], ['كل المواعيد المتكررة', 'all', 'b']]);
    if (!scope) return;
  } else if (!await confirmDlg('حذف الموعد', 'سيتم حذف هذا الموعد نهائياً.')) return;
  await api(`/events/${S.ev.id}?occ=${S.ev.occ}&scope=${scope}`, 'DELETE'); toast('تم الحذف'); go('day');
}
SCREENS.lecture = async () => {
  await Promise.all([loadStudents(), loadLocations()]);
  const e = S.ev, now = new Date();
  const sel = new Set(e ? e.students.map(s => s.id) : []);
  const names = S.locations.map(l => l.name); if (e && e.title && !names.includes(e.title)) names.push(e.title);
  const cur = e ? e.title : '';
  const e0 = e;
  return [`${hdr(e ? 'تعديل محاضرة' : 'محاضرة جديدة', { back: 'day' })}
  <div class="sc">
    <label class="l" for="fl">العنوان</label>
    <div class="r"><select class="i" id="fl"><option value="">بدون عنوان</option>${names.map(n => `<option ${n === cur ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
      <button class="s" id="addLoc" type="button" style="min-height:44px" aria-label="إضافة خيار عنوان">+</button></div>
    <div class="l">الطلاب (فردي أو مجموعة)</div>
    <div class="wrap" id="chips">${S.students.length ? S.students.map(s => `<button type="button" class="ch ${sel.has(s.id) ? 'sel' : ''}" data-sid="${s.id}" aria-pressed="${sel.has(s.id)}">${esc(s.name)}</button>`).join('') : '<span class="t">أضف طلاباً أولاً من صفحة الطلاب</span>'}</div>
    <div class="r"><div style="flex:1">${fld('التاريخ', 'fd', { type: 'date', val: e ? e.start.slice(0, 10) : ymd(S.day) })}</div>
      <div style="flex:1">${fld('البداية', 'ft', { type: 'time', val: e ? e.start.slice(11, 16) : `${pad(Math.min(23, now.getHours() + 1))}:00` })}</div>
      <div style="flex:1">${fld('المدة (د)', 'fdu', { type: 'number', val: e ? e.duration : 60, min: 5 })}</div></div>
    <div class="l">التكرار</div>
    <div class="seg" id="rep"><button type="button" data-r="weekly" class="${(e ? e.repeat : 'weekly') === 'weekly' ? 'act' : ''}">متكرر أسبوعياً</button><button type="button" data-r="none" class="${e && e.repeat !== 'weekly' ? 'act' : ''}">مرة واحدة</button></div>
    <div id="repX" style="display:flex;flex-direction:column;gap:6px"><div class="t" id="repHint"></div>
      ${fld('ينتهي في (اختياري)', 'fu', { type: 'date', val: e ? e.repeat_until : '' })}
      ${e && e.repeat === 'weekly' ? '<div class="t">التعديل يُطبَّق على هذا الموعد وما بعده.</div>' : ''}</div>
    <div class="l">رابط الاجتماع</div>
    <div class="r"><button class="s" id="lmSaved" type="button" style="flex:1;min-height:44px">رابط محفوظ</button><button class="s" id="lmNew" type="button" style="flex:1;min-height:44px">إنشاء رابط جديد</button></div>
    <input class="i" id="flk" dir="ltr" style="text-align:right" placeholder="الصق رابطاً أو اختر من الأعلى" value="${esc(e ? e.link : '')}" aria-label="رابط الاجتماع">
    <label class="l" for="fr">التنبيه قبل الموعد</label>${remSelect('fr', e ? e.reminder : S.settings.default_reminder)}
    <div class="err" id="err" role="alert"></div>
    <div style="flex:1"></div><button class="b" id="save">حفظ المحاضرة</button>${e ? '<button class="s danger" id="del">حذف الموعد</button>' : ''}
  </div>`,
  () => {
    $('chips').querySelectorAll('[data-sid]').forEach(b => b.onclick = () => { b.classList.toggle('sel'); b.setAttribute('aria-pressed', b.classList.contains('sel')); });
    const mode = on => { $('lmSaved').className = on === 's' ? 'b' : 's'; $('lmNew').className = on === 'n' ? 'b' : 's'; ['lmSaved', 'lmNew'].forEach(i => $(i).style.cssText = 'flex:1;min-height:44px'); };
    $('lmSaved').onclick = () => { if (!S.settings.permanent_link) toast('لم تحفظ رابطاً بعد. أضفه من الإعدادات.', 'warn'); $('flk').value = S.settings.permanent_link || ''; mode('s'); };
    $('lmNew').onclick = () => { $('flk').value = newLink(); mode('n'); };
    $('flk').oninput = () => mode('');
    let rep = e0 ? e0.repeat : 'weekly';
    const paintRep = () => {
      $('rep').querySelectorAll('[data-r]').forEach(b => b.classList.toggle('act', b.dataset.r === rep));
      $('repX').style.display = rep === 'weekly' ? 'flex' : 'none';
      const dd = $('fd').value ? new Date($('fd').value + 'T00:00') : null;
      $('repHint').textContent = dd ? `يتكرر كل ${dd.toLocaleDateString(L, { weekday: 'long' })} في نفس الوقت` : '';
    };
    $('rep').querySelectorAll('[data-r]').forEach(b => b.onclick = () => { rep = b.dataset.r; paintRep(); });
    $('fd').onchange = paintRep; paintRep();
    $('addLoc').onclick = async () => {
      const n = (prompt('اسم الخيار الجديد') || '').trim(); if (!n) return;
      try { await api('/locations', 'POST', { name: n }); await loadLocations(); const o = document.createElement('option'); o.textContent = n; $('fl').appendChild(o); $('fl').value = n; }
      catch (x) { toast(x.message, 'warn'); }
    };
    $('save').onclick = () => {
      if (!$('fd').value || !$('ft').value) return err('اختر التاريخ والوقت');
      saveEvent({ kind: 'lecture', title: $('fl').value, start: `${$('fd').value}T${$('ft').value}`, duration: +$('fdu').value || 60, link: $('flk').value.trim(), reminder: +$('fr').value, repeat: rep, repeat_until: rep === 'weekly' ? $('fu').value : '', student_ids: [...$('chips').querySelectorAll('.sel')].map(b => +b.dataset.sid) });
    };
    if ($('del')) $('del').onclick = deleteEvent;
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
  <span class="t">${s.age ?? '-'} سنة · ${s.fee} ج.م · ${TYPE[s.pay_type]} · القادم: ${nextText(s)}</span></div>`;
function stList() {
  const list = S.students.filter(s => (S.filter === 'all' || s.status === S.filter) && s.name.includes(S.q.trim()));
  $('stList').innerHTML = !S.students.length
    ? `<div class="c empty"><b>لم تضف أي طالب بعد</b><span class="t">أضف طلابك لتبدأ بجدولة المحاضرات ومتابعة المدفوعات</span><button class="b" data-go="sform" style="margin-top:8px">+ إضافة أول طالب</button></div>`
    : list.map(stCard).join('') || '<div class="c t">لا توجد نتائج</div>';
  $('stList').querySelectorAll('[data-sd]').forEach(b => b.onclick = () => go('sdet', { cur: +b.dataset.sd }));
  $('stList').querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
}
SCREENS.students = async () => {
  await loadStudents();
  const F = [['all', 'الكل'], ['paid', 'تم الدفع'], ['due', 'حان وقت الدفع'], ['late', 'متأخر']];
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
  const period = s.pay_type === 'prepaid' ? 'الفترة 1–5 من الشهر' : 'الفترة 25–آخر الشهر';
  return [`${hdr(esc(s.name), { back: 'students' }).replace('<span></span></div>', '<button class="bk" id="edit">تعديل</button></div>')}
  <div class="sc"><div class="c"><div class="r"><span class="t">الحالة</span>${badge(s.status)}</div>
    <span class="t">${s.age ?? '-'} سنة · ${s.fee} ج.م شهرياً · ${TYPE[s.pay_type]} · ${period}</span></div>
  ${s.parent_name || s.parent_phone ? `<div class="c"><span class="t">ولي الأمر</span><b>${esc(s.parent_name) || '-'}</b>${s.parent_phone ? `<a class="link" dir="ltr" style="text-align:right" href="tel:${esc(s.parent_phone)}">${esc(s.parent_phone)}</a>` : ''}</div>` : ''}
  ${s.notes ? `<div class="c"><span class="t">ملاحظات</span>${esc(s.notes)}</div>` : ''}
  <div class="l">سجل المدفوعات</div>
  ${s.status !== 'paid' ? `<div class="c"><div class="r"><span>${mlabel(s.pay_month)}</span>${badge(s.status)}</div></div>` : ''}
  ${pays.map(p => `<div class="c"><div class="r"><span>${mlabel(p.month)} · ${dShort(new Date(p.paid_date + 'T00:00'))}</span><span class="bd g">تم الدفع</span></div></div>`).join('')}
  <div style="flex:1"></div>
  ${s.status !== 'paid' ? '<button class="b" id="pay">تسجيل دفعة</button>' : ''}<button class="s danger" id="del">حذف الطالب</button></div>`,
  () => {
    $('edit').onclick = () => go('sform', { edit: s });
    if ($('pay')) $('pay').onclick = async () => {
      if (!await confirmDlg('تأكيد تسجيل الدفعة', `سيتم تسجيل دفعة ${s.name} بقيمة ${s.fee} ج.م وتغيير الحالة إلى تم الدفع.`)) return;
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
  return [`${hdr(S.edit ? 'تعديل طالب' : 'طالب جديد', { back: S.edit ? 'sdet' : 'students' })}
  <div class="sc">${fld('الاسم', 'sn', { val: s.name })}${fld('العمر', 'sa', { type: 'number', val: s.age, min: 1 })}
  ${fld('المبلغ الشهري (ج.م)', 'sf', { type: 'number', val: s.fee ?? '', min: 0 })}
  <div class="l">نوع الدفع</div>
  <div class="r"><button type="button" class="b" id="tp" style="flex:1;min-height:44px">مسبق الدفع (1–5)</button><button type="button" class="s" id="tq" style="flex:1;min-height:44px">آجل الدفع (25–آخر الشهر)</button></div>
  ${fld('اسم ولي الأمر (اختياري)', 'sp', { val: s.parent_name })}${fld('رقم ولي الأمر (اختياري)', 'sph', { val: s.parent_phone, dir: 1 })}
  ${fld('تاريخ البدء (اختياري)', 'ss', { type: 'date', val: s.start_date })}${fld('ملاحظات (اختياري)', 'sno', { val: s.notes, area: 1 })}
  <div class="err" id="err" role="alert"></div><div style="flex:1"></div><button class="b" id="save">حفظ الطالب</button></div>`,
  () => {
    let type = s.pay_type || 'prepaid';
    const paint = () => { $('tp').className = type === 'prepaid' ? 'b' : 's'; $('tq').className = type === 'postpaid' ? 'b' : 's'; ['tp', 'tq'].forEach(i => $(i).style.cssText = 'flex:1;min-height:44px'); };
    paint(); $('tp').onclick = () => { type = 'prepaid'; paint(); }; $('tq').onclick = () => { type = 'postpaid'; paint(); };
    $('save').onclick = async () => {
      const body = { name: $('sn').value.trim(), age: $('sa').value ? +$('sa').value : null, pay_type: type, fee: +$('sf').value || 0, parent_name: $('sp').value.trim(), parent_phone: $('sph').value.trim(), start_date: $('ss').value, notes: $('sno').value.trim() };
      try {
        await api(S.edit ? '/students/' + S.edit.id : '/students', S.edit ? 'PUT' : 'POST', body);
        toast('تم حفظ الطالب', 'ok'); S.edit ? go('sdet', { cur: S.edit.id }) : go('students');
      } catch (x) { err(x.message); }
    };
  }];
};

/* ---------- payments ---------- */
SCREENS.pay = async () => {
  await loadStudents();
  const c = k => S.students.filter(s => s.status === k).length;
  const need = S.students.filter(s => s.status === 'late' || s.status === 'due').sort((a, b) => (a.status === 'late' ? 0 : 1) - (b.status === 'late' ? 0 : 1));
  return [`${hdr('المدفوعات')}<div class="sc">
  <div class="r"><div class="c" style="flex:1"><span class="t">إجمالي الطلاب</span><b style="font-size:24px">${S.students.length}</b></div><div class="c g" style="flex:1"><span class="t">تم الدفع</span><b style="font-size:24px">${c('paid')}</b></div></div>
  <div class="r"><div class="c o" style="flex:1"><span class="t">حان وقت الدفع</span><b style="font-size:24px">${c('due')}</b></div><div class="c rd" style="flex:1"><span class="t">متأخر</span><b style="font-size:24px">${c('late')}</b></div></div>
  <div class="l">يحتاجون متابعة</div>
  ${need.length ? need.map(s => `<div class="c tap" data-sd="${s.id}"><div class="r"><b>${esc(s.name)}</b>${badge(s.status)}</div><span class="t">${s.fee} ج.م · ${TYPE[s.pay_type]} · ${nextText(s)}</span></div>`).join('') : '<div class="c t">لا توجد مدفوعات مستحقة 👍</div>'}</div>`,
  () => app.querySelectorAll('[data-sd]').forEach(b => b.onclick = () => go('sdet', { cur: +b.dataset.sd }))];
};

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
  return [`${hdr('الإشعارات', { back: 'settings' })}<div class="sc">
  <div class="c"><b>التذكير قبل المحاضرة</b><span class="t">التنبيه الافتراضي للمواعيد الجديدة</span>${remSelect('rem', S.settings.default_reminder)}</div>
  <div class="c"><b>${LN ? 'إشعارات الجهاز' : 'إشعارات المتصفح'}</b><span class="t" id="perm">${permTxt}</span>
    <button class="s" id="askPerm" style="margin-top:6px">تفعيل الإشعارات</button></div>
  <div class="c t">يتم تنبيهك تلقائياً بالطلاب المتأخرين في الدفع وبالمحاضرة القادمة قبل موعدها.</div>
  <div style="flex:1"></div><button class="b" id="save">حفظ</button></div>`,
  () => {
    $('askPerm').onclick = async () => { if (LN) { await LN.requestPermissions(); scheduleReminders(); render(); } else if ('Notification' in window) { await Notification.requestPermission(); render(); } };
    $('save').onclick = async () => { S.settings.default_reminder = +$('rem').value; await api('/settings', 'PUT', S.settings); toast('تم الحفظ', 'ok'); };
  }];
};
SCREENS.link = async () => [`${hdr('روابط الاجتماعات', { back: 'settings' })}<div class="sc">
  ${fld('رابط الاجتماع الثابت', 'lk', { val: S.settings.permanent_link, dir: 1, ph: 'https://...' })}
  <div class="c t">يمكنك استخدامه في أي محاضرة بزر «رابط محفوظ»، أو إنشاء رابط جديد لمحاضرة بعينها.</div>
  <div style="flex:1"></div><button class="b" id="save">حفظ</button></div>`,
  () => $('save').onclick = async () => { S.settings.permanent_link = $('lk').value.trim(); await api('/settings', 'PUT', S.settings); toast('تم الحفظ', 'ok'); }];
SCREENS.loc = async () => {
  await loadLocations();
  return [`${hdr('خيارات العنوان', { back: 'settings' })}<div class="sc">
  <div class="wrap">${S.locations.map(l => `<span class="ch">${esc(l.name)} <button class="link" data-l="${l.id}" style="color:#991B1B;padding:0 4px" aria-label="حذف ${esc(l.name)}">✕</button></span>`).join('') || '<span class="t">لا توجد خيارات</span>'}</div>
  ${fld('إضافة خيار جديد', 'ln', { ph: 'مثال: اسم مدينة' })}<button class="b" id="add">إضافة</button></div>`,
  () => {
    $('add').onclick = async () => { const n = $('ln').value.trim(); if (!n) return; try { await api('/locations', 'POST', { name: n }); toast('تمت الإضافة', 'ok'); render(); } catch (x) { toast(x.message, 'warn'); } };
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
  return [`${hdr('النسخ الاحتياطي', back)}<div class="sc">
  <div class="c"><span class="t">الحساب</span><b dir="ltr" style="text-align:right">${esc(S.me.email)}</b>
    <span class="t">آخر نسخة من هذا الجهاز: ${fmt(st.last_backup)}</span>
    <span class="t">النسخة على Google Drive: ${remote.exists ? fmt(remote.modified) : 'لا توجد'}</span></div>
  ${!st.can_backup ? '<div class="c rd">لا يوجد تصريح دائم من Google. سجّل الخروج ثم ادخل بحساب Google مرة أخرى.</div>' : ''}
  ${st.error ? `<div class="c rd">آخر خطأ: ${esc(st.error)}</div>` : ''}
  ${remote.error && st.can_backup ? `<div class="c rd">${esc(remote.error)}</div>` : ''}
  <label class="c" style="flex-direction:row;align-items:center;justify-content:space-between;gap:12px"><span><b>نسخ احتياطي تلقائي يومياً</b><br><span class="t">يتم كل ليلة بعد الساعة ${st.hour}:00 ويحدّث نفس الملف</span></span>
    <input type="checkbox" id="auto" ${st.auto_backup ? 'checked' : ''} ${st.can_backup ? '' : 'disabled'} style="width:24px;height:24px"></label>
  <div style="flex:1"></div>
  <button class="b" id="now" ${st.can_backup ? '' : 'disabled'}>نسخ احتياطي الآن</button>
  <button class="s" id="restore" ${remote.exists ? '' : 'disabled'}>استعادة من Google Drive</button></div>`,
  () => {
    $('auto').onchange = async () => { try { await api('/backup/settings', 'PUT', { auto_backup: $('auto').checked }); toast($('auto').checked ? 'تم تفعيل النسخ التلقائي' : 'تم إيقاف النسخ التلقائي', 'ok'); } catch (x) { toast(x.message, 'warn'); } };
    $('now').onclick = async () => { $('now').disabled = true; $('now').textContent = 'جارٍ الحفظ…'; try { await api('/backup/now', 'POST'); toast('تم حفظ النسخة على Google Drive', 'ok'); } catch (x) { toast(x.message, 'warn'); } render(); };
    $('restore').onclick = async () => {
      if (!await confirmDlg('استعادة النسخة', 'سيتم استبدال الطلاب والمواعيد والمدفوعات الحالية بما في النسخة. لا يمكن التراجع.')) return;
      try { await api('/backup/restore', 'POST'); await loadMe(); S.settings = await api('/settings'); toast('تمت الاستعادة', 'ok'); go('home'); } catch (x) { toast(x.message, 'warn'); }
    };
  }];
};
SCREENS.setup = async () => [`${hdr('إعداد الملف الشخصي')}<div class="sc">
  ${fld('الاسم الكامل', 'pn', { val: S.me.name })}${fld('المادة', 'ps', { val: S.me.subject })}${fld('رقم الهاتف', 'pp', { val: S.me.phone, dir: 1 })}
  ${fld('رابط اجتماع افتراضي (اختياري)', 'lk', { val: S.settings.permanent_link, dir: 1, ph: 'https://...' })}
  <div class="err" id="err" role="alert"></div><div style="flex:1"></div><button class="b" id="save">حفظ والانتقال للرئيسية</button></div>`,
  () => $('save').onclick = async () => {
    try {
      await api('/profile', 'PUT', { name: $('pn').value, subject: $('ps').value, phone: $('pp').value });
      S.settings.permanent_link = $('lk').value.trim(); await api('/settings', 'PUT', S.settings);
      localStorage.removeItem('setup'); await loadMe(); go('home');
    } catch (x) { err(x.message); }
  }];

/* ---------- notifications (poll every 30s) ---------- */
const shownEv = new Set(); let lastLate = -1;
async function checkNotifs() {
  let n; try { n = await api('/notifications'); } catch { return; }
  S.late = n.late.length;
  const dot = $('payDot'); if (dot) dot.textContent = S.late || '';
  if (n.late.length > lastLate && n.late.length > 0) { const m = `لديك ${n.late.length} طالب متأخر في الدفع`; toast(m, 'warn'); browserNotify('تنبيه الدفع', m); }
  lastLate = n.late.length;
  n.upcoming.forEach(e => {
    const key = e.id + e.start; if (shownEv.has(key)) return; shownEv.add(key);
    const who = e.kind === 'busy' ? (e.title || 'وقت مشغول') : (e.students.map(s => s.name).join('، ') || e.title || 'محاضرة');
    const m = `موعدك القادم بعد ${e.minutes} دقيقة: ${who}`; toast(m); if (!NATIVE.LocalNotifications) browserNotify('موعد قادم', m); // on Android the scheduled device notification already fires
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
      try { await api('/backup/restore', 'POST'); localStorage.removeItem('setup'); S.screen = 'home'; await loadMe(); S.settings = await api('/settings'); toast('تمت استعادة النسخة', 'ok'); }
      catch (x) { toast(x.message, 'warn'); }
    }
  }
  render(); checkNotifs(); setInterval(checkNotifs, 30000);
  scheduleReminders(); LocalAPI.autoBackupIfDue(); setInterval(() => LocalAPI.autoBackupIfDue(), 30 * 60000);
})();
