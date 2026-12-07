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
  const TABLES = ['teachers', 'students', 'payments', 'events', 'event_students', 'event_exceptions', 'event_cancels', 'locations', 'settings'];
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

  let snapTimer = null;
  function save() {
    localStorage.setItem(KEY, JSON.stringify(DB));
    clearTimeout(snapTimer); snapTimer = setTimeout(pushSnapshot, 2000);
  }
  const nextId = t => (DB.seq[t] = (DB.seq[t] || 0) + 1);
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
    DB.settings.push({ teacher_id: t.id, default_reminder: 15, permanent_link: '', links: [], link_seq: 0 });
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
  /* monthly, anchored on a date: cycle k starts at cycle_day of month (cycle_ym + k).
     مقدم  : due during the first 5 days of the cycle, late afterwards.
     مؤخر  : due from the 25th day of the cycle until it ends, late once the next cycle has started. */
  const dim = (y, m0) => new Date(y, m0 + 1, 0).getDate();
  function cycleStart(s, k) {
    const [y, m] = s.cycle_ym.split('-').map(Number);
    const d = new Date(y, m - 1 + k, 1);
    d.setDate(Math.min(s.cycle_day, dim(d.getFullYear(), d.getMonth())));
    return d;
  }
  const cycleKey = (s, k) => ym(cycleStart(s, k));
  function monthlyStatus(s, paid, today) {
    const [y, m] = s.cycle_ym.split('-').map(Number);
    let c = (today.getFullYear() * 12 + today.getMonth()) - (y * 12 + m - 1);
    while (cycleStart(s, c) > today) c--;
    while (cycleStart(s, c + 1) <= today) c++;
    const S = k => cycleStart(s, k);
    const out = (status, k, due) => ({ status, pay_month: cycleKey(s, k), due_date: due ? isoDate(due) : '', cycle_start: isoDate(S(k)) });
    if (s.pay_type === 'postpaid') {
      if (c < 0) return out('not_due', 0, addDays(S(0), 24));
      if (c >= 1 && !paid.has(cycleKey(s, c - 1))) return out('late', c - 1, null);
      if (paid.has(cycleKey(s, c))) return out('paid', c, addDays(S(c + 1), 24));
      const open = addDays(S(c), 24);
      return today >= open ? out('due', c, addDays(S(c + 1), -1)) : out('not_due', c, open);
    }
    if (c < 0) return out('not_due', 0, S(0));
    if (paid.has(cycleKey(s, c))) return out('paid', c, S(c + 1));
    const deadline = addDays(S(c), 4);
    return today <= deadline ? out('due', c, deadline) : out('late', c, null);
  }
  /* by number of lessons (v0.07). A student who has paid is always "paid" until the cycle logic below changes it.
     مقدم  (prepaid) : count 0-2 -> due ; more than 2 -> late. When the count reaches the lessons of the period it resets to 0 (new cycle, unpaid).
     مؤخر (postpaid): count 0..N-1 -> not_due ; N -> due ; more than N -> late. */
  const PREPAID_GRACE = 2;
  function lessonsStatus(s) {
    const n = Math.floor(+s.lessons_per) || 8, c = +s.lesson_count || 0;
    let status;
    if (s.lessons_paid) status = 'paid';
    else if (s.pay_type === 'prepaid') status = c > PREPAID_GRACE ? 'late' : 'due';
    else status = c > n ? 'late' : c === n ? 'due' : 'not_due';
    return { status, pay_month: 'L', due_date: '', cycle_start: '' };
  }
  // runs whenever the lecture counter changed. Returns true if it changed the student.
  //  - cycle finished and already paid (prepaid always; postpaid when the payment covered the running cycle) -> counter back to 0, unpaid, new cycle
  //  - prepaid and unpaid when the period is complete -> counter back to 0 (new cycle)
  //  - postpaid that paid a finished cycle and then lectures kept counting (advanced) -> "paid" ends, the new count decides again
  function settleCycle(s, advanced) {
    const per = Math.floor(+s.lessons_per) || 8, c = +s.lesson_count || 0;
    if (s.calc !== 'lessons' || c < per) return false;
    const pre = s.pay_type === 'prepaid';
    const covers = s.paid_cur === undefined ? pre : !!s.paid_cur;   // data saved before v0.07: prepaid payments cover the running cycle
    if (pre || (s.lessons_paid && covers)) { s.lesson_count = c % per; s.lessons_paid = 0; s.paid_cur = 0; return true; }
    if (s.lessons_paid && advanced) { s.lessons_paid = 0; return true; }
    return false;
  }
  function statusFor(s, paid, today) {
    if (s.calc === 'lessons') return lessonsStatus(s);
    if (!s.anchor_kind) { const [status, pay_month] = paymentStatus(s, paid, today); return { status, pay_month, due_date: '', cycle_start: '' }; } // data from before v2
    return monthlyStatus(s, paid, today);
  }
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  function studentsWithStatus(tid, onlyId) {
    const rows = DB.students.filter(s => s.teacher_id === tid && (!onlyId || s.id === onlyId)).sort(byName);
    const mine = new Set(DB.students.filter(s => s.teacher_id === tid).map(s => s.id));
    const pays = {};
    DB.payments.forEach(p => { if (mine.has(p.student_id)) (pays[p.student_id] = pays[p.student_id] || new Set()).add(p.month); });
    const today = day0(new Date());
    return rows.map(r => ({ ...r, ...statusFor(r, pays[r.id] || new Set(), today) }));
  }
  // +1 to the counter of every "number of lessons" student for each lesson that has finished in the calendar
  function processLessons(tid, now = new Date()) {
    const nowS = isoMin(now); let changed = false;
    for (const s of DB.students) if (s.teacher_id === tid && s.calc === 'lessons' && settleCycle(s, false)) changed = true; // e.g. data saved with the counter already at the period total
    for (const s of DB.students) {
      if (s.teacher_id !== tid || s.calc !== 'lessons') continue;
      if (!s.counted_until) { s.counted_until = nowS; changed = true; continue; }
      if (s.counted_until >= nowS) continue;
      const evs = eventsBetween(tid, addDays(parseDT(s.counted_until), -1), now);
      let n = 0;
      for (const e of evs) {
        if (e.kind !== 'lecture' || !DB.event_students.some(x => x.event_id === e.id && x.student_id === s.id)) continue;
        const end = isoMin(new Date(parseDT(e.start).getTime() + e.duration * 60000));
        if (end > s.counted_until && end <= nowS) {
          const key = occKey(e.id, e.start.slice(0, 10));
          if (e.cancelled) s.skipped_keys = keep([...(s.skipped_keys || []), key]); // cancelled: does not count
          else { n++; s.counted_keys = keep([...(s.counted_keys || []), key]); }
        }
      }
      s.lesson_count = (+s.lesson_count || 0) + n; s.counted_until = nowS; changed = true;
      settleCycle(s, n > 0);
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
  function setupStudent(s, changed = true) {
    DB.payments = DB.payments.filter(p => !(p.student_id === s.id && p.source === 'initial'));
    if (s.calc === 'lessons') {
      if (!s.counted_until) s.counted_until = isoMin(new Date());
      s.lessons_paid = s.lessons_paid || 0; settleCycle(s, changed);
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
    let ids = DB.students.filter(s => s.teacher_id === tid && d.student_ids.includes(s.id)).map(s => s.id);
    if (d.kind === 'busy') { ids = []; d.link = ''; }
    const vals = { kind: d.kind, title: d.title || '', location: d.kind === 'busy' ? '' : (d.location || ''), start: d.start, duration: +d.duration, link: d.link, reminder: +d.reminder, repeat: d.repeat, repeat_until: d.repeat_until };
    if (eid == null) {
      eid = nextId('events'); DB.events.push({ id: eid, teacher_id: tid, ...vals });
    } else {
      const row = DB.events.find(e => e.id === eid), oldDay = row.start.slice(0, 10), oldRep = row.repeat;
      Object.assign(row, vals);
      if (row.start.slice(0, 10) !== oldDay || row.repeat !== oldRep) DB.event_cancels = DB.event_cancels.filter(x => x.event_id !== eid);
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
      row.repeat_until = isoDate(addDays(parseDate(occ), -7));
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
      s.lesson_count = Math.max(0, (+s.lesson_count || 0) + (on ? -1 : 1)); settleCycle(s, true);
    }
  }
  function setCancel(tid, eid, day, on) {
    const e = ownEvent(eid, tid);
    if (e.kind !== 'lecture') fail(400, 'يمكن إلغاء الحصص فقط');
    const first = e.start.slice(0, 10); day = day || first;
    let k; try { k = dayDiff(parseDate(day), parseDT(e.start)); } catch { fail(400, 'التاريخ غير صحيح'); }
    const valid = e.repeat === 'weekly'
      ? k >= 0 && k % 7 === 0 && (!e.repeat_until || day <= e.repeat_until) && !DB.event_exceptions.some(x => x.event_id === eid && x.day === day)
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

  /* ---------- settings / notifications / locations ---------- */
  /* fixed meeting links (v0.07): many per teacher, each with a name + URL.
     `permanent_link` is kept equal to the first link so data/backups made by older versions keep working. */
  const MAX_LINKS = 30;
  function settingsRow(tid) {
    let r = DB.settings.find(x => x.teacher_id === tid);
    if (!r) { r = { teacher_id: tid, default_reminder: 15, permanent_link: '' }; DB.settings.push(r); }
    if (!Array.isArray(r.links)) r.links = r.permanent_link ? [{ id: 1, name: 'رابط الاجتماع', url: r.permanent_link }] : []; // old single link -> first entry
    r.link_seq = Math.max(r.link_seq || 0, ...r.links.map(l => l.id), 0);
    return r;
  }
  const syncPerm = r => { r.permanent_link = r.links.length ? r.links[0].url : ''; };
  function cleanLink(d) {
    const name = String((d && d.name) || '').trim().slice(0, 60);
    let url = String((d && d.url) || '').trim();
    if (!name) fail(400, 'اسم الرابط مطلوب');
    if (!url) fail(400, 'الرابط مطلوب');
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = 'https://' + url;     // "meet.google.com/abc" -> https://meet.google.com/abc
    if (!/^https?:\/\/[^\s\/.]+\.[^\s]+$/i.test(url) && !/^https?:\/\/localhost(:\d+)?(\/\S*)?$/i.test(url)) fail(400, 'الرابط غير صحيح (مثال: https://meet.google.com/abc-defg-hij)');
    return { name, url };
  }
  const getLinks = tid => settingsRow(tid).links.map(l => ({ id: l.id, name: l.name, url: l.url }));
  function addLink(tid, d) {
    const r = settingsRow(tid), v = cleanLink(d);
    if (r.links.length >= MAX_LINKS) fail(400, `الحد الأقصى ${MAX_LINKS} رابطاً`);
    r.links.push({ id: ++r.link_seq, ...v }); syncPerm(r); return { ok: true, id: r.link_seq };
  }
  function editLink(tid, id, d) {
    const r = settingsRow(tid), l = r.links.find(x => x.id === id), v = cleanLink(d);
    if (!l) fail(404, 'الرابط غير موجود');
    Object.assign(l, v); syncPerm(r); return { ok: true };
  }
  function delLink(tid, id) { const r = settingsRow(tid); r.links = r.links.filter(x => x.id !== id); syncPerm(r); return { ok: true }; }
  const getSettings = tid => { const r = settingsRow(tid); return { default_reminder: r.default_reminder, permanent_link: r.permanent_link, links: getLinks(tid) }; };
  function putSettings(tid, d) { // links are changed only through /links
    const r = settingsRow(tid); r.default_reminder = +d.default_reminder;
    return { ok: true };
  }
  function notifications(tid) {
    const studs = studentsWithStatus(tid), now = new Date(), upcoming = [];
    const evs = eventsOut(eventsBetween(tid, now, new Date(now.getTime() + 2 * 3600e3)).filter(e => e.reminder > 0 && !e.cancelled));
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
      cancelled_days: DB.event_cancels.filter(x => x.event_id === e.id).map(x => x.day),
      exceptions: DB.event_exceptions.filter(x => x.event_id === e.id).map(x => x.day)
    }));
    const mine = DB.students.filter(s => s.teacher_id === tid);
    return {
      version: 2, exported_at: isoMin(new Date()).replace(/T(\d\d:\d\d)$/, 'T$1:00'),
      profile: { name: t.name, subject: t.subject, phone: t.phone },
      settings: DB.settings.filter(s => s.teacher_id === tid).map(s => ({ default_reminder: s.default_reminder, permanent_link: s.permanent_link, links: settingsRow(tid).links.map(l => ({ name: l.name, url: l.url })) })),
      locations: DB.locations.filter(l => l.teacher_id === tid).sort((a, b) => a.id - b.id).map(l => l.name),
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
          reminder: e.reminder ?? 15, repeat: e.repeat || 'none', repeat_until: e.repeat_until || '' });
        (e.student_ids || []).forEach(sid => { if (smap[sid] && !DB.event_students.some(x => x.event_id === id && x.student_id === smap[sid])) DB.event_students.push({ event_id: id, student_id: smap[sid] }); });
        (e.exceptions || []).forEach(day => { if (!DB.event_exceptions.some(x => x.event_id === id && x.day === day)) DB.event_exceptions.push({ event_id: id, day }); });
        (e.cancelled_days || []).forEach(day => { if (!DB.event_cancels.some(x => x.event_id === id && x.day === day)) DB.event_cancels.push({ event_id: id, day }); });
      }
      (d.locations || []).forEach(n => { if (!DB.locations.some(l => l.teacher_id === tid && l.name === n)) DB.locations.push({ id: nextId('locations'), teacher_id: tid, name: n }); });
      const st = (d.settings || [])[0];
      if (st) {
        putSettings(tid, st);
        const r = settingsRow(tid); r.links = []; r.link_seq = 0;       // restore the saved links (v1/v2 backups only have the single permanent_link)
        const list = Array.isArray(st.links) ? st.links : (st.permanent_link ? [{ name: 'رابط الاجتماع', url: st.permanent_link }] : []);
        list.forEach(l => { try { addLink(tid, l); } catch { /* skip an invalid entry */ } });
      }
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
  route('POST', '/students', c => {
    const t = current(c); checkStudent(c.body);
    const st = normStudent({ id: nextId('students'), teacher_id: t.id, parent_name: '', parent_phone: '', start_date: '', ...studentFields(c.body), created_at: isoDate(new Date()) });
    DB.students.push(st); setupStudent(st); save(); return { ok: true };
  });
  route('PUT', '/students/(?<id>\\d+)', c => {
    const t = current(c), sid = J(c, 'id'); ownStudent(sid, t.id); checkStudent(c.body);
    const st = DB.students.find(s => s.id === sid), wasLessons = st.calc === 'lessons', oldCount = st.lesson_count;
    Object.assign(st, studentFields(c.body));
    if (st.calc === 'lessons' && !wasLessons) st.counted_until = isoMin(new Date());
    setupStudent(st, !wasLessons || st.lesson_count !== oldCount); save(); return { ok: true };
  });
  route('DELETE', '/students/(?<id>\\d+)', c => { const t = current(c), sid = J(c, 'id'); ownStudent(sid, t.id); delStudent(sid); save(); return { ok: true }; });
  route('POST', '/students/(?<id>\\d+)/pay', c => {
    const t = current(c), sid = J(c, 'id'); ownStudent(sid, t.id);
    const s = studentsWithStatus(t.id, sid)[0];
    if (s.status === 'paid') fail(400, 'تم الدفع بالفعل');
    const amount = c.body && c.body.amount != null ? +c.body.amount : s.fee;
    if (s.calc === 'lessons') { // the payment covers one cycle: take it off the counter, keep the remainder for the next cycle
      const st = DB.students.find(x => x.id === sid), id = nextId('payments');
      DB.payments.push({ id, student_id: sid, month: 'L' + id, amount, paid_date: isoDate(new Date()), lessons: st.lessons_per, source: '' });
      // the student becomes "paid" at once. The payment history is only ever added to.
      // prepaid: pays for the cycle that is starting/running.  postpaid: pays a finished cycle (counter - N carries on) or, if paid early, the running one.
      const cnt = +st.lesson_count || 0, per = Math.floor(+st.lessons_per) || 8;
      if (st.pay_type === 'prepaid') { st.lesson_count = cnt >= per ? cnt - per : cnt; st.paid_cur = 1; }
      else if (cnt >= per) { st.lesson_count = cnt - per; st.paid_cur = 0; }
      else st.paid_cur = 1;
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
  route('GET', '/links', c => getLinks(current(c).id));
  route('POST', '/links', c => { const r = addLink(current(c).id, c.body); save(); return r; });
  route('PUT', '/links/(?<id>\\d+)', c => { const r = editLink(current(c).id, J(c, 'id'), c.body); save(); return r; });
  route('DELETE', '/links/(?<id>\\d+)', c => { const r = delLink(current(c).id, J(c, 'id')); save(); return r; });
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

  window.LocalAPI = { call, ready, ApiError, autoBackupIfDue, _debug: { get db() { return DB; }, paymentStatus, statusFor, monthlyStatus, processLessons, lessonsStatus, settleCycle, eventsBetween, expand, encryptWith, decryptEnvelope, deriveRaw, b64 } };
})();
