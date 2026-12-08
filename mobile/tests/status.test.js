// Run: node tests/status.test.js   (no dependencies)
// The 4 payment-status scenarios, one group each:
//   S1 مقدم + شهري      S2 مقدم + عدد الحصص      S3 مؤخر + عدد الحصص      S4 مؤخر + شهري
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const SRC = fs.readFileSync(path.join(__dirname, '../www/local-api.js'), 'utf8');
function load(fixed) {   // fixed = ISO string: freezes "today" inside the app (deterministic API-level tests)
  const store = {}, RealDate = Date;
  const FakeDate = fixed ? class extends RealDate { constructor(...a) { a.length ? super(...a) : super(fixed); } static now() { return new RealDate(fixed).getTime(); } } : Date;
  const ctx = { localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => store[k] = v, removeItem: k => delete store[k] },
    crypto: globalThis.crypto, console, TextEncoder, TextDecoder, atob, btoa, URLSearchParams, setTimeout, clearTimeout, JSON, Math, Date: FakeDate, Capacitor: { Plugins: {} } };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(SRC, ctx);
  return { ctx, store, api: (...a) => ctx.LocalAPI.call(...a), D: ctx.LocalAPI._debug };
}
const d = (y, m, dd) => new Date(y, m - 1, dd);
const P2 = n => String(n).padStart(2, '0'), ymd = x => `${x.getFullYear()}-${P2(x.getMonth() + 1)}-${P2(x.getDate())}`;
const addD = (x, n) => { const y = new Date(x); y.setDate(y.getDate() + n); return y; };
const ymdhm = x => `${ymd(x)}T${P2(x.getHours())}:${P2(x.getMinutes())}`;
const FIXED = '2027-01-30T12:00:00', fixedNow = () => new Date(2027, 0, 30, 12, 0, 0);   // groups that depend on the time of day run on a frozen clock
let groups = 0; const ok = name => { groups++; console.log('  ✓', name); };

async function session(fixed) {
  const h = load(fixed); await new Promise(r => setTimeout(r, 50));
  const l = await h.api('/login', 'POST', { username: 'teacher', password: '1234' }); h.store.token = l.token; h.tid = +l.token;
  return h;
}

