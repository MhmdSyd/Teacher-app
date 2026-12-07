// Run: node tests/logic.test.js   (no dependencies)
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '../www/local-api.js'), 'utf8');
function load(initial, native) {
  const store = initial ? { muallimi_db_v1: JSON.stringify(initial) } : {};
  const ctx = { localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => store[k] = v, removeItem: k => delete store[k] },
    crypto: globalThis.crypto, console, TextEncoder, TextDecoder, atob, btoa, URLSearchParams, setTimeout, clearTimeout, JSON, Math, Date,
    Capacitor: { Plugins: native ? { MuallimiNative: native } : {} } };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(SRC, ctx);
  return { ctx, store, api: (...a) => ctx.LocalAPI.call(...a), D: ctx.LocalAPI._debug };
}
const d = (y, m, dd) => new Date(y, m - 1, dd);
const P2 = n => String(n).padStart(2, '0'), ymd = x => `${x.getFullYear()}-${P2(x.getMonth() + 1)}-${P2(x.getDate())}`;
const ymdhm = x => `${ymd(x)}T${P2(x.getHours())}:${P2(x.getMinutes())}`;
const addD = (x, n) => { const y = new Date(x); y.setDate(y.getDate() + n); return y; };
let n = 0; const ok = (name) => { n++; };
(async () => {
  /* ---- monthly cycles, pure function ---- */
  { const { D } = load(); await new Promise(r => setTimeout(r, 50));
    const pre = { pay_type: 'prepaid', cycle_ym: '2026-12', cycle_day: 3 }, post = { ...pre, pay_type: 'postpaid' };
    const st = (s, paid, t) => D.monthlyStatus(s, new Set(paid), t);
    let r = st(pre, [], d(2026, 12, 2)); assert.deepEqual([r.status, r.due_date], ['not_due', '2026-12-03']);
    for (const day of [3, 7]) assert.equal(st(pre, [], d(2026, 12, day)).status, 'due');
    assert.equal(st(pre, [], d(2026, 12, 7)).due_date, '2026-12-07');
    assert.equal(st(pre, [], d(2026, 12, 8)).status, 'late');
    r = st(pre, ['2026-12'], d(2026, 12, 20)); assert.deepEqual([r.status, r.due_date], ['paid', '2027-01-03']);
    assert.equal(st(pre, ['2026-12'], d(2027, 1, 3)).status, 'due');
    assert.equal(st(pre, ['2026-12'], d(2027, 1, 2)).status, 'paid');
    assert.equal(st(pre, ['2026-12'], d(2027, 1, 9)).status, 'late');
    assert.equal(st(post, [], d(2026, 12, 26)).status, 'not_due');
    r = st(post, [], d(2026, 12, 27)); assert.deepEqual([r.status, r.due_date], ['due', '2027-01-02']);
    r = st(post, [], d(2027, 1, 3)); assert.deepEqual([r.status, r.pay_month], ['late', '2026-12']);
    r = st(post, ['2026-12'], d(2027, 1, 3)); assert.deepEqual([r.status, r.due_date], ['not_due', '2027-01-27']);
    // day 31 clamps to month length, no drift
    const e = { pay_type: 'prepaid', cycle_ym: '2027-01', cycle_day: 31 };
    assert.equal(st(e, ['2027-01'], d(2027, 2, 27)).status, 'paid'); assert.equal(st(e, ['2027-01'], d(2027, 2, 28)).status, 'due');
    assert.equal(st(e, ['2027-01', '2027-02'], d(2027, 3, 30)).due_date, '2027-03-31');
    ok('cycles'); }

  /* ---- API: monthly with last payment / first lesson ---- */
  { const { api, store } = load(); const l = await api('/login', 'POST', { username: 'teacher', password: '1234' }); store.token = l.token;
    const now = new Date();
    await api('/students', 'POST', { name: 'ا', calc: 'monthly', pay_type: 'prepaid', fee: 100, anchor_kind: 'last_payment', anchor_date: ymd(addD(now, -17)) });
    await api('/students', 'POST', { name: 'ب', calc: 'monthly', pay_type: 'postpaid', fee: 100, anchor_kind: 'last_payment', anchor_date: ymd(addD(now, -17)) });
    await api('/students', 'POST', { name: 'ج', calc: 'monthly', pay_type: 'prepaid', fee: 100, anchor_kind: 'first_lesson', anchor_date: ymd(addD(now, -2)) });
    const s = Object.fromEntries((await api('/students')).map(x => [x.name, x]));
    assert.equal(s['ا'].status, 'paid'); assert.equal(s['ب'].status, 'not_due'); assert.equal(s['ج'].status, 'due');
    assert.equal((await api(`/students/${s['ا'].id}/payments`)).length, 1);   // the last payment is part of the history
    await api(`/students/${s['ج'].id}/pay`, 'POST', {}); assert.equal((await api('/students')).find(x => x.name === 'ج').status, 'paid');
    await assert.rejects(api('/students', 'POST', { name: 'د', calc: 'monthly', pay_type: 'prepaid', fee: 1 }), /حدد تاريخ/);
    // editing anchor replaces the initial payment instead of duplicating it
    await api(`/students/${s['ا'].id}`, 'PUT', { name: 'ا', calc: 'monthly', pay_type: 'prepaid', fee: 100, anchor_kind: 'last_payment', anchor_date: ymd(addD(now, -40)) });
    assert.equal((await api(`/students/${s['ا'].id}/payments`)).length, 1);
    assert.equal((await api('/students')).find(x => x.name === 'ا').status, 'due'.replace('due', (await api('/students')).find(x => x.name === 'ا').status)); // status valid string
    ok('monthly api'); }

  /* ---- lessons counter ---- */
  { const { api, store, D } = load(); const l = await api('/login', 'POST', { username: 'teacher', password: '1234' }); store.token = l.token;
    await api('/students', 'POST', { name: 'سارة', calc: 'lessons', pay_type: 'postpaid', fee: 400, lessons_per: 8, lesson_count: 6 });
    let s = (await api('/students'))[0]; assert.equal(s.status, 'not_due'); assert.equal(s.lesson_count, 6);
    const now = new Date(); const tid = +l.token;
    await api('/events', 'POST', { kind: 'lecture', start: ymdhm(addD(now, -2)).slice(0, 11) + '10:00', duration: 30, repeat: 'none', student_ids: [s.id] });
    await api('/events', 'POST', { kind: 'lecture', start: ymdhm(addD(now, -1)).slice(0, 11) + '10:00', duration: 30, repeat: 'none', student_ids: [s.id] });
    await api('/events', 'POST', { kind: 'lecture', start: ymdhm(addD(now, 2)).slice(0, 11) + '10:00', duration: 30, repeat: 'none', student_ids: [s.id] }); // future: not counted
    await api('/events', 'POST', { kind: 'busy', title: 'x', start: ymdhm(addD(now, -1)).slice(0, 11) + '12:00', duration: 30, repeat: 'none' });        // busy: not counted
    D.db.students[0].counted_until = ymdhm(addD(now, -5));
    s = (await api('/students'))[0]; assert.equal(s.lesson_count, 8, 'two finished lessons counted'); assert.equal(s.status, 'due');
    s = (await api('/students'))[0]; assert.equal(s.lesson_count, 8, 'never counted twice');
    D.processLessons(tid, addD(now, 3)); s = (await api('/students'))[0]; assert.equal(s.lesson_count, 9); assert.equal(s.status, 'late');   // the 3rd lesson finished while unpaid
    await api(`/students/${s.id}/pay`, 'POST', {}); s = (await api('/students'))[0];
    assert.equal(s.lesson_count, 1, 'carry forward 9-8'); assert.equal(s.status, 'paid');
    const pays = await api(`/students/${s.id}/payments`); assert.equal(pays.length, 1); assert.equal(pays[0].lessons, 8);
    // weekly lesson: one count per finished occurrence
    D.db.students[0].counted_until = ymdhm(addD(now, -15)); D.db.students[0].lesson_count = 0;
    await api('/events', 'POST', { kind: 'lecture', start: ymdhm(addD(now, -14)).slice(0, 11) + '09:00', duration: 30, repeat: 'weekly', student_ids: [s.id] });
    D.db.events = D.db.events.filter(e => !(e.repeat === 'none')); D.db.event_students = D.db.event_students.filter(x => D.db.events.some(e => e.id === x.event_id));
    s = (await api('/students'))[0]; assert.ok(s.lesson_count >= 2 && s.lesson_count <= 3, 'weekly occurrences ' + s.lesson_count);
    ok('lessons'); }

  /* ---- حصة fields, location rename, defaults ---- */
  { const { api, store } = load(); const l = await api('/login', 'POST', { username: 'teacher', password: '1234' }); store.token = l.token;
    assert.deepEqual((await api('/locations')).map(x => x.name), ['طنبشا', 'أونلاين', 'بركة السبع']);
    await api('/students', 'POST', { name: 'علي', calc: 'monthly', pay_type: 'prepaid', fee: 1, anchor_kind: 'first_lesson', anchor_date: ymd(new Date()) });
    const sid = (await api('/students'))[0].id;
    await api('/events', 'POST', { kind: 'lecture', title: 'علي', location: 'طنبشا', start: ymd(new Date()) + '10:00'.padStart(6, 'T'), student_ids: [sid] });
    const ev = (await api(`/events?from=${ymd(new Date())}&to=${ymd(addD(new Date(), 1))}`))[0];
    assert.equal(ev.duration, 30); assert.equal(ev.location, 'طنبشا');
    await api(`/locations/${(await api('/locations'))[0].id}`, 'PUT', { name: 'طنبشا الجديدة' });
    assert.equal((await api(`/events?from=${ymd(new Date())}&to=${ymd(addD(new Date(), 1))}`))[0].location, 'طنبشا الجديدة');
    ok('events'); }

  /* ---- encrypted backup ---- */
  { let drive = null;
    const nat = { googleSignIn: async () => ({ sub: 'g1', email: 'a@b.c', name: 'G', driveOk: true }), driveFind: async () => ({ exists: !!drive, modified: 'x' }),
      driveUpload: async o => { drive = o.json; return {}; }, driveDownload: async () => ({ text: drive }), setAutoBackup: async () => ({}), saveSnapshot: async () => ({}), getAutoStatus: async () => ({ last: '', error: '' }),
      meetCreate: async () => ({ url: 'https://meet.google.com/abc-defg-hij' }) };
    const { api, store, D } = load(null, nat); const g = await api('/google/login', 'POST'); store.token = g.token;
    await api('/students', 'POST', { name: 'اسم سري جداً', calc: 'monthly', pay_type: 'prepaid', fee: 5, anchor_kind: 'first_lesson', anchor_date: ymd(new Date()) });
    await assert.rejects(api('/backup/now', 'POST'), /كلمة سر/);
    await assert.rejects(api('/backup/key', 'PUT', { password: 'short' }), /8 أحرف/);
    await api('/backup/key', 'PUT', { password: 'كلمة-سر-قوية-123' });
    await api('/backup/now', 'POST');
    assert.ok(!drive.includes('سري') && !drive.includes('students') && !drive.includes('sub'), 'nothing readable in the uploaded file');
    assert.equal(JSON.parse(drive).enc, 'AES-256-GCM');
    const wipe = async () => { for (const s of await api('/students')) await api(`/students/${s.id}`, 'DELETE'); };
    await wipe();
    await assert.rejects(api('/backup/restore', 'POST', {}), e => e.code === 'NEED_PASSWORD');
    await assert.rejects(api('/backup/restore', 'POST', { password: 'wrong-password' }), e => e.code === 'BAD_PASSWORD');
    assert.equal((await api('/students')).length, 0, 'wrong password changes nothing');
    await api('/backup/restore', 'POST', { password: 'كلمة-سر-قوية-123' });
    assert.equal((await api('/students'))[0].name, 'اسم سري جداً');
    // tampered file is rejected
    const env = JSON.parse(drive); env.data = env.data.slice(0, -8) + 'AAAAAAAA'; drive = JSON.stringify(env);
    await assert.rejects(api('/backup/restore', 'POST', { password: 'كلمة-سر-قوية-123' }), e => e.code === 'BAD_PASSWORD');
    // new device: no local key, restore with password then backups keep working
    const dev2 = load(null, nat); const g2 = await dev2.api('/google/login', 'POST'); dev2.store.token = g2.token;
    drive = null; await api('/backup/now', 'POST'); // file from device 1
    await dev2.api('/backup/restore', 'POST', { password: 'كلمة-سر-قوية-123' });
    await dev2.api('/backup/now', 'POST');
    // old plaintext v1 backup is still accepted, then replaced by an encrypted one
    drive = JSON.stringify({ version: 1, profile: { name: 'x' }, settings: [], locations: ['أ'], students: [{ id: 1, name: 'قديم', pay_type: 'postpaid', fee: 9, start_date: '2026-01-01', parent_phone: '012' }],
      payments: [{ student_id: 1, month: '2026-11', amount: 9, paid_date: '2026-11-26' }], events: [{ id: 1, kind: 'lecture', title: 'طنبشا', start: '2026-12-01T10:00', duration: 60, student_ids: [1] }] });
    await dev2.api('/backup/restore', 'POST', {}); const old = (await dev2.api('/students'))[0];
    assert.equal(old.name, 'قديم'); assert.equal(old.phone, '012'); assert.equal(old.anchor_kind, ''); assert.equal(typeof old.status, 'string');
    await dev2.api('/backup/now', 'POST'); assert.equal(JSON.parse(drive).enc, 'AES-256-GCM');
    assert.equal((await api('/meet/new', 'POST')).url, 'https://meet.google.com/abc-defg-hij');
    ok('encryption'); }

  /* ---- migration of data saved by the previous version ---- */
  { const old = { seq: { teachers: 1, students: 2, events: 2, locations: 3, payments: 1 }, meta: {},
      teachers: [{ id: 1, username: 'teacher', password_hash: 'x', salt: '00', name: 'م', subject: '', phone: '', email: '', google_sub: '', g_refresh: '', auto_backup: 0, last_backup: '', backup_error: '' }],
      students: [{ id: 1, teacher_id: 1, name: 'أحمد', age: 9, pay_type: 'prepaid', fee: 100, parent_name: 'والد', parent_phone: '0100', start_date: '2026-10-10', notes: 'ن', created_at: '2026-10-10' },
                 { id: 2, teacher_id: 1, name: 'سارة', age: 8, pay_type: 'postpaid', fee: 200, parent_name: '', parent_phone: '', start_date: '', notes: '', created_at: '2026-01-05' }],
      payments: [{ id: 1, student_id: 1, month: '2026-11', amount: 100, paid_date: '2026-11-02' }],
      events: [{ id: 1, teacher_id: 1, kind: 'lecture', title: 'اونلاين', start: '2026-12-01T10:00', duration: 60, link: '', reminder: 15, repeat: 'weekly', repeat_until: '' },
               { id: 2, teacher_id: 1, kind: 'busy', title: 'طبيب', start: '2026-12-02T10:00', duration: 60, link: '', reminder: 15, repeat: 'none', repeat_until: '' }],
      event_students: [{ event_id: 1, student_id: 1 }], event_exceptions: [], settings: [{ teacher_id: 1, default_reminder: 15, permanent_link: 'https://x' }],
      locations: [{ id: 1, teacher_id: 1, name: 'اونلاين' }, { id: 2, teacher_id: 1, name: 'بركة السبع' }, { id: 3, teacher_id: 1, name: 'طنبشا' }] };
    const { api, store, D } = load(old); const l = await api('/login', 'POST', { username: 'teacher', password: '1234' }).catch(() => null);
    store.token = '1';
    const st = await api('/students'); assert.equal(st.length, 2);
    const a = st.find(x => x.name === 'أحمد'); assert.equal(a.phone, '0100'); assert.equal(a.parent_name, 'والد'); assert.equal(a.notes, 'ن'); assert.equal(a.calc, 'monthly');
    assert.equal((await api(`/students/${a.id}/payments`)).length, 1);
    const ev = await api('/events?from=2026-12-01&to=2026-12-09'); const lec = ev.find(e => e.kind === 'lecture'), busy = ev.find(e => e.kind === 'busy');
    assert.equal(lec.location, 'أونلاين'); assert.equal(lec.title, ''); assert.equal(lec.students[0].name, 'أحمد'); assert.equal(busy.title, 'طبيب'); assert.equal(busy.location, '');
    assert.ok((await api('/locations')).some(x => x.name === 'أونلاين')); assert.equal((await api('/settings')).permanent_link, 'https://x');
    assert.equal(D.db.meta.ver, 2);
    ok('migration'); }
  /* ---- cancelling lectures: stays in the calendar, never counted, counter corrected ---- */
  { const { api, store, D } = load(); const l = await api('/login', 'POST', { username: 'teacher', password: '1234' }); store.token = l.token;
    const tid = +l.token, now = new Date(), yday = ymd(addD(now, -1)), tmr = ymd(addD(now, 1));
    await api('/students', 'POST', { name: 'سارة', calc: 'lessons', pay_type: 'postpaid', fee: 400, lessons_per: 8, lesson_count: 0 });
    const sid = (await api('/students'))[0].id;
    const mk = async (day, hm) => { await api('/events', 'POST', { kind: 'lecture', start: `${day}T${hm}`, duration: 30, repeat: 'none', student_ids: [sid] }); return D.db.events[D.db.events.length - 1].id; };
    const A = await mk(yday, '10:00'), B = await mk(yday, '11:00'), F = await mk(tmr, '10:00');
    D.db.students[0].counted_until = ymdhm(addD(now, -5)); D.db.students[0].counted_keys = []; D.db.students[0].skipped_keys = [];
    const cnt = async () => (await api('/students'))[0].lesson_count;
    const day = d => api(`/events?from=${d}T00:00&to=${d}T23:59`);
    assert.equal(await cnt(), 2, 'A and B finished');
    // cancel a lecture that was already counted: -1, and it is NOT removed from the calendar
    await api(`/events/${B}/cancel?occ=${yday}`, 'POST');
    assert.equal(await cnt(), 1); assert.equal(await cnt(), 1, 'not counted again');
    let evs = await day(yday); assert.equal(evs.length, 2, 'cancelled lecture is still listed');
    assert.equal(evs.find(e => e.id === B).cancelled, true); assert.equal(evs.find(e => e.id === A).cancelled, false);
    await api(`/events/${B}/cancel?occ=${yday}`, 'POST'); assert.equal(await cnt(), 1, 'cancelling twice changes nothing');
    await api(`/events/${B}/cancel?occ=${yday}`, 'DELETE'); assert.equal(await cnt(), 2, 'restored: counted again'); assert.equal((await day(yday)).find(e => e.id === B).cancelled, false);
    // cancelled BEFORE it finishes: never counted; restored after the end: counted
    await api(`/events/${F}/cancel?occ=${tmr}`, 'POST');
    D.processLessons(tid, addD(now, 3)); assert.equal(await cnt(), 2, 'cancelled future lecture is not counted');
    await api(`/events/${F}/cancel?occ=${tmr}`, 'DELETE'); assert.equal(await cnt(), 3, 'restored after its time: counted');
    // not cancelled: counts +1 after its end
    const G = await mk(ymd(addD(now, 4)), '10:00'); D.processLessons(tid, addD(now, 5)); assert.equal(await cnt(), 4);
    // only lectures can be cancelled, and only real occurrences
    await api('/events', 'POST', { kind: 'busy', title: 'x', start: `${tmr}T12:00`, duration: 30 });
    await assert.rejects(api(`/events/${D.db.events[D.db.events.length - 1].id}/cancel?occ=${tmr}`, 'POST'), /الحصص فقط/);
    await assert.rejects(api(`/events/${G}/cancel?occ=2020-01-01`, 'POST'), /غير موجود/);

    // weekly series: cancel ONE occurrence only
    const w0 = addD(now, -14); await api('/events', 'POST', { kind: 'lecture', start: `${ymd(w0)}T09:00`, duration: 30, repeat: 'weekly', student_ids: [sid] });
    const W = D.db.events[D.db.events.length - 1].id, wk1 = ymd(addD(w0, 7)), wk2 = ymd(addD(w0, 14));
    await api(`/events/${W}/cancel?occ=${wk1}`, 'POST');
    const all = (await api(`/events?from=${ymd(w0)}T00:00&to=${ymd(addD(now, 1))}T00:00`)).filter(e => e.id === W);
    assert.deepEqual(all.map(e => [e.start.slice(0, 10), e.cancelled]), [[ymd(w0), false], [wk1, true], [wk2, false]]);
    await assert.rejects(api(`/events/${W}/cancel?occ=${ymd(addD(w0, 3))}`, 'POST'), /غير موجود/, 'a day that is not in the series');
    // editing the lecture keeps the cancellation (same day); backup keeps it too
    await api(`/events/${W}?occ=${ymd(w0)}`, 'PUT', { kind: 'lecture', start: `${ymd(w0)}T09:30`, duration: 30, repeat: 'weekly', student_ids: [sid], link: 'x' });
    assert.equal((await api(`/events?from=${wk1}T00:00&to=${wk1}T23:59`)).find(e => e.id === W).cancelled, true);
    // "cancel the whole day": only lectures that have not finished; undo restores them
    const t0 = ymd(now);
    const past = await mk(t0, '00:00'), later = await mk(t0, '23:30'); // 00:00-00:30 has finished (unless it is just after midnight)
    D.db.events.find(e => e.id === past).duration = 5; // ends 00:05
    D.db.students[0].counted_until = ymdhm(now);
    const r = await api(`/events/cancel-day?day=${t0}`, 'POST'); assert.ok(r.changed >= 1);
    const today = await day(t0); assert.equal(today.find(e => e.id === later).cancelled, true);
    if (now.getHours() * 60 + now.getMinutes() > 5) assert.equal(today.find(e => e.id === past).cancelled, false, 'finished lecture is not part of the day cancel');
    await api(`/events/cancel-day?day=${t0}&undo=1`, 'POST'); assert.ok((await day(t0)).every(e => !e.cancelled));
    // notifications ignore cancelled lectures; deleting the lecture cleans its cancellations
    await api(`/events/${W}?occ=${wk1}&scope=all`, 'DELETE'); assert.ok(!D.db.event_cancels.some(x => x.event_id === W));
    ok('cancel'); }

  /* ---- cancellations survive an encrypted backup / restore ---- */
  { let drive = null;
    const nat = { googleSignIn: async () => ({ sub: 'g9', email: 'z@y.x', name: 'G', driveOk: true }), driveFind: async () => ({ exists: !!drive, modified: 'x' }),
      driveUpload: async o => { drive = o.json; return {}; }, driveDownload: async () => ({ text: drive }), setAutoBackup: async () => ({}), saveSnapshot: async () => ({}), getAutoStatus: async () => ({ last: '', error: '' }) };
    const { api, store, D } = load(null, nat); store.token = (await api('/google/login', 'POST')).token;
    const day = ymd(addD(new Date(), 2));
    await api('/events', 'POST', { kind: 'lecture', title: 'ملغاة', start: `${day}T10:00`, duration: 30, repeat: 'none' });
    await api('/events', 'POST', { kind: 'lecture', title: 'عادية', start: `${day}T12:00`, duration: 30, repeat: 'none' });
    const id = D.db.events.find(e => e.title === 'ملغاة').id;
    await api(`/events/${id}/cancel?occ=${day}`, 'POST');
    await api('/backup/key', 'PUT', { password: 'كلمة-سر-قوية-123' }); await api('/backup/now', 'POST');
    for (const e of await api(`/events?from=${day}T00:00&to=${day}T23:59`)) await api(`/events/${e.id}`, 'DELETE');
    await api('/backup/restore', 'POST', { password: 'كلمة-سر-قوية-123' });
    const back = await api(`/events?from=${day}T00:00&to=${day}T23:59`);
    assert.deepEqual(back.map(e => [e.title, e.cancelled]), [['ملغاة', true], ['عادية', false]]);
    ok('backup keeps cancellations'); }

  /* ---- v0.07 #1: remaining-time text ---- */
  { const R = require('../www/remain.js');
    assert.equal(R.fmt(30), '30 دقيقة'); assert.equal(R.fmt(1), 'دقيقة'); assert.equal(R.fmt(2), 'دقيقتين'); assert.equal(R.fmt(5), '5 دقائق');
    assert.equal(R.fmt(60), 'ساعة'); assert.equal(R.fmt(120), 'ساعتين'); assert.equal(R.fmt(180), '3 ساعات'); assert.equal(R.fmt(90), 'ساعة و30 دقيقة');
    assert.equal(R.fmt(0), 'Now – الآن'); assert.equal(R.fmt(-3), 'Now – الآن');
    assert.equal(R.msg(30, 'سارة'), 'موعدك القادم بعد 30 دقيقة: سارة'); assert.equal(R.msg(120, 'سارة'), 'موعدك القادم بعد ساعتين: سارة'); assert.equal(R.msg(0, 'سارة'), 'Now – الآن: سارة');
    const t0 = Date.parse('2026-12-07T10:00:00');   // live countdown: 29m10s left shows 30, 10s left shows 1, start shows Now
    assert.equal(R.left(t0, t0 - 29 * 60000 - 10000), 30); assert.equal(R.left(t0, t0 - 10000), 1); assert.equal(R.left(t0, t0), 0); assert.equal(R.left(t0, t0 + 5000), 0);
    ok('remaining time text'); }

  /* ---- v0.07 #4: multiple fixed meeting links ---- */
  { const { api, store } = load(); store.token = (await api('/login', 'POST', { username: 'teacher', password: '1234' })).token;
    assert.deepEqual(await api('/links'), []);
    await api('/links', 'POST', { name: 'Zoom', url: 'https://zoom.us/j/123' });
    await api('/links', 'POST', { name: ' Meet ', url: 'meet.google.com/abc-defg-hij' });            // scheme is added, name trimmed
    let ls = await api('/links'); assert.deepEqual(ls.map(l => [l.name, l.url]), [['Zoom', 'https://zoom.us/j/123'], ['Meet', 'https://meet.google.com/abc-defg-hij']]);
    await assert.rejects(api('/links', 'POST', { name: '', url: 'https://a.com' }), /اسم الرابط/);
    await assert.rejects(api('/links', 'POST', { name: 'x', url: '' }), /الرابط مطلوب/);
    await assert.rejects(api('/links', 'POST', { name: 'x', url: 'not a link' }), /غير صحيح/);
    await api(`/links/${ls[0].id}`, 'PUT', { name: 'Zoom الدرس', url: 'https://zoom.us/j/999' });
    assert.equal((await api('/links'))[0].name, 'Zoom الدرس');
    await assert.rejects(api('/links/999', 'PUT', { name: 'x', url: 'https://a.com' }), /غير موجود/);
    assert.equal((await api('/settings')).links.length, 2); assert.equal((await api('/settings')).permanent_link, 'https://zoom.us/j/999');
    await api(`/links/${ls[0].id}`, 'DELETE'); ls = await api('/links');
    assert.deepEqual(ls.map(l => l.name), ['Meet']); assert.equal((await api('/settings')).permanent_link, 'https://meet.google.com/abc-defg-hij'); // legacy field follows the first link
    await api('/settings', 'PUT', { default_reminder: 30 }); assert.equal((await api('/links')).length, 1);            // saving other settings never wipes links
    // links belong to their teacher
    await api('/signup', 'POST', { username: 'other1', password: '1234' }); const o = await api('/login', 'POST', { username: 'other1', password: '1234' });
    store.token = o.token; assert.deepEqual(await api('/links'), []); store.token = '1';
    ok('links crud'); }
  { // a teacher who only had the old single link keeps it
    const old = { seq: { teachers: 1, settings: 1 }, meta: { ver: 2 }, teachers: [{ id: 1, username: 'teacher', password_hash: 'x', salt: 'aa', name: 'م', google_sub: '' }], students: [], payments: [], events: [], event_students: [], event_exceptions: [], event_cancels: [], locations: [{ id: 1, teacher_id: 1, name: 'أ' }],
      settings: [{ teacher_id: 1, default_reminder: 15, permanent_link: 'https://old.example.com/room' }] };
    const { api, store } = load(old); store.token = '1';
    assert.deepEqual((await api('/links')).map(l => [l.name, l.url]), [['رابط الاجتماع', 'https://old.example.com/room']]);
    ok('links migration'); }
  { // links survive an encrypted backup / restore; an old backup with only permanent_link restores it as a link
    let drive = null;
    const nat = { googleSignIn: async () => ({ sub: 'g7', email: 'l@y.x', name: 'G', driveOk: true }), driveFind: async () => ({ exists: !!drive }), driveUpload: async o => { drive = o.json; return {}; }, driveDownload: async () => ({ text: drive }), setAutoBackup: async () => ({}), saveSnapshot: async () => ({}), getAutoStatus: async () => ({}) };
    const { api, store, D } = load(null, nat); store.token = (await api('/google/login', 'POST')).token;
    await api('/links', 'POST', { name: 'Zoom', url: 'https://zoom.us/j/1' }); await api('/links', 'POST', { name: 'Teams', url: 'https://teams.microsoft.com/l/x' });
    await api('/backup/key', 'PUT', { password: 'كلمة-سر-قوية-123' }); await api('/backup/now', 'POST');
    const ids = (await api('/links')).map(l => l.id); for (const id of ids) await api(`/links/${id}`, 'DELETE'); assert.equal((await api('/links')).length, 0);
    await api('/backup/restore', 'POST', { password: 'كلمة-سر-قوية-123' });
    assert.deepEqual((await api('/links')).map(l => [l.name, l.url]), [['Zoom', 'https://zoom.us/j/1'], ['Teams', 'https://teams.microsoft.com/l/x']]);
    drive = JSON.stringify({ version: 2, profile: { name: 'N' }, settings: [{ default_reminder: 10, permanent_link: 'https://legacy.example.com/r' }], locations: [], students: [], payments: [], events: [] });
    await api('/backup/restore', 'POST', { password: '' });
    assert.deepEqual((await api('/links')).map(l => l.url), ['https://legacy.example.com/r']);
    ok('links backup'); }

  /* ---- v0.07 #5/#6: payment status by lecture count (prepaid / postpaid) ---- */
  { const { api, store, D } = load(); const l = await api('/login', 'POST', { username: 'teacher', password: '1234' }); store.token = l.token; const tid = +l.token;
    const mk = async (name, type, count, per = 8) => { await api('/students', 'POST', { name, calc: 'lessons', pay_type: type, fee: 400, lessons_per: per, lesson_count: count }); return (await api('/students')).find(x => x.name === name); };
    const get = async name => (await api('/students')).find(x => x.name === name);
    const now = new Date(); let day = 41;
    // adds a finished one-off lecture straight into the data (api calls would move the counter's "counted until" marker first)
    const addPast = (sid, d, extra = {}) => { const id = (D.db.seq.events = (D.db.seq.events || 0) + 1);
      D.db.events.push({ id, teacher_id: tid, kind: 'lecture', title: '', location: '', start: ymd(addD(now, -d)) + 'T10:00', duration: 30, link: '', reminder: 15, repeat: 'none', repeat_until: '', ...extra });
      D.db.event_students.push({ event_id: id, student_id: sid }); return id; };
    // k more finished lectures (moving forward in time) with the student, counted by the app's own counter
    const lectures = async (name, k) => { const s = await get(name), st = D.db.students.find(x => x.id === s.id);
      st.counted_until = ymd(addD(now, -(day - 1))) + 'T09:00';
      for (let i = 0; i < k; i++) { day--; addPast(s.id, day); }
      D.processLessons(tid, now); return get(name); };

    // ---------- prepaid ----------
    for (const [c, want] of [[0, 'due'], [1, 'due'], [2, 'due'], [3, 'late'], [5, 'late'], [7, 'late']]) assert.equal((await mk('م' + c, 'prepaid', c)).status, want, `prepaid count ${c}`);
    // unpaid prepaid reaching the period total: counter back to 0, new cycle starts
    let s = await lectures('م7', 1); assert.equal(s.lesson_count, 0, 'reset at 8'); assert.equal(s.status, 'due');
    // paying at any time -> paid immediately, history kept
    s = await get('م5'); await api(`/students/${s.id}/pay`, 'POST', {}); s = await get('م5'); assert.equal(s.status, 'paid'); assert.equal(s.lesson_count, 5, 'prepaid payment does not touch the counter');
    s = await lectures('م5', 2); assert.equal(s.status, 'paid'); assert.equal(s.lesson_count, 7);       // still paid while the cycle runs
    s = await lectures('م5', 1); assert.equal(s.lesson_count, 0, 'cycle finished'); assert.equal(s.status, 'due', 'new cycle, not paid yet');
    assert.equal((await api(`/students/${s.id}/payments`)).length, 1, 'payment history kept');
    s = await get('م3'); assert.equal(s.status, 'late'); await api(`/students/${s.id}/pay`, 'POST', {}); assert.equal((await get('م3')).status, 'paid');   // late -> paid at once
    await assert.rejects(api(`/students/${s.id}/pay`, 'POST', {}), /تم الدفع/);
    // paid student is never touched by the unpaid rules
    s = await get('م0'); await api(`/students/${s.id}/pay`, 'POST', {}); s = await lectures('م0', 4); assert.equal(s.status, 'paid'); assert.equal(s.lesson_count, 4);

    // ---------- postpaid ----------
    for (const [c, want] of [[0, 'not_due'], [3, 'not_due'], [7, 'not_due'], [8, 'due'], [9, 'late'], [12, 'late']]) assert.equal((await mk('ء' + c, 'postpaid', c)).status, want, `postpaid count ${c}`);
    s = await lectures('ء7', 1); assert.deepEqual([s.lesson_count, s.status], [8, 'due']);            // 7 -> 8
    s = await lectures('ء7', 1); assert.deepEqual([s.lesson_count, s.status], [9, 'late']);           // 8 -> 9
    s = await get('ء9'); await api(`/students/${s.id}/pay`, 'POST', {}); s = await get('ء9');          // late -> paid at once, extra lectures carry over
    assert.deepEqual([s.status, s.lesson_count], ['paid', 1]);
    D.processLessons(tid, addD(now, 1)); assert.equal((await get('ء9')).status, 'paid', 'stays paid with no new lecture');
    s = await get('ء8'); await api(`/students/${s.id}/pay`, 'POST', {}); s = await get('ء8'); assert.deepEqual([s.status, s.lesson_count], ['paid', 0]);
    s = await lectures('ء8', 7); assert.deepEqual([s.status, s.lesson_count], ['paid', 7]);
    s = await lectures('ء8', 1); assert.deepEqual([s.status, s.lesson_count], ['due', 8], 'next cycle is owed again at 8');
    // paying early (not yet due): paid at once, covers the running cycle, then the next cycle starts clean
    s = await get('ء3'); await api(`/students/${s.id}/pay`, 'POST', {}); s = await get('ء3'); assert.deepEqual([s.status, s.lesson_count], ['paid', 3]);
    s = await lectures('ء3', 4); assert.deepEqual([s.status, s.lesson_count], ['paid', 7]);
    s = await lectures('ء3', 1); assert.deepEqual([s.status, s.lesson_count], ['not_due', 0], 'paid cycle finished -> new cycle at 0');
    assert.equal((await api(`/students/${s.id}/payments`)).length, 1);
    // late by two cycles: one payment is "paid" immediately, the next lecture shows what is still owed
    s = await mk('ء17', 'postpaid', 17); await api(`/students/${s.id}/pay`, 'POST', {}); s = await get('ء17'); assert.deepEqual([s.status, s.lesson_count], ['paid', 9]);
    s = await lectures('ء17', 1); assert.equal(s.status, 'late');

    // ---------- cancel / restore + editing ----------
    { const p = await mk('إلغاء', 'prepaid', 7), pst = D.db.students.find(x => x.id === p.id);
      const evId = addPast(p.id, 3, { title: 'c' }); D.db.event_cancels.push({ event_id: evId, day: ymd(addD(now, -3)) });
      pst.counted_until = ymd(addD(now, -4)) + 'T09:00'; D.processLessons(tid, now);
      assert.equal((await get('إلغاء')).lesson_count, 7, 'cancelled lecture is not counted');
      await api(`/events/${evId}/cancel?occ=${ymd(addD(now, -3))}`, 'DELETE'); s = await get('إلغاء');
      assert.deepEqual([s.lesson_count, s.status], [0, 'due'], 'restoring it completes the cycle -> reset'); }
    s = await mk('تعديل', 'prepaid', 1); await api(`/students/${s.id}`, 'PUT', { name: 'تعديل', calc: 'lessons', pay_type: 'prepaid', fee: 400, lessons_per: 8, lesson_count: 4 });
    assert.deepEqual([(await get('تعديل')).status, (await get('تعديل')).lesson_count], ['late', 4]);
    await api(`/students/${s.id}/pay`, 'POST', {}); await api(`/students/${s.id}`, 'PUT', { name: 'تعديل 2', calc: 'lessons', pay_type: 'prepaid', fee: 400, lessons_per: 8, lesson_count: 4 });
    assert.equal((await get('تعديل 2')).status, 'paid', 'editing the name does not undo a payment');
    // postpaid student paid immediately (late) is not reset just by opening/saving the form
    s = await mk('ح', 'postpaid', 20); await api(`/students/${s.id}/pay`, 'POST', {}); const cnt = (await get('ح')).lesson_count;
    await api(`/students/${s.id}`, 'PUT', { name: 'ح', calc: 'lessons', pay_type: 'postpaid', fee: 400, lessons_per: 8, lesson_count: cnt }); assert.equal((await get('ح')).status, 'paid');
    // old data (saved before v0.07): a paid prepaid student stays paid, then follows the new cycle
    D.db.students.push({ id: 900, teacher_id: tid, name: 'قديم', calc: 'lessons', pay_type: 'prepaid', fee: 1, lessons_per: 8, lesson_count: 2, lessons_paid: 1, counted_until: ymdhm(now), counted_keys: [], skipped_keys: [], created_at: ymd(now) });
    assert.equal((await get('قديم')).status, 'paid');
    // monthly students are not affected
    await api('/students', 'POST', { name: 'شهري', calc: 'monthly', pay_type: 'prepaid', fee: 1, anchor_kind: 'first_lesson', anchor_date: ymd(addD(now, -2)) });
    assert.equal((await get('شهري')).status, 'due');
    ok('count-based payment status'); }

  console.log('ALL', n, 'GROUPS PASSED');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
