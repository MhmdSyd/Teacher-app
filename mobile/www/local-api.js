/* مُعلّمي - الخادم المحلي داخل التطبيق
 * نقل مباشر لمنطق backend/*.py (FastAPI + SQLite) إلى JavaScript يعمل على الجهاز.
 * لا يحتاج أي خادم أو رابط عام. البيانات تُحفظ في تخزين التطبيق، والنسخ الاحتياطي إلى Google Drive
 * يتم عبر الإضافة الأصلية (MuallimiNative) في الأندرويد.
 */
(() => {
  'use strict';
  const KEY = 'muallimi_db_v1';
  const BACKUP_HOUR = 2;
  const DEFAULT_LOCATIONS = ['اونلاين', 'بركة السبع', 'طنبشا'];
  const native = () => (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.MuallimiNative) || null;

  class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
  const fail = (status, msg) => { throw new ApiError(status, msg); };

  /* ---------- storage (replaces SQLite) ---------- */
  const TABLES = ['teachers', 'students', 'payments', 'events', 'event_students', 'event_exceptions', 'locations', 'settings'];
  const fresh = () => { const d = { seq: {}, meta: {} }; TABLES.forEach(t => d[t] = []); return d; };
  let DB;
  try { DB = JSON.parse(localStorage.getItem(KEY)) || fresh(); } catch { DB = fresh(); }
  TABLES.forEach(t => DB[t] = DB[t] || []); DB.seq = DB.seq || {}; DB.meta = DB.meta || {};

  let snapTimer = null;
  function save() {
    localStorage.setItem(KEY, JSON.stringify(DB));
    clearTimeout(snapTimer); snapTimer = setTimeout(pushSnapshot, 2000);
  }
  const nextId = t => (DB.seq[t] = (DB.seq[t] || 0) + 1);
  // snapshot of the auto-backup teacher, so the background worker can upload without the app being open
  function pushSnapshot() {
    const n = native(), tid = DB.meta.auto_tid;
    if (!n || !tid || !DB.teachers.find(t => t.id === tid && t.auto_backup)) return;
    n.saveSnapshot({ json: JSON.stringify(exportData(tid)) }).catch(() => {});
  }

  /* ---------- date helpers (local time, same as Python naive datetimes) ---------- */
  const pad = n => String(n).padStart(2, '0');
  const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const isoMin = d => `${isoDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const day0 = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const ym = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const dayDiff = (a, b) => Math.round((Date.UTC(a.getFullYear(), a.getMonth(), a.getDate()) - Date.UTC(b.getFullYear(), b.getMonth(), b.getDate())) / 864e5);
  function parseDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
    if (!m) throw new Error('bad date');
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    if (d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) throw new Error('bad date');
    return d;
  }
  function parseDT(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2})?)?$/.exec(String(s));
    if (!m) throw new Error('bad datetime');
    const d = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
    if (d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) throw new Error('bad datetime');
    return d;
  }

  /* ---------- auth (auth.py) ---------- */
  const hex = u8 => Array.from(u8, b => b.toString(16).padStart(2, '0')).join('');
  const randHex = n => hex(crypto.getRandomValues(new Uint8Array(n)));
  async function hashPw(pw, saltHex) {
    const salt = Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16)));
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
    return hex(new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, key, 256)));
  }
  function seedLocations(tid) {
    DEFAULT_LOCATIONS.forEach(n => { if (!DB.locations.some(l => l.teacher_id === tid && l.name === n)) DB.locations.push({ id: nextId('locations'), teacher_id: tid, name: n }); });
  }
  async function createTeacher(username, password, name) {
    if (DB.teachers.some(t => t.username === username)) throw new Error('UNIQUE');
    const salt = randHex(16);
    const t = { id: nextId('teachers'), username, password_hash: await hashPw(password, salt), salt, name: name || username,
      subject: '', phone: '', email: '', google_sub: '', drive_ok: 0, auto_backup: 0, last_backup: '', backup_error: '' };
    DB.teachers.push(t);
    DB.settings.push({ teacher_id: t.id, default_reminder: 15, permanent_link: '' });
    seedLocations(t.id); save();
    return t.id;
  }
  const newSession = tid => String(tid);
  function current(ctx) {
    const t = DB.teachers.find(x => String(x.id) === String(ctx.token));
    if (!t) fail(401, 'الجلسة منتهية، سجّل الدخول مرة أخرى');
    return t;
  }
  const meOut = t => ({ id: t.id, username: t.username, name: t.name, subject: t.subject, phone: t.phone, email: t.email, google: t.google_sub ? 1 : 0 });

  async function signup(d) {
    const u = (d.username || '').trim();
    if (u.length < 3 || (d.password || '').length < 4) fail(400, 'اسم المستخدم 3 أحرف على الأقل وكلمة المرور 4 أحرف على الأقل');
    let tid;
    try { tid = await createTeacher(u, d.password, (d.name || '').trim()); } catch { fail(400, 'اسم المستخدم مستخدم من قبل'); }
    return { token: newSession(tid), name: (d.name || '').trim() || u };
  }
  async function login(d) {
    const t = DB.teachers.find(x => x.username === (d.username || '').trim());
    if (!t || await hashPw(d.password || '', t.salt) !== t.password_hash) fail(401, 'اسم المستخدم أو كلمة المرور غير صحيحة');
    return { token: newSession(t.id), name: t.name };
  }
  async function updateAccount(t, d) {
    if (t.google_sub) fail(400, 'حسابك مرتبط بـ Google ولا يمكن تغيير بياناته من هنا');
    if (await hashPw(d.current_password || '', t.salt) !== t.password_hash) fail(400, 'كلمة المرور الحالية غير صحيحة');
    const u = (d.username || '').trim() || t.username;
    if (u.length < 3) fail(400, 'اسم المستخدم 3 أحرف على الأقل');
    if (d.new_password && d.new_password.length < 4) fail(400, 'كلمة المرور الجديدة 4 أحرف على الأقل');
    if (DB.teachers.some(x => x.username === u && x.id !== t.id)) fail(400, 'اسم المستخدم مستخدم من قبل');
    t.username = u;
    if (d.new_password) { t.salt = randHex(16); t.password_hash = await hashPw(d.new_password, t.salt); }
    save(); return { ok: true, username: u };
  }
  function updateProfile(t, d) {
    if (!(d.name || '').trim()) fail(400, 'الاسم مطلوب');
    t.name = d.name.trim(); t.subject = (d.subject || '').trim(); t.phone = (d.phone || '').trim(); save();
    return { ok: true };
  }

  /* ---------- Google (native, no server / no public URL) ---------- */
  function nat() { const n = native(); if (!n) fail(400, 'تسجيل الدخول بـ Google متاح في تطبيق الأندرويد فقط'); return n; }
  const nerr = e => fail(400, (e && (e.message || e.errorMessage)) || 'فشل الاتصال بـ Google');
  // runs a Drive call silently first; if Google needs the user's consent again, asks once interactively
  async function withDrive(t, fn) {
    const n = nat(), base = { email: t.email };
    try { return await fn(n, { ...base, interactive: false }); }
    catch (e) {
      if (e && e.code === 'NEEDS_CONSENT') {
        try { return await fn(n, { ...base, interactive: true }); } catch (e2) { nerr(e2); }
      }
      nerr(e);
    }
  }
  async function googleLogin() {
    const n = nat();
    let r;
    try { r = await n.googleSignIn(); } catch (e) { fail(400, e && e.code === 'CANCELLED' ? 'تم إلغاء تسجيل الدخول' : ((e && e.message) || 'تعذر تسجيل الدخول')); }
    const { sub, email } = r;
    let t = DB.teachers.find(x => x.google_sub === sub);
    const isNew = !t;
    if (isNew) {
      const name = r.name || email;
      let tid;
      try { tid = await createTeacher(email, randHex(16), name); } catch { tid = await createTeacher(email + '#google', randHex(16), name); }
      t = DB.teachers.find(x => x.id === tid); t.google_sub = sub; t.email = email;
    }
    t.drive_ok = r.driveOk ? 1 : 0; save();
    let backup = null;
    const empty = !DB.students.some(s => s.teacher_id === t.id) && !DB.events.some(e => e.teacher_id === t.id);
    if (r.driveOk && empty) { // new device / reinstall: offer to restore
      try { const f = await n.driveFind({ email, interactive: false }); backup = { exists: !!f.exists, modified: f.modified || '' }; } catch { backup = null; }
    }
    return { token: newSession(t.id), name: t.name, email, is_new: isNew, drive_ok: !!r.driveOk, backup };
  }

  /* ---------- payment status (routes.py) ---------- */
  function paymentStatus(s, paid, today) {
    const cur = ym(today);
    const prevLast = new Date(today.getFullYear(), today.getMonth(), 0);
    const prev = ym(prevLast);
    let start;
    try { start = parseDate(s.start_date || s.created_at); } catch { start = today; }
    if (s.pay_type === 'postpaid') { // pays 25 -> end of month
      if (start <= prevLast && !paid.has(prev)) return ['late', prev];
      if (paid.has(cur)) return ['paid', cur];
      return [today.getDate() >= 25 ? 'due' : 'not_due', cur];
    }
    // prepaid: pays 1 -> 5
    if (paid.has(cur)) return ['paid', cur];
    if (ym(start) === cur && start.getDate() > 5) return ['due', cur]; // joined mid-month
    return [today.getDate() <= 5 ? 'due' : 'late', cur];
  }
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  function studentsWithStatus(tid, onlyId) {
    const rows = DB.students.filter(s => s.teacher_id === tid && (!onlyId || s.id === onlyId)).sort(byName);
    const mine = new Set(DB.students.filter(s => s.teacher_id === tid).map(s => s.id));
    const pays = {};
    DB.payments.forEach(p => { if (mine.has(p.student_id)) (pays[p.student_id] = pays[p.student_id] || new Set()).add(p.month); });
    const today = day0(new Date());
    return rows.map(r => { const [status, pay_month] = paymentStatus(r, pays[r.id] || new Set(), today); return { ...r, status, pay_month }; });
  }
  function ownStudent(sid, tid) { if (!DB.students.some(s => s.id === sid && s.teacher_id === tid)) fail(404, 'الطالب غير موجود'); }
  function checkStudent(d) {
    if (!(d.name || '').trim()) fail(400, 'اسم الطالب مطلوب');
    if (!['prepaid', 'postpaid'].includes(d.pay_type || 'prepaid')) fail(400, 'نوع الدفع غير صحيح');
    if (d.start_date) { try { parseDate(d.start_date); } catch { fail(400, 'تاريخ البدء غير صحيح'); } }
  }
  const studentFields = d => ({ name: d.name.trim(), age: d.age ?? null, pay_type: d.pay_type || 'prepaid', fee: +d.fee || 0,
    parent_name: d.parent_name || '', parent_phone: d.parent_phone || '', start_date: d.start_date || '', notes: d.notes || '' });
  function delStudent(sid) {
    DB.payments = DB.payments.filter(p => p.student_id !== sid);
    DB.event_students = DB.event_students.filter(x => x.student_id !== sid);
    DB.students = DB.students.filter(s => s.id !== sid);
  }

  /* ---------- events ---------- */
  function expand(rows, frm, to) {
    const out = [];
    for (const r of rows) {
      const s = parseDT(r.start);
      if (r.repeat !== 'weekly') { if (frm <= s && s < to) out.push({ ...r }); continue; }
      const skip = new Set(DB.event_exceptions.filter(x => x.event_id === r.id).map(x => x.day));
      const until = r.repeat_until ? parseDate(r.repeat_until) : null;
      let k = day0(frm) <= day0(s) ? 0 : Math.ceil(dayDiff(day0(frm), day0(s)) / 7);
      for (;;) {
        const occ = addDays(s, 7 * k);
        if (occ >= to || (until && day0(occ) > until)) break;
        if (occ >= frm && !skip.has(isoDate(occ))) out.push({ ...r, start: isoMin(occ) });
        k++;
      }
    }
    return out;
  }
  function eventsBetween(tid, frm, to) {
    const f = isoMin(frm), t = isoMin(to), fd = isoDate(frm);
    const rows = DB.events.filter(e => e.teacher_id === tid && (
      (e.repeat !== 'weekly' && e.start >= f && e.start < t) ||
      (e.repeat === 'weekly' && e.start < t && (e.repeat_until === '' || e.repeat_until >= fd))));
    return expand(rows, frm, to).sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  }
  function eventsOut(rows) {
    return rows.map(r => ({
      ...r,
      students: DB.event_students.filter(x => x.event_id === r.id)
        .map(x => DB.students.find(s => s.id === x.student_id)).filter(Boolean).map(s => ({ id: s.id, name: s.name })),
      occ: r.start.slice(0, 10)
    }));
  }
  function saveEvent(eid, d, tid) {
    d = { kind: 'lecture', title: '', duration: 60, link: '', reminder: 15, student_ids: [], repeat: 'none', repeat_until: '', ...d };
    if (!['lecture', 'busy'].includes(d.kind) || !['none', 'weekly'].includes(d.repeat)) fail(400, 'بيانات الموعد غير صحيحة');
    try { parseDT(d.start); if (d.repeat_until) parseDate(d.repeat_until); } catch { fail(400, 'الموعد غير صحيح'); }
    if (!(d.duration >= 5)) fail(400, 'المدة غير صحيحة');
    if (d.repeat === 'none') d.repeat_until = '';
    let ids = DB.students.filter(s => s.teacher_id === tid && d.student_ids.includes(s.id)).map(s => s.id);
    if (d.kind === 'busy') { ids = []; d.link = ''; }
    const vals = { kind: d.kind, title: d.title, start: d.start, duration: +d.duration, link: d.link, reminder: +d.reminder, repeat: d.repeat, repeat_until: d.repeat_until };
    if (eid == null) {
      eid = nextId('events'); DB.events.push({ id: eid, teacher_id: tid, ...vals });
    } else {
      Object.assign(DB.events.find(e => e.id === eid), vals);
      DB.event_students = DB.event_students.filter(x => x.event_id !== eid);
      DB.event_exceptions = DB.event_exceptions.filter(x => x.event_id !== eid);
    }
    ids.forEach(sid => DB.event_students.push({ event_id: eid, student_id: sid }));
  }
  function ownEvent(eid, tid) { const r = DB.events.find(e => e.id === eid && e.teacher_id === tid); if (!r) fail(404, 'الموعد غير موجود'); return r; }
  function editEvent(eid, d, occ, tid) {
    const row = ownEvent(eid, tid);
    if (occ && row.repeat === 'weekly' && occ > row.start.slice(0, 10)) {
      // edit "this and following": close the old series the week before, start a new one
      row.repeat_until = isoDate(addDays(parseDate(occ), -7));
      saveEvent(null, d, tid);
    } else saveEvent(eid, d, tid);
    return { ok: true };
  }
  function delEvent(eid, occ, scope, tid) {
    const row = ownEvent(eid, tid);
    if (scope === 'one' && occ && row.repeat === 'weekly') {
      if (!DB.event_exceptions.some(x => x.event_id === eid && x.day === occ)) DB.event_exceptions.push({ event_id: eid, day: occ });
    } else {
      DB.event_students = DB.event_students.filter(x => x.event_id !== eid);
      DB.event_exceptions = DB.event_exceptions.filter(x => x.event_id !== eid);
      DB.events = DB.events.filter(e => e.id !== eid);
    }
    return { ok: true };
  }

  /* ---------- settings / notifications / locations ---------- */
  const getSettings = tid => { const r = DB.settings.find(s => s.teacher_id === tid); return r ? { default_reminder: r.default_reminder, permanent_link: r.permanent_link } : { default_reminder: 15, permanent_link: '' }; };
  function putSettings(tid, d) {
    const r = DB.settings.find(s => s.teacher_id === tid), v = { default_reminder: +d.default_reminder, permanent_link: d.permanent_link || '' };
    if (r) Object.assign(r, v); else DB.settings.push({ teacher_id: tid, ...v });
    return { ok: true };
  }
  function notifications(tid) {
    const studs = studentsWithStatus(tid), now = new Date(), upcoming = [];
    const evs = eventsOut(eventsBetween(tid, now, new Date(now.getTime() + 2 * 3600e3)).filter(e => e.reminder > 0));
    for (const e of evs) {
      const mins = Math.floor((parseDT(e.start) - now) / 60000);
      if (mins <= e.reminder) upcoming.push({ ...e, minutes: mins });
    }
    return { late: studs.filter(s => s.status === 'late'), due: studs.filter(s => s.status === 'due'), upcoming };
  }

  /* ---------- backup (backup.py) ---------- */
  function exportData(tid) {
    const t = DB.teachers.find(x => x.id === tid);
    const events = DB.events.filter(e => e.teacher_id === tid).map(e => ({
      ...e, student_ids: DB.event_students.filter(x => x.event_id === e.id).map(x => x.student_id),
      exceptions: DB.event_exceptions.filter(x => x.event_id === e.id).map(x => x.day)
    }));
    const mine = DB.students.filter(s => s.teacher_id === tid);
    return {
      version: 1, exported_at: isoMin(new Date()).replace(/T(\d\d:\d\d)$/, 'T$1:00'),
      profile: { name: t.name, subject: t.subject, phone: t.phone },
      settings: DB.settings.filter(s => s.teacher_id === tid).map(s => ({ default_reminder: s.default_reminder, permanent_link: s.permanent_link })),
      locations: DB.locations.filter(l => l.teacher_id === tid).sort((a, b) => a.id - b.id).map(l => l.name),
      students: mine.map(s => ({ ...s })),
      payments: DB.payments.filter(p => mine.some(s => s.id === p.student_id)).map(p => ({ student_id: p.student_id, month: p.month, amount: p.amount, paid_date: p.paid_date })),
      events
    };
  }
  function importData(tid, d) {
    const snapshot = JSON.stringify(DB);
    try {
      const mine = new Set(DB.students.filter(s => s.teacher_id === tid).map(s => s.id));
      mine.forEach(delStudent);
      DB.events.filter(e => e.teacher_id === tid).forEach(e => delEvent(e.id, '', 'all', tid));
      DB.locations = DB.locations.filter(l => l.teacher_id !== tid);
      const smap = {};
      for (const s of d.students) {
        const id = nextId('students');
        smap[s.id] = id;
        DB.students.push({ id, teacher_id: tid, name: s.name, age: s.age ?? null, pay_type: s.pay_type || 'prepaid', fee: s.fee ?? 0,
          parent_name: s.parent_name || '', parent_phone: s.parent_phone || '', start_date: s.start_date || '', notes: s.notes || '',
          created_at: s.created_at || isoDate(new Date()) });
        if (!s.name) throw new Error('bad');
      }
      for (const p of d.payments) {
        const sid = smap[p.student_id];
        if (sid && !DB.payments.some(x => x.student_id === sid && x.month === p.month))
          DB.payments.push({ id: nextId('payments'), student_id: sid, month: p.month, amount: p.amount, paid_date: p.paid_date });
      }
      for (const e of d.events) {
        if (!e.kind || !e.start) throw new Error('bad');
        const id = nextId('events');
        DB.events.push({ id, teacher_id: tid, kind: e.kind, title: e.title || '', start: e.start, duration: e.duration ?? 60, link: e.link || '',
          reminder: e.reminder ?? 15, repeat: e.repeat || 'none', repeat_until: e.repeat_until || '' });
        (e.student_ids || []).forEach(sid => { if (smap[sid] && !DB.event_students.some(x => x.event_id === id && x.student_id === smap[sid])) DB.event_students.push({ event_id: id, student_id: smap[sid] }); });
        (e.exceptions || []).forEach(day => { if (!DB.event_exceptions.some(x => x.event_id === id && x.day === day)) DB.event_exceptions.push({ event_id: id, day }); });
      }
      (d.locations || []).forEach(n => { if (!DB.locations.some(l => l.teacher_id === tid && l.name === n)) DB.locations.push({ id: nextId('locations'), teacher_id: tid, name: n }); });
      const st = (d.settings || [])[0];
      if (st) putSettings(tid, st);
      const pr = d.profile || {}, t = DB.teachers.find(x => x.id === tid);
      if (pr.name) { t.name = pr.name; t.subject = pr.subject || ''; t.phone = pr.phone || ''; }
    } catch (e) { DB = JSON.parse(snapshot); throw e; }
  }
  const nowMin = () => isoMin(new Date());
  async function runBackup(t) {
    if (!t.google_sub || !t.drive_ok) fail(400, 'لا يوجد تصريح Google. سجّل الخروج ثم ادخل بحساب Google مرة أخرى.');
    await withDrive(t, (n, o) => n.driveUpload({ ...o, json: JSON.stringify(exportData(t.id)) }));
    t.last_backup = nowMin(); t.backup_error = ''; save();
    return t.last_backup;
  }
  // merge results written by the background worker (WorkManager) into the teacher record
  async function syncWorkerStatus() {
    const n = native(), tid = DB.meta.auto_tid;
    if (!n || !tid) return;
    const t = DB.teachers.find(x => x.id === tid); if (!t) return;
    try {
      const s = await n.getAutoStatus();
      if (s.last && s.last > t.last_backup) { t.last_backup = s.last; t.backup_error = ''; save(); }
      if (s.error && s.error !== t.backup_error && (!s.last || s.last <= t.last_backup)) { t.backup_error = s.error; save(); }
    } catch { /* ignore */ }
  }
  async function setAuto(t, on) {
    t.auto_backup = on ? 1 : 0;
    if (on) DB.meta.auto_tid = t.id; else if (DB.meta.auto_tid === t.id) delete DB.meta.auto_tid;
    save();
    const n = native();
    if (n) { try { await n.setAutoBackup({ enabled: !!on, hour: BACKUP_HOUR, email: t.email }); if (on) pushSnapshot(); } catch { /* ignore */ } }
  }
  // in-app catch-up: nightly job may not have run yet (phone off, battery saver...)
  async function autoBackupIfDue() {
    const tid = DB.meta.auto_tid, t = tid && DB.teachers.find(x => x.id === tid);
    if (!t || !t.auto_backup || !t.drive_ok) return;
    await syncWorkerStatus();
    const now = new Date();
    if (now.getHours() < BACKUP_HOUR || (t.last_backup || '').slice(0, 10) === isoDate(now) || DB.meta.tried === isoDate(now)) return;
    DB.meta.tried = isoDate(now); save(); // one attempt per day, like the original scheduler
    try { await runBackup(t); } catch (e) { t.backup_error = String(e.message || e).slice(0, 200); save(); }
  }

  /* ---------- router ---------- */
  const R = [];
  const route = (method, re, fn) => R.push([method, new RegExp('^' + re + '$'), fn]);
  const J = (c, k) => +c.m[k];
  // public
  route('POST', '/signup', (c) => signup(c.body));
  route('POST', '/login', (c) => login(c.body));
  route('POST', '/google/login', () => googleLogin());
  // account
  route('GET', '/me', c => meOut(current(c)));
  route('PUT', '/account', c => updateAccount(current(c), c.body));
  route('PUT', '/profile', c => updateProfile(current(c), c.body));
  // students
  route('GET', '/students', c => studentsWithStatus(current(c).id));
  route('POST', '/students', c => {
    const t = current(c); checkStudent(c.body);
    DB.students.push({ id: nextId('students'), teacher_id: t.id, ...studentFields(c.body), created_at: isoDate(new Date()) }); save(); return { ok: true };
  });
  route('PUT', '/students/(?<id>\\d+)', c => {
    const t = current(c), sid = J(c, 'id'); ownStudent(sid, t.id); checkStudent(c.body);
    Object.assign(DB.students.find(s => s.id === sid), studentFields(c.body)); save(); return { ok: true };
  });
  route('DELETE', '/students/(?<id>\\d+)', c => { const t = current(c), sid = J(c, 'id'); ownStudent(sid, t.id); delStudent(sid); save(); return { ok: true }; });
  route('POST', '/students/(?<id>\\d+)/pay', c => {
    const t = current(c), sid = J(c, 'id'); ownStudent(sid, t.id);
    const s = studentsWithStatus(t.id, sid)[0];
    if (s.status === 'paid') fail(400, 'تم الدفع بالفعل');
    if (!DB.payments.some(p => p.student_id === sid && p.month === s.pay_month))
      DB.payments.push({ id: nextId('payments'), student_id: sid, month: s.pay_month, amount: c.body && c.body.amount != null ? +c.body.amount : s.fee, paid_date: isoDate(new Date()) });
    save(); return { ok: true, month: s.pay_month };
  });
  route('GET', '/students/(?<id>\\d+)/payments', c => {
    const t = current(c), sid = J(c, 'id'); ownStudent(sid, t.id);
    return DB.payments.filter(p => p.student_id === sid).sort((a, b) => (a.month < b.month ? 1 : -1)).map(p => ({ month: p.month, amount: p.amount, paid_date: p.paid_date }));
  });
  // events
  route('GET', '/events', c => {
    const t = current(c); let a, b;
    try { a = parseDT(c.q.get('from')); b = parseDT(c.q.get('to')); } catch { fail(400, 'تاريخ غير صحيح'); }
    return eventsOut(eventsBetween(t.id, a, b));
  });
  route('POST', '/events', c => { const t = current(c); saveEvent(null, c.body, t.id); save(); return { ok: true }; });
  route('PUT', '/events/(?<id>\\d+)', c => { const t = current(c); const r = editEvent(J(c, 'id'), c.body, c.q.get('occ') || '', t.id); save(); return r; });
  route('DELETE', '/events/(?<id>\\d+)', c => { const t = current(c); const r = delEvent(J(c, 'id'), c.q.get('occ') || '', c.q.get('scope') || 'all', t.id); save(); return r; });
  // settings, notifications, locations
  route('GET', '/settings', c => getSettings(current(c).id));
  route('PUT', '/settings', c => { const r = putSettings(current(c).id, c.body); save(); return r; });
  route('GET', '/notifications', c => notifications(current(c).id));
  route('GET', '/locations', c => DB.locations.filter(l => l.teacher_id === current(c).id).sort((a, b) => a.id - b.id).map(l => ({ id: l.id, name: l.name })));
  route('POST', '/locations', c => {
    const t = current(c), n = ((c.body && c.body.name) || '').trim();
    if (!n) fail(400, 'الاسم مطلوب');
    if (DB.locations.some(l => l.teacher_id === t.id && l.name === n)) fail(400, 'الخيار موجود بالفعل');
    DB.locations.push({ id: nextId('locations'), teacher_id: t.id, name: n }); save(); return { ok: true };
  });
  route('DELETE', '/locations/(?<id>\\d+)', c => { const t = current(c); DB.locations = DB.locations.filter(l => !(l.id === J(c, 'id') && l.teacher_id === t.id)); save(); return { ok: true }; });
  // backup
  route('GET', '/backup/status', async c => {
    const t = current(c); await syncWorkerStatus();
    return { can_backup: !!(t.google_sub && t.drive_ok && native()), auto_backup: !!t.auto_backup, last_backup: t.last_backup || '', error: t.backup_error || '', hour: BACKUP_HOUR };
  });
  route('GET', '/backup/remote', async c => {
    const t = current(c);
    if (!t.google_sub || !t.drive_ok) fail(400, 'لا يوجد تصريح Google. سجّل الخروج ثم ادخل بحساب Google مرة أخرى.');
    const f = await withDrive(t, (n, o) => n.driveFind(o));
    return { exists: !!f.exists, modified: f.modified || '' };
  });
  route('POST', '/backup/now', async c => ({ ok: true, time: await runBackup(current(c)) }));
  route('POST', '/backup/restore', async c => {
    const t = current(c);
    if (!t.google_sub || !t.drive_ok) fail(400, 'لا يوجد تصريح Google. سجّل الخروج ثم ادخل بحساب Google مرة أخرى.');
    const r = await withDrive(t, (n, o) => n.driveDownload(o));
    if (!r.text) fail(404, 'لا توجد نسخة احتياطية على Google Drive');
    try {
      const data = JSON.parse(r.text);
      if (data.version !== 1) throw new Error('v');
      importData(t.id, data); save();
    } catch (e) { if (e instanceof ApiError) throw e; fail(400, 'ملف النسخة الاحتياطية غير صالح'); }
    return { ok: true };
  });
  route('PUT', '/backup/settings', async c => { await setAuto(current(c), !!c.body.auto_backup); return { ok: true }; });

  async function call(path, method = 'GET', body) {
    await ready;
    const [p, qs] = path.split('?');
    for (const [m, re, fn] of R) {
      if (m !== method) continue;
      const mt = re.exec(p); if (!mt) continue;
      return JSON.parse(JSON.stringify(await fn({ m: mt.groups || {}, q: new URLSearchParams(qs || ''), body: body || {}, token: localStorage.getItem('token') })));
    }
    fail(404, 'غير موجود');
  }

  /* ---------- startup: fixed test account + default locations ---------- */
  const ready = (async () => {
    if (!DB.teachers.some(t => t.username === 'teacher')) await createTeacher('teacher', '1234', 'المعلم');
    DB.teachers.forEach(t => { if (!DB.locations.some(l => l.teacher_id === t.id)) seedLocations(t.id); });
    save();
  })();

  window.LocalAPI = { call, ready, ApiError, autoBackupIfDue, _debug: { get db() { return DB; }, paymentStatus, eventsBetween, expand } };
})();
