/* مُعلّمي - الخادم المحلي داخل التطبيق
 * نقل مباشر لمنطق backend/*.py (FastAPI + SQLite) إلى JavaScript يعمل على الجهاز.
 * لا يحتاج أي خادم أو رابط عام. البيانات تُحفظ في تخزين التطبيق، والنسخ الاحتياطي إلى Google Drive
 * يتم عبر الإضافة الأصلية (MuallimiNative) في الأندرويد.
 */
(() => {
  'use strict';
  const KEY = 'muallimi_db_v1';
  const BACKUP_HOUR = 2;
  const DEFAULT_LOCATIONS = ['طنبشا', 'أونلاين', 'بركة السبع'];
  const LOC_FIX = { 'اونلاين': 'أونلاين' };
  const DB_VER = 2;
  const PBKDF2_ITER = 310000;
  const native = () => (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.MuallimiNative) || null;

  class ApiError extends Error { constructor(status, msg, code) { super(msg); this.status = status; this.code = code || ''; } }
  const fail = (status, msg, code) => { throw new ApiError(status, msg, code); };

  /* ---------- storage (replaces SQLite) ---------- */
  const TABLES = ['teachers', 'students', 'payments', 'events', 'event_students', 'event_exceptions', 'event_cancels', 'locations', 'settings', 'links'];
  const fresh = () => { const d = { seq: {}, meta: {} }; TABLES.forEach(t => d[t] = []); return d; };
  let DB;
  try { DB = JSON.parse(localStorage.getItem(KEY)) || fresh(); } catch { DB = fresh(); }
  TABLES.forEach(t => DB[t] = DB[t] || []); DB.seq = DB.seq || {}; DB.meta = DB.meta || {};

  // defaults for the fields added in version 2 (existing values are never overwritten)
  const normStudent = s => ({
    qualification: '', address: '', phone: s.parent_phone || '', calc: 'monthly', anchor_kind: '', anchor_date: '',
    cycle_ym: '', cycle_day: 0, lessons_per: 8, lesson_count: 0, lessons_paid: 0, counted_until: '', counted_keys: [], skipped_keys: [], ...s });
  // upgrades data saved by the previous app version without losing anything
  function migrate() {
    if (DB.meta.ver === DB_VER) return;
    if (!DB.meta.ver && !TABLES.some(t => DB[t].length)) { DB.meta.ver = DB_VER; return; } // brand-new install
    DB.students = DB.students.map(normStudent);
    DB.events.forEach(e => {
      if (e.location !== undefined) return;
      if (e.kind === 'lecture') { e.location = LOC_FIX[e.title] || e.title || ''; e.title = ''; } // the old "العنوان" was the place
      else e.location = '';
    });
    DB.locations.forEach(l => { if (LOC_FIX[l.name] && !DB.locations.some(x => x.teacher_id === l.teacher_id && x.name === LOC_FIX[l.name])) l.name = LOC_FIX[l.name]; });
    DB.meta.ver = DB_VER;
  }
  migrate();
  // v0.07: the single "permanent link" became a list of named links. The old value is kept as the first link (once).
  function migrateLinks() {
    if (DB.meta.links_ver) return;
    DB.settings.forEach(st => {
      const u = String(st.permanent_link || '').trim();
      if (u && !DB.links.some(l => l.teacher_id === st.teacher_id)) DB.links.push({ id: nextId('links'), teacher_id: st.teacher_id, name: 'الرابط الثابت', url: u });
      st.permanent_link = '';
    });
    DB.meta.links_ver = 1;
  }
  function nextId(t) { return (DB.seq[t] = (DB.seq[t] || 0) + 1); }
  migrateLinks();

  let snapTimer = null;
  function save() {
    localStorage.setItem(KEY, JSON.stringify(DB));
    clearTimeout(snapTimer); snapTimer = setTimeout(pushSnapshot, 2000);
  }
  const keyRec = tid => (DB.meta.keys || {})[tid] || null;
  // encrypted snapshot of the auto-backup teacher, so the background worker can upload without the app being open.
  // Without a backup password nothing is written (and any old snapshot is deleted): plain data is never uploaded.
  async function pushSnapshot() {
    const n = native(); if (!n) return;
    const tid = DB.meta.auto_tid, rec = tid && keyRec(tid);
    if (!tid || !rec || !DB.teachers.find(t => t.id === tid && t.auto_backup)) { n.saveSnapshot({ json: '' }).catch(() => {}); return; }
    try { n.saveSnapshot({ json: await encryptWith(rec, JSON.stringify(exportData(tid))) }).catch(() => {}); } catch { /* ignore */ }
  }

  /* ---------- backup encryption (AES-256-GCM, key from password via PBKDF2-SHA256) ---------- */
  const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  async function deriveRaw(password, salt, iter) {
    const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(password).normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, k, 256));
  }
  const aesKey = (raw, usage) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [usage]);
  async function encryptWith(rec, text) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(unb64(rec.key), 'encrypt'), new TextEncoder().encode(text)));
    return JSON.stringify({ app: 'muallimi', v: 2, enc: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iter: rec.iter, salt: rec.salt, iv: b64(iv), data: b64(ct) });
  }
  async function decryptEnvelope(env, password) {
    if (env.enc !== 'AES-256-GCM' || !env.salt || !env.iv || !env.data || !(env.iter >= 1000 && env.iter <= 2000000)) fail(400, 'ملف النسخة الاحتياطية غير صالح');
    const raw = await deriveRaw(password, unb64(env.salt), env.iter);
    let pt;
    try { pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv) }, await aesKey(raw, 'decrypt'), unb64(env.data)); }
    catch { fail(400, 'كلمة السر غير صحيحة', 'BAD_PASSWORD'); }
    return { text: new TextDecoder().decode(pt), rec: { salt: env.salt, iter: env.iter, key: b64(raw) } };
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
    if (s.pay_type === 'postpaid') { // pays during the last 5 days of the month
      if (start <= prevLast && !paid.has(prev)) return ['late', prev];
      if (paid.has(cur)) return ['paid', cur];
      return [today.getDate() >= dim(today.getFullYear(), today.getMonth()) - 4 ? 'due' : 'not_due', cur];
    }
    // prepaid: pays 1 -> 5
    if (paid.has(cur)) return ['paid', cur];
    if (ym(start) === cur && start.getDate() > 5) return ['due', cur]; // joined mid-month
    return [today.getDate() <= 5 ? 'due' : 'late', cur];
  }
  /* monthly, anchored on a date: cycle k starts at cycle_day of month (cycle_ym + k).
     مقدم  : due during the first 5 days of the cycle, late afterwards.
     مؤخر  : due during the LAST 5 days of the cycle, late once the next cycle has started. */
  const dim = (y, m0) => new Date(y, m0 + 1, 0).getDate();
  function cycleStart(s, k) {
    const [y, m] = s.cycle_ym.split('-').map(Number);
    const d = new Date(y, m - 1 + k, 1);
    d.setDate(Math.min(s.cycle_day, dim(d.getFullYear(), d.getMonth())));
    return d;
  }
  const cycleKey = (s, k) => ym(cycleStart(s, k));
  // paidOn (optional): Map month -> date the payment was made; only used to recognise a LATE payment (see postpaid below)
  function monthlyStatus(s, paid, today, paidOn) {
    const [y, m] = s.cycle_ym.split('-').map(Number);
    let c = (today.getFullYear() * 12 + today.getMonth()) - (y * 12 + m - 1);
    while (cycleStart(s, c) > today) c--;
    while (cycleStart(s, c + 1) <= today) c++;
    const S = k => cycleStart(s, k);
    const out = (status, k, due) => ({ status, pay_month: cycleKey(s, k), due_date: due ? isoDate(due) : '', cycle_start: isoDate(S(k)) });
    if (s.pay_type === 'postpaid') {
      // the cycle is reference date -> same date next month (28..31 days); its LAST 5 DAYS are the payment window
      const open = k => addDays(S(k + 1), -5);
      if (c < 0) return out('not_due', 0, open(0));
      if (c >= 1 && !paid.has(cycleKey(s, c - 1))) return out('late', c - 1, null);   // the previous cycle ended unpaid
      if (paid.has(cycleKey(s, c))) return out('paid', c, open(c + 1));
      // the previous cycle was paid AFTER it had ended (a late payment): the student shows "paid" immediately and
      // stays paid until the last-5-days window of the current cycle opens. (A payment made on time, or the
      // "last payment" date typed at setup, is not late: the new cycle simply starts as "not due".)
      const pd = c >= 1 && paidOn && paidOn.get(cycleKey(s, c - 1));
      if (pd && pd >= isoDate(S(c)) && today < open(c)) return out('paid', c - 1, open(c));
      return today >= open(c) ? out('due', c, addDays(S(c + 1), -1)) : out('not_due', c, open(c));
    }
    if (c < 0) return out('not_due', 0, S(0));
    if (paid.has(cycleKey(s, c))) return out('paid', c, S(c + 1));
    const deadline = addDays(S(c), 4);
    return today <= deadline ? out('due', c, deadline) : out('late', c, null);
  }
  /* by number of lessons. A student who paid this cycle is always "paid" (payment wins immediately);
     the counter rules below only apply to students who have NOT paid.
     مقدم  : counter 0..2 -> مستحق الدفع, more than 2 -> متأخر. When the counter reaches the lessons of the
             period it is reset to 0 (new cycle, unpaid again) - see processLessons.
     مؤخر  : counter below the agreed number -> غير مستحق, exactly the number -> مستحق, above it -> متأخر. */
  const PREPAID_GRACE = 2;
  function lessonsStatus(s) {
    const n = +s.lessons_per || 8, c = +s.lesson_count || 0;
    let status;
    if (s.lessons_paid) status = 'paid';
    else if (s.pay_type === 'prepaid') status = c > PREPAID_GRACE ? 'late' : 'due';
    else status = c > n ? 'late' : c === n ? 'due' : 'not_due';
    return { status, pay_month: 'L', due_date: '', cycle_start: '' };
  }
  function statusFor(s, paid, today, paidOn) {
    if (s.calc === 'lessons') return lessonsStatus(s);
    if (!s.anchor_kind) { const [status, pay_month] = paymentStatus(s, paid, today); return { status, pay_month, due_date: '', cycle_start: '' }; } // data from before v2
    return monthlyStatus(s, paid, today, paidOn);
  }
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  // the student's repeating (weekly) lectures that have not ended: single-student and group ones
  function lecturesOf(tid, sid) {
    const today = isoDate(new Date()), ids = new Set(DB.event_students.filter(x => x.student_id === sid).map(x => x.event_id));
    return DB.events.filter(e => e.teacher_id === tid && e.kind === 'lecture' && e.repeat === 'weekly' && ids.has(e.id) && (!e.repeat_until || e.repeat_until >= today))
      .sort((a, b) => (a.start < b.start ? -1 : 1));
  }
  const daysOf = e => e.repeat_days && e.repeat_days.length ? e.repeat_days : [parseDate(e.start.slice(0, 10)).getDay()];
  function studentsWithStatus(tid, onlyId) {
    const rows = DB.students.filter(s => s.teacher_id === tid && (!onlyId || s.id === onlyId)).sort(byName);
    const mine = new Set(DB.students.filter(s => s.teacher_id === tid).map(s => s.id));
    const pays = {};
    const dates = {}; // student -> Map(month -> payment date), real payments only (the typed-in "last payment" is not a late payment)
    DB.payments.forEach(p => {
      if (!mine.has(p.student_id)) return;
      (pays[p.student_id] = pays[p.student_id] || new Set()).add(p.month);
      if (p.source !== 'initial') { const m = (dates[p.student_id] = dates[p.student_id] || new Map()); if (!m.has(p.month) || p.paid_date < m.get(p.month)) m.set(p.month, p.paid_date); }
    });
    const today = day0(new Date());
    return rows.map(r => ({ ...r, ...statusFor(r, pays[r.id] || new Set(), today, dates[r.id]),
      lectures: lecturesOf(tid, r.id).map(e => ({ id: e.id, days: daysOf(e), time: e.start.slice(11, 16), group: DB.event_students.filter(x => x.event_id === e.id).length > 1 })) }));
  }
  /* ---------- financial summary of one month (المدفوعات tab) ----------
     A payment belongs to the month in which it BECOMES DUE (first day of its due window), by the student's own cycle:
       مقدم + شهري : the cycle start (due during the first 5 days)       مؤخر + شهري : 5 days before the cycle ends
     Exactly one cycle of a student falls in any given month; the payment is looked up by that cycle (not by the date
     it was made), so a payment made late still counts in the month it was due.
       expected  = Σ student fee of every payment due that month        collected = Σ amounts paid for those cycles
       remaining = what is still owed for them (fee minus paid, never below 0)
     "number of lessons" students have no calendar cycle: they count in a month when a payment was made in it, and in
     the CURRENT month also while they are due / late (a future month cannot be predicted from lesson counts). */
  const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
  function dueCycle(s, M) { // index of the cycle whose payment becomes due in month M ("YYYY-MM"), or null
    const [y, m] = s.cycle_ym.split('-').map(Number), [My, Mm] = M.split('-').map(Number);
    const k0 = (My * 12 + Mm - 1) - (y * 12 + m - 1);
    for (let k = Math.max(0, k0 - 2); k <= k0 + 2; k++) {
      const open = s.pay_type === 'postpaid' ? addDays(cycleStart(s, k + 1), -5) : cycleStart(s, k);
      if (ym(open) === M) return k;
    }
    return null;
  }
  function monthSummary(tid, M, today = day0(new Date())) {
    const rows = DB.students.filter(s => s.teacher_id === tid), ids = new Set(rows.map(s => s.id));
    const pays = {};
    DB.payments.forEach(p => { if (ids.has(p.student_id)) (pays[p.student_id] = pays[p.student_id] || []).push(p); });
    let expected = 0, collected = 0, remaining = 0, students = 0, paidStudents = 0;
    const add = (fee, paid) => { expected += fee; collected += paid; remaining += Math.max(0, fee - paid); students++; if (paid > 0) paidStudents++; };
    for (const s of rows) {
      const mine = pays[s.id] || [], fee = +s.fee || 0;
      if (s.calc === 'lessons') {
        for (const p of mine) if (String(p.month).startsWith('L') && String(p.paid_date).slice(0, 7) === M) add(fee, +p.amount || 0);
        if (M === ym(today) && ['due', 'late'].includes(lessonsStatus(s).status)) add(fee, 0);
        continue;
      }
      let key;
      if (s.anchor_kind) { const k = dueCycle(s, M); if (k == null) continue; key = cycleKey(s, k); }
      else { // students from before dated cycles: calendar months, counted from the month they joined
        let start = null; try { start = parseDate(s.start_date || s.created_at); } catch { /* unknown start: counted in every month */ }
        if (start && ym(start) > M) continue;
        key = M;
      }
      add(fee, mine.filter(p => p.month === key).reduce((t, p) => t + (+p.amount || 0), 0));
    }
    return { month: M, expected, collected, remaining, students, paid_students: paidStudents };
  }

  // +1 to the counter of every "number of lessons" student for each lesson that has finished in the calendar
  function processLessons(tid, now = new Date()) {
    const nowS = isoMin(now); let changed = false;
    for (const s of DB.students) {
      if (s.teacher_id !== tid || s.calc !== 'lessons') continue;
      if (!s.counted_until) { s.counted_until = nowS; changed = true; continue; }
      if (s.counted_until >= nowS) continue;
      const evs = eventsBetween(tid, addDays(parseDT(s.counted_until), -1), now);
      const n0 = +s.lessons_per || 8;
      for (const e of evs) {
        if (e.kind !== 'lecture' || !DB.event_students.some(x => x.event_id === e.id && x.student_id === s.id)) continue;
        const end = isoMin(new Date(parseDT(e.start).getTime() + e.duration * 60000));
        if (end > s.counted_until && end <= nowS) {
          const key = occKey(e.id, e.start.slice(0, 10));
          if (e.cancelled) { s.skipped_keys = keep([...(s.skipped_keys || []), key]); continue; } // cancelled: does not count
          s.counted_keys = keep([...(s.counted_keys || []), key]);
          s.lesson_count = (+s.lesson_count || 0) + 1;
          if (s.pay_type === 'prepaid' && s.lesson_count >= n0) {
            // prepaid: the period is over -> counter back to 0, a new (unpaid) payment cycle starts
            s.lesson_count = 0; s.lessons_paid = 0; s.counted_keys = [];
          } else if (s.lesson_count >= n0) s.lessons_paid = 0; // postpaid: the next payment is now due again
        }
      }
      s.counted_until = nowS; changed = true;
    }
    if (changed) save();
  }
  function ownStudent(sid, tid) { if (!DB.students.some(s => s.id === sid && s.teacher_id === tid)) fail(404, 'الطالب غير موجود'); }
  function checkStudent(d) {
    if (!(d.name || '').trim()) fail(400, 'اسم الطالب مطلوب');
    if (!['prepaid', 'postpaid'].includes(d.pay_type || 'prepaid')) fail(400, 'نوع الدفع غير صحيح');
    if (!['monthly', 'lessons'].includes(d.calc || 'monthly')) fail(400, 'طريقة الحساب غير صحيحة');
    if ((d.calc || 'monthly') === 'monthly') {
      if (!['first_lesson', 'last_payment'].includes(d.anchor_kind) || !d.anchor_date) fail(400, 'حدد تاريخ آخر دفعة أو تاريخ أول حصة');
      try { parseDate(d.anchor_date); } catch { fail(400, 'التاريخ غير صحيح'); }
    } else {
      if (!(+d.lessons_per >= 1)) fail(400, 'عدد الحصص في الدورة غير صحيح');
      if (d.lesson_count !== '' && d.lesson_count != null && !(+d.lesson_count >= 0)) fail(400, 'رقم الحصة الحالية غير صحيح');
    }
  }
  const studentFields = d => {
    const calc = d.calc === 'lessons' ? 'lessons' : 'monthly';
    return { name: d.name.trim(), age: d.age ?? null, qualification: d.qualification || '', address: d.address || '', phone: d.phone || '',
      pay_type: d.pay_type || 'prepaid', fee: +d.fee || 0, notes: d.notes || '', calc,
      anchor_kind: calc === 'monthly' ? d.anchor_kind : '', anchor_date: calc === 'monthly' ? d.anchor_date : '',
      lessons_per: calc === 'lessons' ? Math.floor(+d.lessons_per) : (+d.lessons_per >= 1 ? Math.floor(+d.lessons_per) : 8),
      lesson_count: calc === 'lessons' ? Math.floor(+d.lesson_count || 0) : 0 };
  };
  // derives the payment cycles from the date the teacher entered; "last payment" is stored as a real (initial) payment
  function setupStudent(s) {
    DB.payments = DB.payments.filter(p => !(p.student_id === s.id && p.source === 'initial'));
    if (s.calc === 'lessons') {
      if (!s.counted_until) s.counted_until = isoMin(new Date());
      if (s.pay_type === 'prepaid' && s.lesson_count >= s.lessons_per) { s.lesson_count = 0; s.counted_keys = []; s.lessons_paid = 0; } // a full period typed in = new cycle
      else s.lessons_paid = s.lesson_count >= s.lessons_per ? 0 : (s.lessons_paid || 0);
      return;
    }
    const A = parseDate(s.anchor_date); let initial = null;
    if (s.anchor_kind === 'first_lesson') { s.cycle_ym = ym(A); s.cycle_day = A.getDate(); s.start_date = s.anchor_date; }
    else if (s.pay_type === 'prepaid') { s.cycle_ym = ym(A); s.cycle_day = A.getDate(); initial = ym(A); }
    else { const pm = new Date(A.getFullYear(), A.getMonth() - 1, 1); s.cycle_ym = ym(pm); s.cycle_day = A.getDate(); initial = ym(pm); }
    if (initial && !DB.payments.some(p => p.student_id === s.id && p.month === initial))
      DB.payments.push({ id: nextId('payments'), student_id: s.id, month: initial, amount: s.fee, paid_date: s.anchor_date, source: 'initial' });
  }
  function delStudent(sid) {
    DB.payments = DB.payments.filter(p => p.student_id !== sid);
    DB.event_students = DB.event_students.filter(x => x.student_id !== sid);
    DB.students = DB.students.filter(s => s.id !== sid);
  }

  /* ---------- events ---------- */
  // a cancelled lecture is NOT removed: it stays in the calendar with cancelled = true (shown disabled)
  const occKey = (eid, day) => eid + '|' + day;
  const keep = a => (a.length > 300 ? a.slice(-300) : a);
  function expand(rows, frm, to) {
    const out = [];
    const cx = new Set(DB.event_cancels.map(x => occKey(x.event_id, x.day)));
    for (const r of rows) {
      const s = parseDT(r.start);
      if (r.repeat !== 'weekly') { if (frm <= s && s < to) out.push({ ...r, cancelled: cx.has(occKey(r.id, r.start.slice(0, 10))) }); continue; }
      const skip = new Set(DB.event_exceptions.filter(x => x.event_id === r.id).map(x => x.day));
      const until = r.repeat_until ? parseDate(r.repeat_until) : null;
      if (r.repeat_days && r.repeat_days.length) { // weekly on chosen weekdays (e.g. Sat + Mon + Wed), same time
        const days = new Set(r.repeat_days);
        for (let dd = day0(frm) > day0(s) ? day0(frm) : day0(s); ; dd = addDays(dd, 1)) {
          if (until && dd > until) break;
          const occ = new Date(dd.getFullYear(), dd.getMonth(), dd.getDate(), s.getHours(), s.getMinutes());
          if (occ >= to) break;
          if (days.has(dd.getDay()) && occ >= frm && !skip.has(isoDate(dd))) out.push({ ...r, start: isoMin(occ), cancelled: cx.has(occKey(r.id, isoDate(dd))) });
        }
        continue;
      }
      let k = day0(frm) <= day0(s) ? 0 : Math.ceil(dayDiff(day0(frm), day0(s)) / 7);
      for (;;) {
        const occ = addDays(s, 7 * k);
        if (occ >= to || (until && day0(occ) > until)) break;
        if (occ >= frm && !skip.has(isoDate(occ))) out.push({ ...r, start: isoMin(occ), cancelled: cx.has(occKey(r.id, isoDate(occ))) });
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
    d = { kind: 'lecture', title: '', location: '', duration: 30, link: '', reminder: 15, student_ids: [], repeat: 'none', repeat_until: '', ...d };
    if (!['lecture', 'busy'].includes(d.kind) || !['none', 'weekly'].includes(d.repeat)) fail(400, 'بيانات الموعد غير صحيحة');
    try { parseDT(d.start); if (d.repeat_until) parseDate(d.repeat_until); } catch { fail(400, 'الموعد غير صحيح'); }
    if (!(d.duration >= 5)) fail(400, 'المدة غير صحيحة');
    if (d.repeat === 'none') d.repeat_until = '';
    // weekly on chosen weekdays: 0 = Sunday .. 6 = Saturday. No days (old series / empty list) = every 7 days from the start date.
    let days = [];
    if (d.repeat_days != null && !Array.isArray(d.repeat_days)) fail(400, 'بيانات الموعد غير صحيحة');
    if (d.repeat === 'weekly' && d.repeat_days && d.repeat_days.length) {
      if (!d.repeat_days.every(n => Number.isInteger(n) && n >= 0 && n <= 6)) fail(400, 'بيانات الموعد غير صحيحة');
      days = [...new Set(d.repeat_days)].sort((a, b) => a - b);
      const s0 = parseDT(d.start); let k = 0;
      while (!days.includes(addDays(s0, k).getDay())) k++;
      if (k) d.start = isoMin(addDays(s0, k));   // the first lecture must be a real occurrence: first chosen weekday on/after the date
    }
    let ids = DB.students.filter(s => s.teacher_id === tid && d.student_ids.includes(s.id)).map(s => s.id);
    if (d.kind === 'busy') { ids = []; d.link = ''; }
    const vals = { kind: d.kind, title: d.title || '', location: d.kind === 'busy' ? '' : (d.location || ''), start: d.start, duration: +d.duration, link: d.link, reminder: +d.reminder, repeat: d.repeat, repeat_until: d.repeat_until, repeat_days: days };
    if (eid == null) {
      eid = nextId('events'); DB.events.push({ id: eid, teacher_id: tid, ...vals });
    } else {
      const row = DB.events.find(e => e.id === eid), oldDay = row.start.slice(0, 10), oldRep = row.repeat, oldDays = JSON.stringify(row.repeat_days || []);
      Object.assign(row, vals);
      if (row.start.slice(0, 10) !== oldDay || row.repeat !== oldRep || JSON.stringify(row.repeat_days || []) !== oldDays) DB.event_cancels = DB.event_cancels.filter(x => x.event_id !== eid);
      DB.event_students = DB.event_students.filter(x => x.event_id !== eid);
      DB.event_exceptions = DB.event_exceptions.filter(x => x.event_id !== eid);
    }
    ids.forEach(sid => DB.event_students.push({ event_id: eid, student_id: sid }));
    return eid;
  }
  function ownEvent(eid, tid) { const r = DB.events.find(e => e.id === eid && e.teacher_id === tid); if (!r) fail(404, 'الموعد غير موجود'); return r; }
  function editEvent(eid, d, occ, tid) {
    const row = ownEvent(eid, tid);
    if (occ && row.repeat === 'weekly' && occ > row.start.slice(0, 10)) {
      // edit "this and following": close the old series the week before, start a new one
      row.repeat_until = isoDate(addDays(parseDate(occ), row.repeat_days && row.repeat_days.length ? -1 : -7));
      const nid = saveEvent(null, d, tid);
      const moved = DB.event_cancels.filter(x => x.event_id === eid && x.day >= occ);
      DB.event_cancels = DB.event_cancels.filter(x => !moved.includes(x));
      if (d.start.slice(0, 10) === occ) moved.forEach(x => DB.event_cancels.push({ event_id: nid, day: x.day }));
    } else saveEvent(eid, d, tid);
    return { ok: true };
  }
  function delEvent(eid, occ, scope, tid) {
    const row = ownEvent(eid, tid);
    if (scope === 'one' && occ && row.repeat === 'weekly') {
      if (!DB.event_exceptions.some(x => x.event_id === eid && x.day === occ)) DB.event_exceptions.push({ event_id: eid, day: occ });
      DB.event_cancels = DB.event_cancels.filter(x => !(x.event_id === eid && x.day === occ));
    } else {
      DB.event_students = DB.event_students.filter(x => x.event_id !== eid);
      DB.event_exceptions = DB.event_exceptions.filter(x => x.event_id !== eid);
      DB.event_cancels = DB.event_cancels.filter(x => x.event_id !== eid);
      DB.events = DB.events.filter(e => e.id !== eid);
    }
    return { ok: true };
  }

  /* ---------- cancel / restore one lecture (one occurrence only) ---------- */
  // Counter rule ("عدد حصص" students): a lecture counts +1 when it finishes, unless it is cancelled.
  // Cancelling one that was already counted takes the +1 back; restoring one that was skipped gives it back.
  function cancelEffect(e, day, on) {
    const key = occKey(e.id, day), from = on ? 'counted_keys' : 'skipped_keys', to = on ? 'skipped_keys' : 'counted_keys';
    for (const x of DB.event_students) {
      if (x.event_id !== e.id) continue;
      const s = DB.students.find(y => y.id === x.student_id);
      if (!s || s.calc !== 'lessons' || !(s[from] || []).includes(key)) continue;
      s[from] = s[from].filter(k => k !== key); s[to] = keep([...(s[to] || []), key]);
      s.lesson_count = Math.max(0, (+s.lesson_count || 0) + (on ? -1 : 1));
    }
  }
  function setCancel(tid, eid, day, on) {
    const e = ownEvent(eid, tid);
    if (e.kind !== 'lecture') fail(400, 'يمكن إلغاء الحصص فقط');
    const first = e.start.slice(0, 10); day = day || first;
    let k; try { k = dayDiff(parseDate(day), parseDT(e.start)); } catch { fail(400, 'التاريخ غير صحيح'); }
    const valid = e.repeat === 'weekly'
      ? k >= 0 && (e.repeat_days && e.repeat_days.length ? e.repeat_days.includes(parseDate(day).getDay()) : k % 7 === 0) && (!e.repeat_until || day <= e.repeat_until) && !DB.event_exceptions.some(x => x.event_id === eid && x.day === day)
      : day === first;
    if (!valid) fail(404, 'الموعد غير موجود');
    const has = DB.event_cancels.some(x => x.event_id === eid && x.day === day);
    if (on === has) return false;
    if (on) DB.event_cancels.push({ event_id: eid, day });
    else DB.event_cancels = DB.event_cancels.filter(x => !(x.event_id === eid && x.day === day));
    cancelEffect(e, day, on);
    return true;
  }
  // one tap: cancel every lecture of a day that has not finished yet (undo = restore all cancelled ones of that day)
  function cancelDay(tid, dayStr, undo) {
    let a; try { a = parseDate(dayStr); } catch { fail(400, 'تاريخ غير صحيح'); }
    const now = isoMin(new Date()); let n = 0;
    for (const o of eventsBetween(tid, a, addDays(a, 1))) {
      if (o.kind !== 'lecture') continue;
      if (!undo && isoMin(new Date(parseDT(o.start).getTime() + o.duration * 60000)) <= now) continue; // already finished: not part of the day cancel
      if (setCancel(tid, o.id, o.start.slice(0, 10), !undo)) n++;
    }
    return n;
  }

  /* ---------- fixed meeting links (several, each with a name) ---------- */
  const cleanUrl = u => { u = String(u || '').trim(); return u && !/^[a-z][a-z0-9+.-]*:/i.test(u) ? 'https://' + u : u; };
  function checkLink(d, tid, exceptId) {
    const name = String((d && d.name) || '').trim(), url = cleanUrl(d && d.url);
    if (!name) fail(400, 'اسم الرابط مطلوب');
    if (name.length > 60) fail(400, 'اسم الرابط 60 حرفاً كحد أقصى');
    if (!/^https?:\/\/\S+$/i.test(url) || url.length > 500) fail(400, 'الرابط غير صحيح، يجب أن يبدأ بـ https://');
    if (DB.links.some(l => l.teacher_id === tid && l.name === name && l.id !== exceptId)) fail(400, 'يوجد رابط بنفس الاسم');
    return { name, url };
  }
  const linksOf = tid => DB.links.filter(l => l.teacher_id === tid).sort((a, b) => a.id - b.id).map(l => ({ id: l.id, name: l.name, url: l.url }));

  /* ---------- settings / notifications / locations ---------- */
  const getSettings = tid => { const r = DB.settings.find(s => s.teacher_id === tid); return r ? { default_reminder: r.default_reminder, permanent_link: r.permanent_link } : { default_reminder: 15, permanent_link: '' }; };
  function putSettings(tid, d) {
    const r = DB.settings.find(s => s.teacher_id === tid), v = { default_reminder: +d.default_reminder, permanent_link: d.permanent_link || '' };
    if (r) Object.assign(r, v); else DB.settings.push({ teacher_id: tid, ...v });
    return { ok: true };
  }
  // upcoming = lectures whose reminder window is open (up to 2 hours ahead) plus the ones that started in the last 2 minutes ("Now")
  function notifications(tid) {
    const studs = studentsWithStatus(tid), now = new Date(), upcoming = [];
    const evs = eventsOut(eventsBetween(tid, new Date(now.getTime() - 2 * 60000), new Date(now.getTime() + 3 * 3600e3)).filter(e => e.reminder > 0 && !e.cancelled));
    for (const e of evs) {
      const mins = Math.ceil((parseDT(e.start) - now) / 60000);
      if (mins <= e.reminder) upcoming.push({ ...e, minutes: mins });
    }
    return { late: studs.filter(s => s.status === 'late'), due: studs.filter(s => s.status === 'due'), upcoming };
  }

  /* ---------- backup (backup.py) ---------- */
  function exportData(tid) {
    const t = DB.teachers.find(x => x.id === tid);
    const events = DB.events.filter(e => e.teacher_id === tid).map(e => ({
      ...e, student_ids: DB.event_students.filter(x => x.event_id === e.id).map(x => x.student_id),
      cancelled_days: DB.event_cancels.filter(x => x.event_id === e.id).map(x => x.day),
      exceptions: DB.event_exceptions.filter(x => x.event_id === e.id).map(x => x.day)
    }));
    const mine = DB.students.filter(s => s.teacher_id === tid);
    return {
      version: 2, exported_at: isoMin(new Date()).replace(/T(\d\d:\d\d)$/, 'T$1:00'),
      profile: { name: t.name, subject: t.subject, phone: t.phone },
      settings: DB.settings.filter(s => s.teacher_id === tid).map(s => ({ default_reminder: s.default_reminder, permanent_link: s.permanent_link })),
      locations: DB.locations.filter(l => l.teacher_id === tid).sort((a, b) => a.id - b.id).map(l => l.name),
      links: linksOf(tid).map(l => ({ name: l.name, url: l.url })),
      students: mine.map(s => ({ ...s })),
      payments: DB.payments.filter(p => mine.some(s => s.id === p.student_id)).map(p => ({ student_id: p.student_id, month: p.month, amount: p.amount, paid_date: p.paid_date, lessons: p.lessons || 0, source: p.source || '' })),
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
        DB.students.push(normStudent({ ...s, id, teacher_id: tid, counted_keys: [], skipped_keys: [], age: s.age ?? null, pay_type: s.pay_type || 'prepaid', fee: s.fee ?? 0,
          parent_name: s.parent_name || '', parent_phone: s.parent_phone || '', start_date: s.start_date || '', notes: s.notes || '',
          created_at: s.created_at || isoDate(new Date()) }));
        if (!s.name) throw new Error('bad');
      }
      for (const p of d.payments) {
        const sid = smap[p.student_id];
        if (sid && !DB.payments.some(x => x.student_id === sid && x.month === p.month))
          DB.payments.push({ id: nextId('payments'), student_id: sid, month: p.month, amount: p.amount, paid_date: p.paid_date, lessons: p.lessons || 0, source: p.source || '' });
      }
      for (const e of d.events) {
        if (!e.kind || !e.start) throw new Error('bad');
        const id = nextId('events');
        const old = e.location === undefined; // backup made before v2: the title held the place
        DB.events.push({ id, teacher_id: tid, kind: e.kind, title: old && e.kind === 'lecture' ? '' : (e.title || ''),
          location: old ? (e.kind === 'lecture' ? (LOC_FIX[e.title] || e.title || '') : '') : e.location, start: e.start, duration: e.duration ?? 60, link: e.link || '',
          reminder: e.reminder ?? 15, repeat: e.repeat || 'none', repeat_until: e.repeat_until || '',
          repeat_days: Array.isArray(e.repeat_days) ? e.repeat_days.filter(n => Number.isInteger(n) && n >= 0 && n <= 6) : [] });
        (e.student_ids || []).forEach(sid => { if (smap[sid] && !DB.event_students.some(x => x.event_id === id && x.student_id === smap[sid])) DB.event_students.push({ event_id: id, student_id: smap[sid] }); });
        (e.exceptions || []).forEach(day => { if (!DB.event_exceptions.some(x => x.event_id === id && x.day === day)) DB.event_exceptions.push({ event_id: id, day }); });
        (e.cancelled_days || []).forEach(day => { if (!DB.event_cancels.some(x => x.event_id === id && x.day === day)) DB.event_cancels.push({ event_id: id, day }); });
      }
      (d.locations || []).forEach(n => { if (!DB.locations.some(l => l.teacher_id === tid && l.name === n)) DB.locations.push({ id: nextId('locations'), teacher_id: tid, name: n }); });
      const st = (d.settings || [])[0];
      if (st) putSettings(tid, st);
      // links: new backups carry a list; older ones carry the single permanent link (kept as the first link)
      DB.links = DB.links.filter(l => l.teacher_id !== tid);
      const addLink = (name, url) => {
        name = String(name || '').trim().slice(0, 60); url = cleanUrl(url);
        if (name && /^https?:\/\/\S+$/i.test(url) && !DB.links.some(l => l.teacher_id === tid && l.name === name)) DB.links.push({ id: nextId('links'), teacher_id: tid, name, url });
      };
      if (Array.isArray(d.links)) d.links.forEach(l => addLink(l && l.name, l && l.url));
      else if (st && st.permanent_link) addLink('الرابط الثابت', st.permanent_link);
      const sRow = DB.settings.find(x => x.teacher_id === tid); if (sRow) sRow.permanent_link = '';
      const pr = d.profile || {}, t = DB.teachers.find(x => x.id === tid);
      if (pr.name) { t.name = pr.name; t.subject = pr.subject || ''; t.phone = pr.phone || ''; }
    } catch (e) { DB = JSON.parse(snapshot); throw e; }
  }
  const nowMin = () => isoMin(new Date());
  async function runBackup(t) {
    if (!t.google_sub || !t.drive_ok) fail(400, 'لا يوجد تصريح Google. سجّل الخروج ثم ادخل بحساب Google مرة أخرى.');
    const rec = keyRec(t.id);
    if (!rec) fail(400, 'عيّن كلمة سر للنسخة الاحتياطية أولاً (تُستخدم لتشفير الملف قبل رفعه)', 'NO_KEY');
    const payload = await encryptWith(rec, JSON.stringify(exportData(t.id)));
    await withDrive(t, (n, o) => n.driveUpload({ ...o, json: payload }));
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
    if (on && !keyRec(t.id)) { t.auto_backup = 0; fail(400, 'عيّن كلمة سر للنسخة الاحتياطية أولاً', 'NO_KEY'); }
    if (on) DB.meta.auto_tid = t.id; else if (DB.meta.auto_tid === t.id) delete DB.meta.auto_tid;
    save();
    const n = native();
    if (n) { try { await n.setAutoBackup({ enabled: !!on, hour: BACKUP_HOUR, email: t.email }); if (on) pushSnapshot(); } catch { /* ignore */ } }
  }
  // in-app catch-up: nightly job may not have run yet (phone off, battery saver...)
  async function autoBackupIfDue() {
    const tid = DB.meta.auto_tid, t = tid && DB.teachers.find(x => x.id === tid);
    if (!t || !t.auto_backup || !t.drive_ok || !keyRec(t.id)) return;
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
  route('GET', '/payments/summary', c => { const M = c.q.get('month') || ym(new Date()); if (!MONTH_RE.test(M)) fail(400, 'شهر غير صحيح'); return monthSummary(current(c).id, M); });
  route('POST', '/students', c => {
    const t = current(c); checkStudent(c.body);
    const st = normStudent({ id: nextId('students'), teacher_id: t.id, parent_name: '', parent_phone: '', start_date: '', ...studentFields(c.body), created_at: isoDate(new Date()) });
    DB.students.push(st); setupStudent(st); save(); return { ok: true };
  });
  route('PUT', '/students/(?<id>\\d+)', c => {
    const t = current(c), sid = J(c, 'id'); ownStudent(sid, t.id); checkStudent(c.body);
    const st = DB.students.find(s => s.id === sid), wasLessons = st.calc === 'lessons', prevName = st.name;
    Object.assign(st, studentFields(c.body));
    if (st.calc === 'lessons' && !wasLessons) st.counted_until = isoMin(new Date());
    if (st.name !== prevName) { // single-student lectures titled with his old name follow the new name (empty title = the student's name)
      const mine = new Set(DB.event_students.filter(x => x.student_id === sid).map(x => x.event_id));
      DB.events.forEach(e => { if (mine.has(e.id) && e.title === prevName && DB.event_students.filter(x => x.event_id === e.id).length === 1) e.title = ''; });
    }
    setupStudent(st); save(); return { ok: true };
  });
  route('DELETE', '/students/(?<id>\\d+)', c => { const t = current(c), sid = J(c, 'id'); ownStudent(sid, t.id); delStudent(sid); save(); return { ok: true }; });
  route('POST', '/students/(?<id>\\d+)/pay', c => {
    const t = current(c), sid = J(c, 'id'); ownStudent(sid, t.id);
    const s = studentsWithStatus(t.id, sid)[0];
    if (s.status === 'paid') fail(400, 'تم الدفع بالفعل');
    const amount = c.body && c.body.amount != null ? +c.body.amount : s.fee;
    if (s.calc === 'lessons') { // status becomes "paid" immediately, whatever the counter says
      const st = DB.students.find(x => x.id === sid), id = nextId('payments');
      DB.payments.push({ id, student_id: sid, month: 'L' + id, amount, paid_date: isoDate(new Date()), lessons: st.lessons_per, source: '' });
      // postpaid: the payment covers one cycle -> take it off the counter, keep the remainder for the next cycle.
      // prepaid: the counter is the position inside the current cycle, so it stays; it resets by itself at the end of the period.
      if (st.pay_type !== 'prepaid') st.lesson_count = Math.max(0, (+st.lesson_count || 0) - st.lessons_per);
      st.lessons_paid = 1;
    } else if (!DB.payments.some(p => p.student_id === sid && p.month === s.pay_month))
      DB.payments.push({ id: nextId('payments'), student_id: sid, month: s.pay_month, amount, paid_date: isoDate(new Date()), source: '' });
    save(); return { ok: true, month: s.pay_month };
  });
  route('GET', '/students/(?<id>\\d+)/payments', c => {
    const t = current(c), sid = J(c, 'id'); ownStudent(sid, t.id);
    return DB.payments.filter(p => p.student_id === sid).sort((a, b) => (a.paid_date < b.paid_date ? 1 : a.paid_date > b.paid_date ? -1 : b.id - a.id)).map(p => ({ month: p.month, amount: p.amount, paid_date: p.paid_date, lessons: p.lessons || 0 }));
  });
  // events
  route('GET', '/students/(?<id>\\d+)/lectures', c => { const t = current(c), sid = J(c, 'id'); ownStudent(sid, t.id); return eventsOut(lecturesOf(t.id, sid)).map(e => ({ ...e, group: e.students.length > 1 })); });
  route('GET', '/events', c => {
    const t = current(c); let a, b;
    try { a = parseDT(c.q.get('from')); b = parseDT(c.q.get('to')); } catch { fail(400, 'تاريخ غير صحيح'); }
    return eventsOut(eventsBetween(t.id, a, b));
  });
  route('POST', '/events', c => { const t = current(c); saveEvent(null, c.body, t.id); save(); return { ok: true }; });
  route('PUT', '/events/(?<id>\\d+)', c => { const t = current(c); const r = editEvent(J(c, 'id'), c.body, c.q.get('occ') || '', t.id); save(); return r; });
  route('DELETE', '/events/(?<id>\\d+)', c => { const t = current(c); const r = delEvent(J(c, 'id'), c.q.get('occ') || '', c.q.get('scope') || 'all', t.id); save(); return r; });
  route('POST', '/events/cancel-day', c => { const t = current(c); const n = cancelDay(t.id, c.q.get('day') || '', c.q.get('undo') === '1'); save(); return { ok: true, changed: n }; });
  route('POST', '/events/(?<id>\\d+)/cancel', c => { const t = current(c); setCancel(t.id, J(c, 'id'), c.q.get('occ') || '', true); save(); return { ok: true }; });
  route('DELETE', '/events/(?<id>\\d+)/cancel', c => { const t = current(c); setCancel(t.id, J(c, 'id'), c.q.get('occ') || '', false); save(); return { ok: true }; });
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
  route('PUT', '/locations/(?<id>\\d+)', c => {
    const t = current(c), l = DB.locations.find(x => x.id === J(c, 'id') && x.teacher_id === t.id), n = ((c.body && c.body.name) || '').trim();
    if (!l) fail(404, 'الخيار غير موجود');
    if (!n) fail(400, 'الاسم مطلوب');
    if (DB.locations.some(x => x.teacher_id === t.id && x.name === n && x.id !== l.id)) fail(400, 'الخيار موجود بالفعل');
    DB.events.forEach(e => { if (e.teacher_id === t.id && e.location === l.name) e.location = n; });
    l.name = n; save(); return { ok: true };
  });
  route('DELETE', '/locations/(?<id>\\d+)', c => { const t = current(c); DB.locations = DB.locations.filter(l => !(l.id === J(c, 'id') && l.teacher_id === t.id)); save(); return { ok: true }; });
  // fixed meeting links
  route('GET', '/links', c => linksOf(current(c).id));
  route('POST', '/links', c => {
    const t = current(c), v = checkLink(c.body, t.id);
    DB.links.push({ id: nextId('links'), teacher_id: t.id, ...v }); save(); return { ok: true };
  });
  route('PUT', '/links/(?<id>\\d+)', c => {
    const t = current(c), l = DB.links.find(x => x.id === J(c, 'id') && x.teacher_id === t.id);
    if (!l) fail(404, 'الرابط غير موجود');
    Object.assign(l, checkLink(c.body, t.id, l.id)); save(); return { ok: true };
  });
  route('DELETE', '/links/(?<id>\\d+)', c => { const t = current(c); DB.links = DB.links.filter(l => !(l.id === J(c, 'id') && l.teacher_id === t.id)); save(); return { ok: true }; });
  // backup
  route('GET', '/backup/status', async c => {
    const t = current(c); await syncWorkerStatus();
    return { can_backup: !!(t.google_sub && t.drive_ok && native()), has_key: !!keyRec(t.id), auto_backup: !!t.auto_backup, last_backup: t.last_backup || '', error: t.backup_error || '', hour: BACKUP_HOUR };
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
    let env; try { env = JSON.parse(r.text); } catch { fail(400, 'ملف النسخة الاحتياطية غير صالح'); }
    let data = env, rec = null;
    if (env && env.enc) { // encrypted backup: the correct password is required
      if (!c.body.password) fail(400, 'أدخل كلمة سر النسخة الاحتياطية', 'NEED_PASSWORD');
      const d = await decryptEnvelope(env, c.body.password);
      rec = d.rec;
      try { data = JSON.parse(d.text); } catch { fail(400, 'ملف النسخة الاحتياطية غير صالح'); }
    }
    try {
      if (![1, 2].includes(data.version)) throw new Error('v');
      importData(t.id, data);
    } catch (e) { if (e instanceof ApiError) throw e; fail(400, 'ملف النسخة الاحتياطية غير صالح'); }
    if (rec) (DB.meta.keys = DB.meta.keys || {})[t.id] = rec; // keep encrypting future backups with the same password
    save();
    return { ok: true };
  });
  route('PUT', '/backup/key', async c => {
    const t = current(c), pw = (c.body && c.body.password) || '';
    if (pw.length < 8) fail(400, 'كلمة السر 8 أحرف على الأقل');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    (DB.meta.keys = DB.meta.keys || {})[t.id] = { salt: b64(salt), iter: PBKDF2_ITER, key: b64(await deriveRaw(pw, salt, PBKDF2_ITER)) };
    save(); return { ok: true };
  });
  // Google Meet: creates a new meeting space (Meet REST API) and returns its link
  route('POST', '/meet/new', async c => {
    const t = current(c);
    if (!t.google_sub) fail(400, 'إنشاء رابط Google Meet يتطلب تسجيل الدخول بحساب Google');
    const r = await withDrive(t, (n, o) => n.meetCreate(o));
    return { url: r.url };
  });
  route('PUT', '/backup/settings', async c => { await setAuto(current(c), !!c.body.auto_backup); return { ok: true }; });

  async function call(path, method = 'GET', body) {
    await ready;
    const tk = localStorage.getItem('token');
    if (tk && DB.teachers.some(x => String(x.id) === tk)) processLessons(+tk);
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

  window.LocalAPI = { call, ready, ApiError, autoBackupIfDue, _debug: { get db() { return DB; }, paymentStatus, statusFor, monthlyStatus, monthSummary, dueCycle, processLessons, eventsBetween, expand, encryptWith, decryptEnvelope, deriveRaw, b64 } };
})();