(async () => {
  /* =====================================================================
     S1  مقدم + شهري  (prepaid + monthly)
     - first 5 days of the cycle: due, after that: late (unpaid)
     - paid -> paid immediately (for the whole cycle)
     - cycles follow the reference date (first lesson / last payment) month by month - never a fixed 28/30 days
     ===================================================================== */
  { const { D } = await session();
    const st = (s, paid, t) => D.monthlyStatus(s, new Set(paid), t);
    const pre = { pay_type: 'prepaid', cycle_ym: '2027-03', cycle_day: 10 };        // reference date = 10 March
    // before the reference date nothing is owed yet
    assert.equal(st(pre, [], d(2027, 3, 9)).status, 'not_due');
    // days 1..5 of the cycle -> due; day 6 -> late
    for (const day of [10, 11, 12, 13, 14]) assert.equal(st(pre, [], d(2027, 3, day)).status, 'due', 'day ' + (day - 9));
    assert.equal(st(pre, [], d(2027, 3, 14)).due_date, '2027-03-14', 'due until the 5th day');
    for (const day of [15, 16, 25, 31]) assert.equal(st(pre, [], d(2027, 3, day)).status, 'late', 'day ' + (day - 9));
    assert.equal(st(pre, [], d(2027, 4, 9)).status, 'late', 'still the first cycle on 9 April');
    // paid -> paid for the whole cycle, on any day (also when it was already late)
    for (const day of [10, 12, 15, 31]) assert.equal(st(pre, ['2027-03'], d(2027, 3, day)).status, 'paid');
    // the cycle is a calendar month from the reference date: 10 Mar -> 10 Apr (a fixed 30 days would end on 9 Apr)
    assert.equal(st(pre, ['2027-03'], d(2027, 4, 9)).status, 'paid');
    let r = st(pre, ['2027-03'], d(2027, 4, 10)); assert.deepEqual([r.status, r.pay_month, r.cycle_start], ['due', '2027-04', '2027-04-10'], 'new cycle starts on the 10th, unpaid again');
    assert.equal(st(pre, ['2027-03'], d(2027, 4, 15)).status, 'late');
    assert.equal(st(pre, ['2027-03', '2027-04'], d(2027, 4, 15)).status, 'paid');
    // reference date on the 31st: no drift, cycles end up on the real month ends (Jan 31 -> Feb 28 -> Mar 31 -> Apr 30)
    const e = { pay_type: 'prepaid', cycle_ym: '2027-01', cycle_day: 31 };
    assert.equal(st(e, ['2027-01'], d(2027, 2, 27)).status, 'paid');
    r = st(e, ['2027-01'], d(2027, 2, 28)); assert.deepEqual([r.status, r.cycle_start], ['due', '2027-02-28']);
    assert.equal(st(e, ['2027-01'], d(2027, 3, 4)).status, 'due');  assert.equal(st(e, ['2027-01'], d(2027, 3, 5)).status, 'late');
    r = st(e, ['2027-01', '2027-02'], d(2027, 3, 30)); assert.deepEqual([r.status, r.cycle_start], ['paid', '2027-02-28']);
    r = st(e, ['2027-01', '2027-02'], d(2027, 3, 31)); assert.deepEqual([r.status, r.cycle_start], ['due', '2027-03-31']);
    r = st(e, ['2027-01', '2027-02', '2027-03'], d(2027, 4, 30)); assert.equal(r.cycle_start, '2027-04-30');
    // leap year: 29 Jan reference -> 29 Feb 2028
    const lp = { pay_type: 'prepaid', cycle_ym: '2028-01', cycle_day: 29 };
    assert.equal(st(lp, ['2028-01'], d(2028, 2, 28)).status, 'paid'); assert.equal(st(lp, ['2028-01'], d(2028, 2, 29)).status, 'due');
    ok('S1 مقدم + شهري: pure rules'); }

  { // through the app (API): the reference date is what the teacher typed, payment -> paid immediately, history kept
    const { api, D, tid } = await session(); const now = new Date();
    // first lesson 10 days ago, never paid -> cycle day 11 -> late
    await api('/students', 'POST', { name: 'أ', calc: 'monthly', pay_type: 'prepaid', fee: 150, anchor_kind: 'first_lesson', anchor_date: ymd(addD(now, -10)) });
    // first lesson 2 days ago -> still inside the first 5 days -> due
    await api('/students', 'POST', { name: 'ب', calc: 'monthly', pay_type: 'prepaid', fee: 150, anchor_kind: 'first_lesson', anchor_date: ymd(addD(now, -2)) });
    // last payment 3 days ago -> that cycle is already paid
    await api('/students', 'POST', { name: 'ج', calc: 'monthly', pay_type: 'prepaid', fee: 150, anchor_kind: 'last_payment', anchor_date: ymd(addD(now, -3)) });
    const by = async () => Object.fromEntries((await api('/students')).map(s => [s.name, s]));
    let s = await by();
    assert.equal(s['أ'].status, 'late'); assert.equal(s['ب'].status, 'due'); assert.equal(s['ج'].status, 'paid');
    assert.equal((await api('/notifications')).late.length, 1, 'one late student');
    // pay the late one: paid immediately, a payment record is kept, the late alert is gone
    await api(`/students/${s['أ'].id}/pay`, 'POST', { amount: 150 });
    s = await by(); assert.equal(s['أ'].status, 'paid'); assert.equal((await api('/notifications')).late.length, 0);
    const hist = await api(`/students/${s['أ'].id}/payments`); assert.equal(hist.length, 1); assert.equal(hist[0].amount, 150);
    await assert.rejects(api(`/students/${s['أ'].id}/pay`, 'POST', {}), /تم الدفع بالفعل/);
    // pay the due one too; the already-paid student keeps his paid status and his initial payment
    await api(`/students/${s['ب'].id}/pay`, 'POST', {}); s = await by();
    assert.equal(s['ب'].status, 'paid'); assert.equal(s['ج'].status, 'paid'); assert.equal((await api(`/students/${s['ج'].id}/payments`)).length, 1);
    ok('S1 مقدم + شهري: through the API (pay -> paid immediately, history kept)'); }

  /* =====================================================================
     S2  مقدم + عدد الحصص  (prepaid + number of lectures), cycle = 8 lectures
     - counter 0,1 -> due ; 2 -> due (grace, see PREPAID_GRACE) ; more than 2 -> late   (unpaid students only)
     - counter reaches the cycle total -> reset to 0, new unpaid cycle
     - paid -> paid immediately and stays paid until the cycle is over
     ===================================================================== */
  { const { api, D, tid } = await session(FIXED); const now = fixedNow(), N = 8;
    await api('/students', 'POST', { name: 'س', calc: 'lessons', pay_type: 'prepaid', fee: 400, lessons_per: N, lesson_count: 0 });
    const sid = (await api('/students'))[0].id;
    // 12 finished one-off lectures (the last 12 days, 10:00) so the counter can be driven day by day
    const ids = [];
    for (let k = 12; k >= 1; k--) { await api('/events', 'POST', { kind: 'lecture', start: `${ymd(addD(now, -k))}T10:00`, duration: 30, repeat: 'none', student_ids: [sid] }); ids.push(D.db.events[D.db.events.length - 1].id); }
    const S = () => D.db.students.find(x => x.id === sid);
    const reset = () => { Object.assign(S(), { counted_until: ymdhm(addD(now, -13)), lesson_count: 0, lessons_paid: 0, counted_keys: [], skipped_keys: [] }); };
    const run = days => D.processLessons(tid, new Date(now.getTime() - days * 86400000 + 3600e3 * 2)); // process up to day `-days` at 12:00
    const stat = async () => (await api('/students'))[0].status;   // goes through the API: status derived from the stored counter
    // unpaid student: walk the counter 0 -> 7, one lecture at a time
    reset(); const seen = [];
    for (let k = 12; k >= 5; k--) { run(k); seen.push([S().lesson_count, D.statusFor(S(), new Set(), new Date()).status]); }
    assert.deepEqual(seen, [[1, 'due'], [2, 'due'], [3, 'late'], [4, 'late'], [5, 'late'], [6, 'late'], [7, 'late'], [0, 'due']], 'counter 1..7 then the 8th lecture resets it to 0 (new cycle -> due)');
    // counter 0 is "due" (prepaid is paid before the lectures)
    reset(); assert.equal(D.statusFor(S(), new Set(), now).status, 'due');
    // reaching the cycle total (8th lecture) resets the counter to 0 and starts a new unpaid cycle: due again
    reset(); run(5);  // lectures of days -12..-5 = 8 lectures
    assert.equal(S().lesson_count, 0, 'counter reset to 0 at the end of the cycle'); assert.equal(S().lessons_paid, 0);
    assert.equal(D.statusFor(S(), new Set(), now).status, 'due', 'new cycle: unpaid, counter 0 -> due');
    run(4); assert.equal(S().lesson_count, 1, 'next cycle counts from 0 again');
    // a 9th lecture inside one processing batch keeps the extra lecture for the new cycle
    reset(); run(4); assert.equal(S().lesson_count, 1, '9 lectures = one full cycle + 1');
    ok('S2 مقدم + حصص: thresholds and reset'); }

  { // payment: paid immediately, counter untouched, stays paid until the cycle ends, history kept; paid students are not re-evaluated by the counter
    const { api, D, tid } = await session(FIXED); const now = fixedNow();
    await api('/students', 'POST', { name: 'ص', calc: 'lessons', pay_type: 'prepaid', fee: 400, lessons_per: 8, lesson_count: 5 });  // 5 lectures in, unpaid -> late
    await api('/students', 'POST', { name: 'ض', calc: 'lessons', pay_type: 'prepaid', fee: 400, lessons_per: 8, lesson_count: 0 });  // fresh -> due
    const by = async () => Object.fromEntries((await api('/students')).map(x => [x.name, x]));
    let s = await by(); assert.equal(s['ص'].status, 'late'); assert.equal(s['ض'].status, 'due');
    await api(`/students/${s['ص'].id}/pay`, 'POST', { amount: 400 });
    s = await by(); assert.equal(s['ص'].status, 'paid', 'paid immediately even though the counter (5) is above 2'); assert.equal(s['ص'].lesson_count, 5, 'counter unchanged');
    assert.equal((await api(`/students/${s['ص'].id}/payments`)).length, 1);
    await assert.rejects(api(`/students/${s['ص'].id}/pay`, 'POST', {}), /تم الدفع بالفعل/);
    // the paid student stays paid while the counter goes on (6, 7) ...
    const st = D.db.students.find(x => x.id === s['ص'].id); st.lesson_count = 7;
    assert.equal((await by())['ص'].status, 'paid');
    // ... and when the cycle ends (8th lecture) he starts a new unpaid cycle: counter 0 -> due; old payment stays in history
    st.lesson_count = 8; st.counted_until = ymdhm(addD(now, -1));   // 8th lecture finishes today
    await api('/events', 'POST', { kind: 'lecture', start: `${ymd(addD(now, -1))}T12:00`, duration: 30, repeat: 'none', student_ids: [st.id] });
    st.lesson_count = 7; st.counted_until = ymdhm(addD(now, -2)); D.processLessons(tid, now);
    s = await by(); assert.equal(s['ص'].lesson_count, 0); assert.equal(s['ص'].status, 'due');
    assert.equal((await api(`/students/${s['ص'].id}/payments`)).length, 1, 'payment history is preserved');
    // a student typed in with a full period (8 of 8) starts a new cycle straight away
    await api('/students', 'POST', { name: 'ط', calc: 'lessons', pay_type: 'prepaid', fee: 1, lessons_per: 8, lesson_count: 8 });
    s = await by(); assert.equal(s['ط'].lesson_count, 0); assert.equal(s['ط'].status, 'due');
    ok('S2 مقدم + حصص: payment, paid stays paid, history kept'); }

  /* =====================================================================
     S3  مؤخر + عدد الحصص  (postpaid + number of lectures), cycle = 8 lectures
     - 0..7 -> not due ; exactly 8 -> due ; 9 and above -> late   (unpaid students)
     - paid -> paid immediately
     ===================================================================== */
  { const { D } = await session(); const N = 8, now = new Date();
    const st = (c, extra = {}) => D.statusFor({ calc: 'lessons', pay_type: 'postpaid', lessons_per: N, lesson_count: c, lessons_paid: 0, ...extra }, new Set(), now).status;
    for (let c = 0; c <= 7; c++) assert.equal(st(c), 'not_due', 'count ' + c);
    assert.equal(st(8), 'due'); for (const c of [9, 10, 15, 30]) assert.equal(st(c), 'late', 'count ' + c);
    // a different cycle size follows the same rule (e.g. 12 lectures)
    assert.equal(st(11, { lessons_per: 12 }), 'not_due'); assert.equal(st(12, { lessons_per: 12 }), 'due'); assert.equal(st(13, { lessons_per: 12 }), 'late');
    // a paid student is "paid" while the flag is set, whatever the counter says
    for (const c of [0, 3, 7]) assert.equal(st(c, { lessons_paid: 1 }), 'paid');
    ok('S3 مؤخر + حصص: thresholds'); }

  { const { api, D, tid } = await session(FIXED); const now = fixedNow(), N = 8;
    for (const [name, c] of [['a', 0], ['b', 7], ['c', 8], ['d', 9], ['e', 3]])
      await api('/students', 'POST', { name, calc: 'lessons', pay_type: 'postpaid', fee: 500, lessons_per: N, lesson_count: c });
    const by = async () => Object.fromEntries((await api('/students')).map(x => [x.name, x]));
    let s = await by();
    assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map(k => s[k].status), ['not_due', 'not_due', 'due', 'late', 'not_due']);
    // pay "due" (8): paid immediately, counter back to 0
    await api(`/students/${s.c.id}/pay`, 'POST', { amount: 500 }); s = await by();
    assert.equal(s.c.status, 'paid'); assert.equal(s.c.lesson_count, 0);
    // pay "late" (9): paid immediately, the extra lecture is carried into the next cycle
    await api(`/students/${s.d.id}/pay`, 'POST', { amount: 500 }); s = await by();
    assert.equal(s.d.status, 'paid'); assert.equal(s.d.lesson_count, 1);
    // pay early ("not due", 3): payment still gives paid immediately
    await api(`/students/${s.e.id}/pay`, 'POST', {}); s = await by(); assert.equal(s.e.status, 'paid');
    // the others (unpaid, not due) are untouched
    assert.equal(s.a.status, 'not_due'); assert.equal(s.b.status, 'not_due');
    // history kept, no double payment
    assert.equal((await api(`/students/${s.c.id}/payments`)).length, 1); await assert.rejects(api(`/students/${s.c.id}/pay`, 'POST', {}), /تم الدفع بالفعل/);
    // after the payment the student stays "paid" until the NEXT cycle reaches the agreed number: then due, then late.
    // (time is simulated by calling processLessons directly - every api() call would process up to the real "now")
    const c = D.db.students.find(x => x.id === s.c.id);
    for (let k = 9; k >= 1; k--)                                                    // 9 finished lectures: days -9 .. -1
      await api('/events', 'POST', { kind: 'lecture', start: `${ymd(addD(now, -k))}T10:00`, duration: 30, repeat: 'none', student_ids: [c.id] });
    c.counted_until = ymdhm(addD(now, -10)); c.counted_keys = [];
    const peek = () => D.statusFor(c, new Set(), now).status;
    D.processLessons(tid, addD(now, -3)); assert.equal(c.lesson_count, 7); assert.equal(peek(), 'paid', 'still inside the paid cycle');
    D.processLessons(tid, addD(now, -2)); assert.equal(c.lesson_count, 8); assert.equal(peek(), 'due', 'counter reached 8 -> due again');
    D.processLessons(tid, addD(now, -1)); assert.equal(c.lesson_count, 9); assert.equal(peek(), 'late', '9th lecture -> late');
    ok('S3 مؤخر + حصص: payment and next cycle'); }

  /* =====================================================================
     S4  مؤخر + شهري  (postpaid + monthly)
     - the LAST 5 DAYS of the cycle (cycle = reference date -> same date next month, 28..31 days): due (unpaid)
     - after the cycle ends: late (unpaid)
     - before the last 5 days: not due (when the previous cycle was paid)
     - paid -> paid immediately
     ===================================================================== */
  { const { D } = await session();
    const st = (s, paid, t) => D.monthlyStatus(s, new Set(paid), t);
    // 30-day cycle: reference 3 Dec 2026 -> next cycle starts 3 Jan 2027 -> cycle = 3 Dec .. 2 Jan, last 5 days = 29 Dec .. 2 Jan
    const post = { pay_type: 'postpaid', cycle_ym: '2026-12', cycle_day: 3 };
    for (const day of [3, 10, 27, 28]) assert.equal(st(post, [], d(2026, 12, day)).status, 'not_due', '12/' + day);
    for (const day of [29, 30, 31]) assert.equal(st(post, [], d(2026, 12, day)).status, 'due', '12/' + day);
    for (const day of [1, 2]) assert.equal(st(post, [], d(2027, 1, day)).status, 'due', '1/' + day);
    assert.equal(st(post, [], d(2026, 12, 28)).due_date, '2026-12-29', 'not_due shows the day it opens');
    assert.equal(st(post, [], d(2026, 12, 29)).due_date, '2027-01-02', 'due shows the last day of the cycle');
    // after the cycle ends: late, for the cycle that ended
    let r = st(post, [], d(2027, 1, 3)); assert.deepEqual([r.status, r.pay_month], ['late', '2026-12']);
    assert.equal(st(post, [], d(2027, 1, 20)).status, 'late');
    // paid -> paid on every day of the cycle (also in the last 5 days)
    for (const day of [5, 28, 29, 31]) assert.equal(st(post, ['2026-12'], d(2026, 12, day)).status, 'paid');
    assert.equal(st(post, ['2026-12'], d(2027, 1, 2)).status, 'paid');
    // next cycle (3 Jan .. 2 Feb, 31 days): previous one was paid -> not due until its last 5 days (29 Jan .. 2 Feb)
    r = st(post, ['2026-12'], d(2027, 1, 3)); assert.deepEqual([r.status, r.pay_month], ['not_due', '2027-01']);
    assert.equal(st(post, ['2026-12'], d(2027, 1, 28)).status, 'not_due', 'a 31-day cycle: day 26 of 31 is not yet in the last 5 days');
    assert.equal(st(post, ['2026-12'], d(2027, 1, 29)).status, 'due');
    assert.equal(st(post, ['2026-12'], d(2027, 2, 2)).status, 'due');
    assert.equal(st(post, ['2026-12'], d(2027, 2, 3)).status, 'late');
    // 28-day cycle (reference 1st): Feb 2027 = 1 Feb .. 28 Feb, last 5 days = 24 .. 28 Feb
    const feb = { pay_type: 'postpaid', cycle_ym: '2027-02', cycle_day: 1 };
    assert.equal(st(feb, [], d(2027, 2, 23)).status, 'not_due'); assert.equal(st(feb, [], d(2027, 2, 24)).status, 'due'); assert.equal(st(feb, [], d(2027, 2, 28)).status, 'due');
    r = st(feb, [], d(2027, 3, 1)); assert.deepEqual([r.status, r.pay_month], ['late', '2027-02']);
    // 29-day cycle (leap Feb 2028): last 5 days = 25 .. 29 Feb
    const lp = { pay_type: 'postpaid', cycle_ym: '2028-02', cycle_day: 1 };
    assert.equal(st(lp, [], d(2028, 2, 24)).status, 'not_due'); assert.equal(st(lp, [], d(2028, 2, 25)).status, 'due');
    // reference on the 31st: cycle 31 Jan .. 27 Feb (Feb 28 starts the next one) -> last 5 days = 23 .. 27 Feb
    const e = { pay_type: 'postpaid', cycle_ym: '2027-01', cycle_day: 31 };
    assert.equal(st(e, [], d(2027, 2, 22)).status, 'not_due'); assert.equal(st(e, [], d(2027, 2, 23)).status, 'due'); assert.equal(st(e, [], d(2027, 2, 27)).status, 'due');
    r = st(e, [], d(2027, 2, 28)); assert.deepEqual([r.status, r.pay_month], ['late', '2027-01']);
    // the previous cycle unpaid -> late even before the last 5 days of the current one
    r = st(post, [], d(2027, 1, 10)); assert.deepEqual([r.status, r.pay_month], ['late', '2026-12']);
    ok('S4 مؤخر + شهري: pure rules (last 5 days of the cycle)'); }

  { // through the app, "today" frozen at 30 Jan 2027: reference dates, payment -> paid immediately, history kept
    const { api, D } = await session('2027-01-30T12:00:00');
    const mk = (name, kind, date) => api('/students', 'POST', { name, calc: 'monthly', pay_type: 'postpaid', fee: 300, anchor_kind: kind, anchor_date: date });
    await mk('P', 'last_payment', '2027-01-10');   // paid on 10 Jan -> cycle 10 Jan..9 Feb, last 5 days = 5..9 Feb        -> not due
    await mk('Q', 'last_payment', '2026-12-31');   // cycle 31 Dec..30 Jan (clamped, no 30-day drift), window 26..30 Jan  -> due
    await mk('R', 'first_lesson', '2026-12-20');   // cycle 20 Dec..19 Jan ended unpaid                                  -> late
    await mk('T', 'first_lesson', '2027-01-02');   // cycle 2 Jan..1 Feb, window 28 Jan..1 Feb                           -> due
    const by = async () => Object.fromEntries((await api('/students')).map(x => [x.name, x]));
    let s = await by();
    assert.deepEqual(['P', 'Q', 'R', 'T'].map(k => s[k].status), ['not_due', 'due', 'late', 'due']);
    assert.equal(s.P.due_date, '2027-02-05'); assert.equal(s.Q.due_date, '2027-01-30'); assert.equal(s.R.pay_month, '2026-12'); assert.equal(s.T.due_date, '2027-02-01');
    assert.equal((await api('/notifications')).late.length, 1);
    // the late cycle is paid: paid immediately; the following cycle (not in its last 5 days yet) is then "not due"
    await api(`/students/${s.R.id}/pay`, 'POST', {}); s = await by();
    assert.equal(s.R.status, 'paid', 'a late payment shows paid immediately'); assert.equal(s.R.due_date, '2027-02-15', '... until the last 5 days of the current cycle (20 Jan..19 Feb) open');
    assert.equal((await api('/notifications')).late.length, 0);
    // pay when due, and pay early (before the last 5 days): both are paid immediately
    await api(`/students/${s.Q.id}/pay`, 'POST', {}); await api(`/students/${s.P.id}/pay`, 'POST', {}); await api(`/students/${s.T.id}/pay`, 'POST', {}); s = await by();
    assert.deepEqual(['P', 'Q', 'R', 'T'].map(k => s[k].status), ['paid', 'paid', 'paid', 'paid']);
    // payment history is kept (initial "last payment" record + the new payment), no double payment
    assert.equal((await api(`/students/${s.Q.id}/payments`)).length, 2); assert.equal((await api(`/students/${s.R.id}/payments`)).length, 1);
    await assert.rejects(api(`/students/${s.Q.id}/pay`, 'POST', {}), /تم الدفع بالفعل/);
    ok('S4 مؤخر + شهري: through the API'); }

  { // late payment vs on-time payment (pure): cycle 3 Dec..2 Jan, next 3 Jan..2 Feb (window 29 Jan..2 Feb)
    const { D } = await session(); const post = { pay_type: 'postpaid', cycle_ym: '2026-12', cycle_day: 3 };
    const st = (paid, t, on) => D.monthlyStatus(post, new Set(paid), t, new Map(on));
    // December paid late (on 5 Jan): paid at once, stays paid until the window of the new cycle opens, then due
    let r = st(['2026-12'], d(2027, 1, 5), [['2026-12', '2027-01-05']]); assert.deepEqual([r.status, r.due_date], ['paid', '2027-01-29']);
    assert.equal(st(['2026-12'], d(2027, 1, 28), [['2026-12', '2027-01-05']]).status, 'paid');
    assert.equal(st(['2026-12'], d(2027, 1, 29), [['2026-12', '2027-01-05']]).status, 'due');
    // December paid on time (30 Dec, inside its last 5 days): the new cycle just starts as "not due"
    assert.equal(st(['2026-12'], d(2027, 1, 5), [['2026-12', '2026-12-30']]).status, 'not_due');
    // no payment dates known (typed-in last payment / old data): not due, never "paid by accident"
    assert.equal(st(['2026-12'], d(2027, 1, 5), []).status, 'not_due');
    ok('S4 مؤخر + شهري: late payment shows paid immediately'); }

  { // students created before the dated cycles existed (no reference date) use calendar months: last 5 days of the month
    const { D } = await session(); const old = { pay_type: 'postpaid', start_date: '2026-01-01' };
    const ps = (paid, t) => D.paymentStatus(old, new Set(paid), t)[0];
    assert.equal(ps(['2026-11'], d(2026, 12, 26)), 'not_due'); assert.equal(ps(['2026-11'], d(2026, 12, 27)), 'due');     // December: 27..31
    assert.equal(ps(['2027-01'], d(2027, 2, 23)), 'not_due'); assert.equal(ps(['2027-01'], d(2027, 2, 24)), 'due');       // February: 24..28
    assert.equal(ps(['2026-11', '2026-12'], d(2026, 12, 29)), 'paid'); assert.equal(ps([], d(2026, 12, 10)), 'late');     // previous month unpaid -> late
    ok('S4 مؤخر + شهري: students without a reference date'); }

  console.log(`\nALL ${groups} STATUS GROUPS PASSED`);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
