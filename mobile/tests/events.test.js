// Run: node tests/events.test.js   (no dependencies)
// Weekly repeat on CHOSEN DAYS (e.g. Saturday + Monday + Wednesday at the same time), with cancel / delete-one /
// edit-this-and-following / backup, and the old "every 7 days" series still working.
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '../www/local-api.js'), 'utf8');
function load(fixed, native) {
  const store = {}, RealDate = Date;
  const FakeDate = fixed ? class extends RealDate { constructor(...a) { a.length ? super(...a) : super(fixed); } static now() { return new RealDate(fixed).getTime(); } } : Date;
  const ctx = { localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => store[k] = v, removeItem: k => delete store[k] },
    crypto: globalThis.crypto, console, TextEncoder, TextDecoder, atob, btoa, URLSearchParams, setTimeout, clearTimeout, JSON, Math, Date: FakeDate,
    Capacitor: { Plugins: native ? { MuallimiNative: native } : {} } };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(SRC, ctx);
  return { ctx, store, api: (...a) => ctx.LocalAPI.call(...a), D: ctx.LocalAPI._debug };
}
const FIXED = '2027-02-20T12:00:00';
async function session(native, fixed = FIXED) {
  const h = load(fixed, native); await new Promise(r => setTimeout(r, 50));
  const l = native ? await h.api('/google/login', 'POST') : await h.api('/login', 'POST', { username: 'teacher', password: '1234' });
  h.store.token = l.token; h.tid = +l.token; return h;
}
let groups = 0; const ok = name => { groups++; console.log('  ✓', name); };
// 2027-01-02 is a Saturday. JS weekday numbers: Sun 0, Mon 1, Tue 2, Wed 3, Thu 4, Fri 5, Sat 6
const SAT = 6, SUN = 0, MON = 1, TUE = 2, WED = 3, THU = 4, FRI = 5;
const list = async (api, a, b) => (await api(`/events?from=${a}T00:00&to=${b}T00:00`)).map(e => e.start.replace('T', ' ').slice(0, 16));
const mk = (api, o) => api('/events', 'POST', { kind: 'lecture', title: 'L', duration: 30, repeat: 'weekly', reminder: 15, ...o });

