// Headless UI check (jsdom). Run: npm i --no-save jsdom && node tests/ui/payments-tab.js
const { JSDOM } = require('jsdom'); const path = require('path'); const fs = require('fs'); const assert = require('assert');
const www = path.join(__dirname, '../../www');
(async () => {
  const html = fs.readFileSync(path.join(www, 'app.html'), 'utf8').replace('src="local-api.js"', 'src="file://' + www + '/local-api.js"').replace('src="app.js"', 'src="file://' + www + '/app.js"');
  const errs = [];
  const dom = new JSDOM(html, { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, url: 'https://localhost/app.html',
    beforeParse(w) { w.localStorage.setItem('token', '1'); if (!w.crypto || !w.crypto.subtle) Object.defineProperty(w, 'crypto', { value: require('crypto').webcrypto, configurable: true }); w.scrollTo = () => {}; w.addEventListener('error', e => errs.push(e.message)); } });
  const w = dom.window, sleep = ms => new Promise(r => setTimeout(r, ms)); await sleep(700);
  const api = (p, m, b) => w.LocalAPI.call(p, m, b), E = c => w.eval(c), $ = s => w.document.querySelector(s);
  const now = new Date(), key = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const first = new Date(now.getFullYear(), now.getMonth(), 1), prevFirst = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const iso = d => key(d) + '-01';
  await api('/students', 'POST', { name: 'X', calc: 'monthly', pay_type: 'prepaid', fee: 100, anchor_kind: 'first_lesson', anchor_date: iso(first) });
  await api('/students', 'POST', { name: 'Y', calc: 'monthly', pay_type: 'postpaid', fee: 200, anchor_kind: 'first_lesson', anchor_date: iso(prevFirst) });
  await api('/students', 'POST', { name: 'E', calc: 'lessons', pay_type: 'prepaid', fee: 400, lessons_per: 8, lesson_count: 4 });
  const cards = () => [...w.document.querySelectorAll('.fin .c')].map(c => ({ label: c.querySelector('.t').textContent, value: c.querySelector('b').textContent, sub: c.querySelectorAll('.t')[1].textContent, cls: c.className.replace('c', '').trim() }));
  const month = () => $('.mc b').textContent;
  E("go('pay')"); await sleep(400);
  console.log('current month:', month(), JSON.stringify(cards().map(c => [c.label, c.value, c.cls])));
  assert.deepEqual(cards().map(c => c.value), ['700', '0', '700']); assert.equal(cards()[0].sub, 'ج.م · 3 طالب'); assert.equal(cards()[2].cls, 'o', 'remaining in the current month is amber');
  assert.ok($('.mc .t') && !$('#mNow'), '"current month" tag, no jump button');
  // previous month
  $('#mPrev').click(); await sleep(300);
  console.log('previous month:', month(), JSON.stringify(cards().map(c => [c.value, c.cls])));
  assert.deepEqual(cards().map(c => c.value), ['200', '0', '200']); assert.equal(cards()[2].cls, 'rd', 'unpaid amount of a finished month is red'); assert.ok($('#mNow'));
  // two months back: nothing due -> zeros; then forward again
  $('#mPrev').click(); await sleep(300); assert.deepEqual(cards().map(c => c.value), ['0', '0', '0']); assert.equal(cards()[2].cls, 'g');
  $('#mNow').click(); await sleep(300); assert.equal(month(), w.eval("monthOf(ymKey(new Date())).toLocaleDateString(L,{month:'long',year:'numeric'})")); assert.equal(cards()[0].value, '700');
  // next month (future): the two monthly students are expected again, the lecture-count student cannot be predicted
  $('#mNext').click(); await sleep(300); console.log('next month:', month(), JSON.stringify(cards().map(c => c.value)));
  assert.deepEqual(cards().map(c => c.value), ['300', '0', '300']);
  $('#mNow').click(); await sleep(300);
  // a payment is made while the tab is open (student detail "pay" / API) -> values follow on the next render / when the app comes back
  const x = (await api('/students')).find(s => s.name === 'X'); await api(`/students/${x.id}/pay`, 'POST', { amount: 100 });
  w.document.dispatchEvent(new w.Event('visibilitychange')); await sleep(300);
  console.log('after paying X:', JSON.stringify(cards().map(c => c.value)));
  assert.deepEqual(cards().map(c => c.value), ['700', '100', '600']);
  const e = (await api('/students')).find(s => s.name === 'E'); await api(`/students/${e.id}/pay`, 'POST', {});
  E('render()'); await sleep(300); assert.deepEqual(cards().map(c => c.value), ['700', '500', '200']);
  // the existing counters are still there
  const txt = w.document.body.textContent; for (const k of ['إجمالي الطلاب', 'تم الدفع', 'حان وقت الدفع', 'متأخر', 'يحتاجون متابعة']) assert.ok(txt.includes(k), k);
  assert.deepEqual(errs, [], 'no script errors'); console.log('PAY TAB UI OK'); process.exit(0);
})().catch(e => { console.error('FAIL', e && (e.message || e)); process.exit(1); });
