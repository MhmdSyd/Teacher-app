// Run: node tests/status.test.js   (no dependencies)
//   Monthly financial summary of the المدفوعات tab (expected / collected / remaining per month)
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
let groups = 0; const ok = name => { groups++; console.log('  ✓', name); };

async function session(fixed) {
  const h = load(fixed); await new Promise(r => setTimeout(r, 50));
  const l = await h.api('/login', 'POST', { username: 'teacher', password: '1234' }); h.store.token = l.token; h.tid = +l.token;
  return h;
}

(async () => {
  const sum = (api, M) => api('/payments/summary?month=' + M).then(r => [r.expected, r.collected, r.remaining, r.students]);

  /* ---- each student has exactly ONE cycle whose payment becomes due in any given month (no gaps, no doubles) ---- */
  { const { D } = await session(); const pad = n => String(n).padStart(2, '0');
    for (const type of ['prepaid', 'postpaid']) for (let day = 1; day <= 31; day++) {
      const s = { pay_type: type, cycle_ym: '2026-11', cycle_day: day }; let prev = null;
      for (let i = 0; i < 48; i++) {
        const M = `${2027 + Math.floor(i / 12)}-${pad(i % 12 + 1)}`, k = D.dueCycle(s, M);
        assert.notEqual(k, null, `${type} day ${day} ${M}`); if (prev !== null) assert.equal(k, prev + 1, `${type} day ${day} ${M}`); prev = k;
      }
    }
    ok('summary: one cycle per month for every day-of-month (prepaid + postpaid)'); }

  /* ---- the numbers, "today" frozen at 30 Jan 2027 ---- */
  { const { api, D, tid } = await session('2027-01-30T12:00:00');
    const mk = (name, extra) => api('/students', 'POST', { name, calc: 'monthly', ...extra });
    await mk('A', { pay_type: 'prepaid',  fee: 100, anchor_kind: 'first_lesson', anchor_date: '2026-12-20' });   // cycles 20 Dec / 20 Jan / 20 Feb, due on their first day
    await mk('B', { pay_type: 'postpaid', fee: 200, anchor_kind: 'first_lesson', anchor_date: '2026-12-20' });   // 20 Dec..19 Jan -> due 15..19 Jan; next due 15..19 Feb
    await mk('C', { pay_type: 'postpaid', fee: 300, anchor_kind: 'last_payment', anchor_date: '2026-12-31' });   // paid 31 Dec (due 26..30 Dec); next due 26..30 Jan
    await mk('D', { pay_type: 'prepaid',  fee: 150, anchor_kind: 'last_payment', anchor_date: '2027-01-10' });   // paid 10 Jan; next due from 10 Feb
    await api('/students', 'POST', { name: 'E', calc: 'lessons', pay_type: 'prepaid',  fee: 400, lessons_per: 8, lesson_count: 4 });  // late now
    await api('/students', 'POST', { name: 'F', calc: 'lessons', pay_type: 'postpaid', fee: 500, lessons_per: 8, lesson_count: 3 });  // not due: never counted
    // a student from before dated cycles (no reference date): calendar months, joined 15 Nov, paid December
    D.db.students.push({ id: 999, teacher_id: tid, name: 'G', pay_type: 'postpaid', fee: 250, calc: 'monthly', anchor_kind: '', start_date: '2026-11-15', lessons_per: 8, lesson_count: 0, created_at: '2026-11-15' });
    D.db.payments.push({ id: 9999, student_id: 999, month: '2026-12', amount: 250, paid_date: '2026-12-30', source: '' });
    const by = async () => Object.fromEntries((await api('/students')).map(x => [x.name, x]));

    assert.deepEqual(await sum(api, '2026-10'), [0, 0, 0, 0], 'nobody is due before they start');
    assert.deepEqual(await sum(api, '2026-11'), [250, 0, 250, 1], 'Nov: only G');
    assert.deepEqual(await sum(api, '2026-12'), [650, 550, 100, 3], 'Dec: A unpaid, C paid (its typed-in last payment), G paid');
    assert.deepEqual(await sum(api, '2027-01'), [1400, 150, 1250, 6], 'Jan: A B C D E G, only D paid');
    assert.deepEqual(await sum(api, '2027-02'), [1000, 0, 1000, 5], 'Feb (future): A B C D G; lecture-count students cannot be predicted');
    assert.deepEqual(await sum(api, '2027-03'), [1000, 0, 1000, 5], 'March: the next cycle of A B C D G');

    let s = await by();
    // A pays (late, prepaid): counts in January only
    await api(`/students/${s.A.id}/pay`, 'POST', {});
    assert.deepEqual(await sum(api, '2027-01'), [1400, 250, 1150, 6]); assert.deepEqual(await sum(api, '2026-12'), [650, 550, 100, 3], 'December is not touched');
    // B pays its January-due cycle late (recorded under the cycle that started in December): still January
    await api(`/students/${s.B.id}/pay`, 'POST', {});
    assert.deepEqual(await sum(api, '2027-01'), [1400, 450, 950, 6]); assert.deepEqual(await sum(api, '2026-12'), [650, 550, 100, 3]);
    // C pays only part: collected grows by what was paid, the rest stays in "remaining"
    await api(`/students/${s.C.id}/pay`, 'POST', { amount: 100 });
    assert.deepEqual(await sum(api, '2027-01'), [1400, 550, 850, 6]);
    // E (number of lessons, late) pays: its payment is counted in the month it was made, no double counting
    await api(`/students/${s.E.id}/pay`, 'POST', {});
    assert.deepEqual(await sum(api, '2027-01'), [1400, 950, 450, 6]); assert.equal((await by()).E.status, 'paid');
    // G (old data) overpays: the extra is collected, but "remaining" is only what is really still owed (C's 200)
    await api(`/students/${s.G.id}/pay`, 'POST', { amount: 300 });
    assert.deepEqual(await sum(api, '2027-01'), [1400, 1250, 200, 6]);
    assert.deepEqual(await sum(api, '2027-02'), [1000, 0, 1000, 5], 'February unchanged by January payments');
    // default month = the current month; a bad month is rejected
    assert.equal((await api('/payments/summary')).month, '2027-01'); await assert.rejects(api('/payments/summary?month=2027-13', 'GET'), /شهر غير صحيح/);
    ok('summary: per-month numbers, late / partial / over payments, lecture-count and old students'); }

  { // a payment made in a LATER month still belongs to the month it was due in (by cycle, not by payment date)
    const { api, D, tid } = await session('2027-01-30T12:00:00');
    await api('/students', 'POST', { name: 'A', calc: 'monthly', pay_type: 'prepaid', fee: 100, anchor_kind: 'first_lesson', anchor_date: '2026-12-20' });
    const a = (await api('/students'))[0];
    D.db.payments.push({ id: 5000, student_id: a.id, month: '2026-12', amount: 100, paid_date: '2027-01-03', source: '' });   // December cycle, paid on 3 Jan
    assert.deepEqual(await sum(api, '2026-12'), [100, 100, 0, 1], 'collected in December although paid in January');
    assert.deepEqual(await sum(api, '2027-01'), [100, 0, 100, 1], 'the January cycle is still unpaid');
    // postpaid: due 15..19 Jan, paid on 2 Feb (after the month) -> January
    await api('/students', 'POST', { name: 'B', calc: 'monthly', pay_type: 'postpaid', fee: 200, anchor_kind: 'first_lesson', anchor_date: '2026-12-20' });
    const b = (await api('/students')).find(x => x.name === 'B');
    D.db.payments.push({ id: 5001, student_id: b.id, month: '2026-12', amount: 200, paid_date: '2027-02-02', source: '' });
    assert.deepEqual(await sum(api, '2027-01'), [300, 200, 100, 2]); assert.deepEqual(await sum(api, '2027-02'), [300, 0, 300, 2]);
    ok('summary: payments belong to the month they were due, not the month they were made'); }

  { // a second teacher never sees (or adds to) the first teacher's amounts
    const { api, D, tid } = await session('2027-01-30T12:00:00');
    await api('/students', 'POST', { name: 'A', calc: 'monthly', pay_type: 'prepaid', fee: 100, anchor_kind: 'first_lesson', anchor_date: '2027-01-02' });
    assert.deepEqual(await sum(api, '2027-01'), [100, 0, 100, 1]);
    D.db.students.push({ id: 777, teacher_id: tid + 50, name: 'X', pay_type: 'prepaid', fee: 999, calc: 'monthly', anchor_kind: 'first_lesson', cycle_ym: '2027-01', cycle_day: 2, lessons_per: 8, lesson_count: 0 });
    assert.deepEqual(await sum(api, '2027-01'), [100, 0, 100, 1]);
    // a student with a fee of 0 is counted but adds nothing; deleting a student removes his amounts
    await api('/students', 'POST', { name: 'Z', calc: 'monthly', pay_type: 'prepaid', fee: 0, anchor_kind: 'first_lesson', anchor_date: '2027-01-02' });
    assert.deepEqual(await sum(api, '2027-01'), [100, 0, 100, 2]);
    const a = (await api('/students')).find(x => x.name === 'A'); await api(`/students/${a.id}`, 'DELETE');
    assert.deepEqual(await sum(api, '2027-01'), [0, 0, 0, 1]);
    ok('summary: isolation between teachers, zero fee, deleted student'); }

  console.log(`\nALL ${groups} SUMMARY GROUPS PASSED`);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