(async () => {
  /* ---- occurrences: Saturday + Monday + Wednesday, every week, same time ---- */
  { const { api, D } = await session();
    await mk(api, { start: '2027-01-02T10:00', repeat_days: [SAT, MON, WED] });
    const id = D.db.events[0].id;
    assert.deepEqual(D.db.events[0].repeat_days, [MON, WED, SAT], 'stored sorted');
    assert.deepEqual(await list(api, '2027-01-02', '2027-01-16'),
      ['2027-01-02 10:00', '2027-01-04 10:00', '2027-01-06 10:00', '2027-01-09 10:00', '2027-01-11 10:00', '2027-01-13 10:00']);
    assert.deepEqual(await list(api, '2026-12-27', '2027-01-02'), [], 'nothing before the first lecture (28 and 30 Dec were Mon/Wed)');
    assert.deepEqual(await list(api, '2027-03-01', '2027-03-08'), ['2027-03-01 10:00', '2027-03-03 10:00', '2027-03-06 10:00'], 'weeks later: still the same three days');
    // a week window starting mid-way, and a single-day window
    assert.deepEqual(await list(api, '2027-01-05', '2027-01-06'), []); assert.deepEqual(await list(api, '2027-01-06', '2027-01-07'), ['2027-01-06 10:00']);
    const ev = (await api('/events?from=2027-01-04T00:00&to=2027-01-05T00:00'))[0]; assert.equal(ev.id, id); assert.deepEqual(ev.repeat_days, [MON, WED, SAT], 'the days travel with the event');
    // "ends on" is inclusive
    await mk(api, { start: '2027-01-02T12:00', repeat_days: [SAT, MON, WED], repeat_until: '2027-01-11', title: 'U' });
    assert.deepEqual((await api('/events?from=2027-01-01T11:00&to=2027-01-20T00:00')).filter(e => e.title === 'U').map(e => e.start.slice(5, 10)), ['01-02', '01-04', '01-06', '01-09', '01-11']);
    ok('days: occurrences on the chosen weekdays, same time, until-date inclusive'); }

  /* ---- the first lecture is always a real occurrence ---- */
  { const { api, D } = await session();
    await mk(api, { start: '2027-01-03T09:00', repeat_days: [MON, WED] });          // 3 Jan is a Sunday -> first lecture Monday 4 Jan
    assert.equal(D.db.events[0].start, '2027-01-04T09:00');
    await mk(api, { start: '2027-01-03T09:00', repeat_days: [SUN], title: 'S' });   // Sunday itself is fine
    assert.equal(D.db.events[1].start, '2027-01-03T09:00');
    await mk(api, { start: '2027-01-08T09:00', repeat_days: [THU, TUE], title: 'T' });  // Friday -> next Tuesday 12 Jan
    assert.equal(D.db.events[2].start, '2027-01-12T09:00');
    // duplicates are removed, bad values refused, one-off lectures ignore the days
    await mk(api, { start: '2027-01-02T08:00', repeat_days: [WED, MON, MON, SAT], title: 'D' }); assert.deepEqual(D.db.events[3].repeat_days, [MON, WED, SAT]);
    await assert.rejects(mk(api, { start: '2027-01-02T08:00', repeat_days: [7] }), /غير صحيحة/); await assert.rejects(mk(api, { start: '2027-01-02T08:00', repeat_days: ['x'] }), /غير صحيحة/);
    await api('/events', 'POST', { kind: 'lecture', start: '2027-01-02T07:00', duration: 30, repeat: 'none', repeat_days: [MON, WED] }); assert.deepEqual(D.db.events[4].repeat_days, [], 'one-off: no days');
    ok('days: first lecture is a real occurrence, validation'); }

  /* ---- old series (no days saved) keep working exactly as before: every 7 days ---- */
  { const { api, D } = await session();
    await mk(api, { start: '2027-01-02T10:00' });                         // no repeat_days at all
    await mk(api, { start: '2027-01-04T11:00', repeat_days: [], title: 'E' }); // empty list = the weekday of the start date
    assert.deepEqual((await api('/events?from=2027-01-01T00:00&to=2027-01-20T00:00')).map(e => e.start.slice(0, 13)),
      ['2027-01-02T10', '2027-01-04T11', '2027-01-09T10', '2027-01-11T11', '2027-01-16T10', '2027-01-18T11']);
    D.db.events.forEach(e => delete e.repeat_days);                       // rows written by the old version have no such field
    assert.equal((await api('/events?from=2027-01-01T00:00&to=2027-01-20T00:00')).length, 6);
    ok('days: old series unchanged'); }

  /* ---- cancel one occurrence of a multi-day series (and the lesson counter) ---- */
  { const { api, D, tid } = await session(null, '2027-01-15T12:00:00');   // "now" = the end of the two weeks checked below
    await api('/students', 'POST', { name: 'ط', calc: 'lessons', pay_type: 'postpaid', fee: 1, lessons_per: 99, lesson_count: 0 });
    const sid = (await api('/students'))[0].id;
    await mk(api, { start: '2027-01-02T10:00', repeat_days: [SAT, MON, WED], student_ids: [sid] }); const id = D.db.events[0].id;
    await api(`/events/${id}/cancel?occ=2027-01-06`, 'POST');                         // Wednesday of the first week
    const cx = (await api('/events?from=2027-01-02T00:00&to=2027-01-16T00:00')).map(e => [e.start.slice(5, 10), e.cancelled]);
    assert.deepEqual(cx, [['01-02', false], ['01-04', false], ['01-06', true], ['01-09', false], ['01-11', false], ['01-13', false]], 'only that day is cancelled');
    await assert.rejects(api(`/events/${id}/cancel?occ=2027-01-05`, 'POST'), /غير موجود/);   // Tuesday: not one of the days
    await assert.rejects(api(`/events/${id}/cancel?occ=2026-12-30`, 'POST'), /غير موجود/);   // before the series started
    // the counter: each non-cancelled lecture of the two weeks counts once (6 lectures, one cancelled -> 5)
    const S = D.db.students[0]; S.counted_until = '2027-01-01T00:00'; S.counted_keys = []; S.skipped_keys = []; S.lesson_count = 0;
    D.processLessons(tid, new Date(2027, 0, 15, 12, 0)); assert.equal(S.lesson_count, 5);
    await api(`/events/${id}/cancel?occ=2027-01-06`, 'DELETE'); assert.equal(S.lesson_count, 6, 'restoring gives it back');
    // delete ONE occurrence: only that day disappears; deleting all removes the series
    await api(`/events/${id}?occ=2027-01-04&scope=one`, 'DELETE');
    assert.deepEqual(await list(api, '2027-01-02', '2027-01-10'), ['2027-01-02 10:00', '2027-01-06 10:00', '2027-01-09 10:00']);
    await api(`/events/${id}?occ=2027-01-04&scope=all`, 'DELETE'); assert.deepEqual(await list(api, '2027-01-02', '2027-03-01'), []);
    ok('days: cancel / restore / delete one, counter'); }

  /* ---- edit "this and following" ---- */
  { const { api, D } = await session();
    await mk(api, { start: '2027-01-02T10:00', repeat_days: [SAT, MON, WED] }); const id = D.db.events[0].id;
    // from Monday 11 Jan on: new time and different days (Tue + Sat)
    await api(`/events/${id}?occ=2027-01-11`, 'PUT', { kind: 'lecture', title: 'L', start: '2027-01-11T11:00', duration: 30, repeat: 'weekly', repeat_days: [TUE, SAT] });
    assert.deepEqual(await list(api, '2027-01-02', '2027-01-24'),
      ['2027-01-02 10:00', '2027-01-04 10:00', '2027-01-06 10:00', '2027-01-09 10:00',            // old series, untouched, ends the day before
       '2027-01-12 11:00', '2027-01-16 11:00', '2027-01-19 11:00', '2027-01-23 11:00']);         // new series: first lecture is Tue 12 Jan
    // edit on a day in the MIDDLE of a week (Wednesday): the Saturday and Monday of that week stay as they were
    const t = await session();
    await mk(t.api, { start: '2027-01-02T10:00', repeat_days: [SAT, MON, WED] }); const tid2 = t.D.db.events[0].id;
    await t.api(`/events/${tid2}?occ=2027-01-06`, 'PUT', { kind: 'lecture', title: 'L', start: '2027-01-06T15:00', duration: 30, repeat: 'weekly', repeat_days: [SAT, MON, WED] });
    assert.deepEqual(await list(t.api, '2027-01-02', '2027-01-14'), ['2027-01-02 10:00', '2027-01-04 10:00', '2027-01-06 15:00', '2027-01-09 15:00', '2027-01-11 15:00', '2027-01-13 15:00']);
    // edit the FIRST lecture: the whole series changes in place (days too); a cancelled day that is no longer an occurrence is forgotten
    const u = await session();
    await mk(u.api, { start: '2027-01-02T10:00', repeat_days: [SAT, MON, WED] }); const uid = u.D.db.events[0].id;
    await u.api(`/events/${uid}/cancel?occ=2027-01-04`, 'POST');
    await u.api(`/events/${uid}?occ=2027-01-02`, 'PUT', { kind: 'lecture', title: 'L', start: '2027-01-02T10:00', duration: 30, repeat: 'weekly', repeat_days: [SAT, TUE] });
    assert.deepEqual(await list(u.api, '2027-01-02', '2027-01-13'), ['2027-01-02 10:00', '2027-01-05 10:00', '2027-01-09 10:00', '2027-01-12 10:00']);
    assert.equal(u.D.db.event_cancels.length, 0, 'stale cancellation removed when the days change');
    // same days, only the title: the cancellation is kept
    const v = await session();
    await mk(v.api, { start: '2027-01-02T10:00', repeat_days: [SAT, MON] }); const vid = v.D.db.events[0].id;
    await v.api(`/events/${vid}/cancel?occ=2027-01-04`, 'POST');
    await v.api(`/events/${vid}?occ=2027-01-02`, 'PUT', { kind: 'lecture', title: 'renamed', start: '2027-01-02T10:00', duration: 30, repeat: 'weekly', repeat_days: [SAT, MON] });
    assert.equal(v.D.db.event_cancels.length, 1);
    ok('days: edit this-and-following / in place'); }

  /* ---- backup and restore carry the days ---- */
  { let drive = null;
    const nat = { googleSignIn: async () => ({ sub: 'g7', email: 'a@b.c', name: 'G', driveOk: true }), driveFind: async () => ({ exists: !!drive, modified: 'x' }),
      driveUpload: async o => { drive = o.json; return {}; }, driveDownload: async () => ({ text: drive }), setAutoBackup: async () => ({}), saveSnapshot: async () => ({}), getAutoStatus: async () => ({ last: '', error: '' }) };
    const { api, D } = await session(nat);
    await mk(api, { start: '2027-03-01T10:00', repeat_days: [MON, WED, SAT], title: 'back' }); const id = D.db.events[0].id;
    await api(`/events/${id}/cancel?occ=2027-03-03`, 'POST');
    await api('/backup/key', 'PUT', { password: 'كلمة-سر-قوية-123' }); await api('/backup/now', 'POST');
    await api(`/events/${id}?scope=all`, 'DELETE'); assert.equal((await api('/events?from=2027-03-01T00:00&to=2027-03-10T00:00')).length, 0);
    await api('/backup/restore', 'POST', { password: 'كلمة-سر-قوية-123' });
    const back = await api('/events?from=2027-03-01T00:00&to=2027-03-10T00:00');
    assert.deepEqual(back.map(e => [e.start.slice(5, 10), e.cancelled]), [['03-01', false], ['03-03', true], ['03-06', false], ['03-08', false]]);
    assert.deepEqual(back[0].repeat_days, [MON, WED, SAT]);
    ok('days: backup keeps the days'); }

  console.log(`\nALL ${groups} EVENT GROUPS PASSED`);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
