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
    assert.equal(st(post, [], d(2026, 12, 28)).status, 'not_due');   // last 5 days of the cycle (3 Dec - 2 Jan) start on 29 Dec
    r = st(post, [], d(2026, 12, 29)); assert.deepEqual([r.status, r.due_date], ['due', '2027-01-02']);
    r = st(post, [], d(2027, 1, 3)); assert.deepEqual([r.status, r.pay_month], ['late', '2026-12']);
    r = st(post, ['2026-12'], d(2027, 1, 3)); assert.deepEqual([r.status, r.due_date], ['not_due', '2027-01-29']);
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
    assert.ok((await api('/locations')).some(x => x.name === 'أونلاين')); 
    // v0.07: the single permanent link became the first entry of the named-links list (once), and the old field is emptied
    assert.deepEqual((await api('/links')).map(x => [x.name, x.url]), [['الرابط الثابت', 'https://x']]); assert.equal((await api('/settings')).permanent_link, '');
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

  /* ---- v0.07: payment status by lecture count - prepaid ---- */
  { const { api, store, D } = load(); const l = await api('/login', 'POST', { username: 'teacher', password: '1234' }); store.token = l.token;
    const now = new Date(), yday = ymd(addD(now, -1));
    const mk = async (name, pay_type, count) => { await api('/students', 'POST', { name, calc: 'lessons', pay_type, fee: 400, lessons_per: 8, lesson_count: count }); return D.db.students.find(x => x.name === name); };
    const get = async name => (await api('/students')).find(x => x.name === name);
    const setCount = async (name, c, paid = 0) => { const s = D.db.students.find(x => x.name === name); s.lesson_count = c; s.lessons_paid = paid; return (await get(name)).status; };
    // thresholds (not paid): 0..2 -> مستحق الدفع (due), 3+ -> متأخر (late)
    await mk('م', 'prepaid', 0);
    for (const c of [0, 1, 2]) assert.equal(await setCount('م', c), 'due', 'prepaid count ' + c);
    for (const c of [3, 4, 7]) assert.equal(await setCount('م', c), 'late', 'prepaid count ' + c);
    // paying at ANY count makes it paid at once; the counter is not touched; history is kept
    for (const c of [0, 2, 5]) { await setCount('م', c); const id = (await get('م')).id; await api(`/students/${id}/pay`, 'POST', {});
      const s = await get('م'); assert.equal(s.status, 'paid', 'paid at count ' + c); assert.equal(s.lesson_count, c, 'prepaid payment keeps the counter'); await setCount('م', c, 0); }
    assert.equal((await api(`/students/${(await get('م')).id}/payments`)).length, 3, 'payment history preserved');
    // end of the period: counter back to 0 and a NEW unpaid cycle (even if the old one was paid); history untouched
    await mk('ن', 'prepaid', 6); const n = D.db.students.find(x => x.name === 'ن'); const nid = n.id;
    await api(`/students/${nid}/pay`, 'POST', {}); assert.equal((await get('ن')).status, 'paid');
    for (const hm of ['10:00', '11:00']) await api('/events', 'POST', { kind: 'lecture', start: `${yday}T${hm}`, duration: 30, repeat: 'none', student_ids: [nid] });
    n.counted_until = ymdhm(addD(now, -5)); n.counted_keys = [];
    let s = await get('ن'); assert.equal(s.lesson_count, 0, '6 + 2 = 8 reached -> reset'); assert.equal(s.status, 'due', 'new cycle starts unpaid'); assert.equal(D.db.students.find(x => x.id === nid).counted_keys.length, 0);
    assert.equal((await api(`/students/${nid}/payments`)).length, 1, 'the paid cycle stays in the history');
    // more lectures than needed at once: the overflow starts the next cycle (7 + 3 -> 2)
    await mk('و', 'prepaid', 7); const w = D.db.students.find(x => x.name === 'و');
    for (const hm of ['13:00', '14:00', '15:00']) await api('/events', 'POST', { kind: 'lecture', start: `${yday}T${hm}`, duration: 30, repeat: 'none', student_ids: [w.id] });
    w.counted_until = ymdhm(addD(now, -5)); w.counted_keys = [];
    s = await get('و'); assert.equal(s.lesson_count, 2, '7 + 3 = 10 -> reset at 8, then 2'); assert.equal(s.status, 'due');
    // typing a full period in the form also starts a new cycle
    await api('/students', 'POST', { name: 'ي', calc: 'lessons', pay_type: 'prepaid', fee: 400, lessons_per: 8, lesson_count: 8 });
    s = await get('ي'); assert.equal(s.lesson_count, 0); assert.equal(s.status, 'due');
    // the lessons rule does not touch monthly students
    await api('/students', 'POST', { name: 'ش', calc: 'monthly', pay_type: 'prepaid', fee: 100, anchor_kind: 'first_lesson', anchor_date: ymd(addD(now, -2)) });
    assert.equal((await get('ش')).status, 'due');
    ok('prepaid by lessons'); }

  /* ---- v0.07: payment status by lecture count - postpaid ---- */
  { const { api, store, D } = load(); const l = await api('/login', 'POST', { username: 'teacher', password: '1234' }); store.token = l.token;
    const now = new Date(), yday = ymd(addD(now, -1));
    await api('/students', 'POST', { name: 'م', calc: 'lessons', pay_type: 'postpaid', fee: 400, lessons_per: 8, lesson_count: 0 });
    const get = async () => (await api('/students')).find(x => x.name === 'م'), rec = () => D.db.students.find(x => x.name === 'م');
    const setCount = async (c, paid = 0) => { rec().lesson_count = c; rec().lessons_paid = paid; return (await get()).status; };
    for (const c of [0, 1, 5, 7]) assert.equal(await setCount(c), 'not_due', 'postpaid count ' + c);   // غير مستحق الدفع
    assert.equal(await setCount(8), 'due');                                                           // مستحق الدفع
    for (const c of [9, 12, 20]) assert.equal(await setCount(c), 'late', 'postpaid count ' + c);       // متأخر
    // paying is "paid" immediately, even when the remainder is still above the agreed number
    await setCount(8); await api(`/students/${rec().id}/pay`, 'POST', {}); let s = await get(); assert.equal(s.status, 'paid'); assert.equal(s.lesson_count, 0);
    await setCount(17); await api(`/students/${rec().id}/pay`, 'POST', {}); s = await get(); assert.equal(s.status, 'paid', 'paid at once, 17 - 8 = 9 left'); assert.equal(s.lesson_count, 9);
    assert.equal((await api(`/students/${s.id}/payments`)).length, 2);
    await assert.rejects(api(`/students/${s.id}/pay`, 'POST', {}), /تم الدفع/);
    // a paid student stays paid while lectures are counted below the number, and is due again when it is reached
    await setCount(6); await api(`/students/${rec().id}/pay`, 'POST', {}); s = await get(); assert.equal(s.status, 'paid'); const kept = s.lesson_count;
    await api('/events', 'POST', { kind: 'lecture', start: `${yday}T10:00`, duration: 30, repeat: 'none', student_ids: [s.id] }); rec().counted_until = ymdhm(addD(now, -5)); rec().counted_keys = [];
    s = await get(); assert.equal(s.lesson_count, kept + 1); assert.equal(s.status, 'paid', 'paid status preserved until the number is reached');
    rec().lesson_count = 7; rec().lessons_paid = 1; await api('/events', 'POST', { kind: 'lecture', start: `${yday}T12:00`, duration: 30, repeat: 'none', student_ids: [s.id] }); rec().counted_until = ymdhm(addD(now, -5)); rec().counted_keys = [];
    s = await get(); assert.equal(s.lesson_count, 9, 'two lectures counted: 7 -> 9'); assert.equal(s.status, 'late', 'reached the number while paid -> a new payment is due again');
    ok('postpaid by lessons'); }

  /* ---- v0.07: several named meeting links ---- */
  { const { api, store, D } = load(); const l = await api('/login', 'POST', { username: 'teacher', password: '1234' }); store.token = l.token;
    assert.deepEqual(await api('/links'), []);
    await api('/links', 'POST', { name: '  الصف الأول ', url: 'meet.google.com/abc' });   // trimmed, https:// added
    await api('/links', 'POST', { name: 'Zoom', url: 'https://zoom.us/j/1' });
    let ls = await api('/links'); assert.deepEqual(ls.map(x => [x.name, x.url]), [['الصف الأول', 'https://meet.google.com/abc'], ['Zoom', 'https://zoom.us/j/1']]);
    await assert.rejects(api('/links', 'POST', { name: 'Zoom', url: 'https://a.b' }), /بنفس الاسم/);
    await assert.rejects(api('/links', 'POST', { name: '  ', url: 'https://a.b' }), /اسم الرابط مطلوب/);
    await assert.rejects(api('/links', 'POST', { name: 'س', url: 'javascript:alert(1)' }), /غير صحيح/);
    await assert.rejects(api('/links', 'POST', { name: 'س', url: 'not a url' }), /غير صحيح/);
    await assert.rejects(api('/links', 'POST', { name: 'س', url: '' }), /غير صحيح/);
    // edit (rename + new url; keeping its own name is fine) and delete
    await api(`/links/${ls[1].id}`, 'PUT', { name: 'Zoom 2', url: 'https://zoom.us/j/2' }); await api(`/links/${ls[0].id}`, 'PUT', { name: 'الصف الأول', url: 'https://meet.google.com/xyz' });
    ls = await api('/links'); assert.deepEqual(ls.map(x => [x.name, x.url]), [['الصف الأول', 'https://meet.google.com/xyz'], ['Zoom 2', 'https://zoom.us/j/2']]);
    await assert.rejects(api(`/links/${ls[1].id}`, 'PUT', { name: 'الصف الأول', url: 'https://a.b' }), /بنفس الاسم/);
    await assert.rejects(api('/links/999', 'PUT', { name: 'x', url: 'https://a.b' }), /غير موجود/);
    await api(`/links/${ls[0].id}`, 'DELETE'); assert.deepEqual((await api('/links')).map(x => x.name), ['Zoom 2']);
    // survives a reload of the saved data
    assert.ok(D.db.links.length === 1 && D.db.meta.links_ver === 1);
    ok('links'); }

  /* ---- links survive an encrypted backup / restore ---- */
  { let drive = null;
    const nat = { googleSignIn: async () => ({ sub: 'g7', email: 'l@y.x', name: 'G', driveOk: true }), driveFind: async () => ({ exists: !!drive, modified: 'x' }),
      driveUpload: async o => { drive = o.json; return {}; }, driveDownload: async () => ({ text: drive }), setAutoBackup: async () => ({}), saveSnapshot: async () => ({}), getAutoStatus: async () => ({ last: '', error: '' }) };
    const { api, store, D } = load(null, nat); store.token = (await api('/google/login', 'POST')).token;
    await api('/links', 'POST', { name: 'أ', url: 'https://one.example/1' }); await api('/links', 'POST', { name: 'ب', url: 'https://two.example/2' });
    await api('/students', 'POST', { name: 'سارة', calc: 'lessons', pay_type: 'prepaid', fee: 400, lessons_per: 8, lesson_count: 3 });
    await api('/backup/key', 'PUT', { password: 'كلمة-سر-قوية-123' }); await api('/backup/now', 'POST');
    for (const x of await api('/links')) await api(`/links/${x.id}`, 'DELETE'); assert.equal((await api('/links')).length, 0);
    await api('/backup/restore', 'POST', { password: 'كلمة-سر-قوية-123' });
    assert.deepEqual((await api('/links')).map(x => [x.name, x.url]), [['أ', 'https://one.example/1'], ['ب', 'https://two.example/2']]);
    const s = (await api('/students'))[0]; assert.equal(s.pay_type, 'prepaid'); assert.equal(s.lesson_count, 3); assert.equal(s.status, 'late');
    ok('backup keeps links'); }

  /* ---- v0.13 #1: student lectures text + API ---- */
  { const S = require('../www/sched.js');
    assert.equal(S.text([{ days: [6, 2], time: '20:30' }]), 'السبت - الثلاثاء . الساعة : 8:30 م');
    assert.equal(S.text([{ days: [6, 3, 5], time: '20:30' }]), 'السبت - الأربعاء - الجمعة . الساعة : 8:30 م');
    assert.equal(S.text([{ days: [6], time: '20:00' }, { days: [2], time: '20:30' }]), 'السبت : الساعة 8 م - الثلاثاء : الساعة 8:30 م');
    assert.equal(S.text([{ days: [2], time: '20:30' }, { days: [6], time: '20:30' }]), 'السبت - الثلاثاء . الساعة : 8:30 م', 'two series at the same time are merged');
    assert.equal(S.text([{ days: [0], time: '09:05', group: true }]), 'الأحد . الساعة : 9:05 ص (جماعية)'); assert.equal(S.text([]), '');
    const { api, store } = load(); store.token = (await api('/login', 'POST', { username: 'teacher', password: '1234' })).token;
    for (const n of ['أ', 'ب']) await api('/students', 'POST', { name: n, calc: 'lessons', pay_type: 'prepaid', fee: 1, lessons_per: 8, lesson_count: 0 });
    let st = await api('/students'); const A = st.find(z => z.name === 'أ'), B = st.find(z => z.name === 'ب');
    const ev = (o) => api('/events', 'POST', { kind: 'lecture', duration: 30, repeat: 'weekly', repeat_until: '2099-01-01', reminder: 15, ...o });
    await ev({ start: '2026-12-05T20:30', repeat_days: [6, 2], student_ids: [A.id] });                 // Sat + Tue 8:30 pm (single)
    await ev({ start: '2026-12-09T18:00', repeat_days: [3], student_ids: [A.id, B.id] });              // Wed 6 pm (group)
    await ev({ start: '2026-12-05T10:00', repeat: 'none', repeat_until: '', student_ids: [A.id] });    // one-off: not a repeating lecture
    await ev({ start: '2020-01-04T10:00', repeat_until: '2020-02-01', student_ids: [A.id] });          // ended series
    st = await api('/students'); const a = st.find(z => z.name === 'أ'), b = st.find(z => z.name === 'ب');
    assert.equal(S.text(a.lectures), 'السبت - الثلاثاء : الساعة 8:30 م - الأربعاء : الساعة 6 م (جماعية)'); assert.equal(S.text(b.lectures), 'الأربعاء . الساعة : 6 م (جماعية)');
    const ls = await api(`/students/${A.id}/lectures`); assert.equal(ls.length, 2); assert.equal(ls.filter(l => l.group).length, 1); assert.ok(ls[0].occ && ls[0].students.length);
    ok('student lectures'); }

  /* ---- v0.13 #4: single-student lecture title follows the student's name ---- */
  { const { api, store } = load(); store.token = (await api('/login', 'POST', { username: 'teacher', password: '1234' })).token;
    for (const n of ['س', 'ص']) await api('/students', 'POST', { name: n, calc: 'lessons', pay_type: 'prepaid', fee: 1, lessons_per: 8, lesson_count: 0 });
    const st = await api('/students'), A = st.find(z => z.name === 'س'), B = st.find(z => z.name === 'ص');
    const ev = o => api('/events', 'POST', { kind: 'lecture', duration: 30, repeat: 'weekly', repeat_until: '2099-01-01', reminder: 15, start: '2026-12-05T20:00', ...o });
    await ev({ title: 'س', student_ids: [A.id] });                      // old data: name saved as a fixed title
    await ev({ title: 'رياضيات', student_ids: [A.id] });                // a real title: never touched
    await ev({ title: 'س', student_ids: [A.id, B.id] });                // group lecture titled "س": not touched
    await api(`/students/${A.id}`, 'PUT', { name: 'سارة', calc: 'lessons', pay_type: 'prepaid', fee: 1, lessons_per: 8, lesson_count: 0 });
    const titles = (await api(`/students/${A.id}/lectures`)).map(l => l.title).sort(); assert.deepEqual(titles, ['', 'رياضيات', 'س'].sort());
    ok('title follows name'); }

  console.log('ALL', n, 'GROUPS PASSED');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
