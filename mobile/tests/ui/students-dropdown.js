// Headless UI check (jsdom). Run: npm i --no-save jsdom && node tests/ui/students-dropdown.js
const { JSDOM } = require('jsdom'); const path = require('path'); const fs = require('fs'); const assert = require('assert');
const www = path.join(__dirname, '../../www');
let clock = new Date(2027, 0, 30, 12, 0, 0).getTime();
(async () => {
  const html = fs.readFileSync(path.join(www, 'app.html'), 'utf8').replace('src="local-api.js"', 'src="file://' + www + '/local-api.js"').replace('src="app.js"', 'src="file://' + www + '/app.js"');
  const errs = [];
  const dom = new JSDOM(html, { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, url: 'https://localhost/app.html',
    beforeParse(w) { const R = w.Date; w.Date = class extends R { constructor(...a) { a.length ? super(...a) : super(clock); } static now() { return clock; } };
      w.localStorage.setItem('token', '1'); if (!w.crypto || !w.crypto.subtle) Object.defineProperty(w, 'crypto', { value: require('crypto').webcrypto, configurable: true }); w.scrollTo = () => {}; w.addEventListener('error', e => errs.push(e.message)); } });
  const w = dom.window, sleep = ms => new Promise(r => setTimeout(r, ms)); await sleep(700);
  const api = (p, m, b) => w.LocalAPI.call(p, m, b), E = c => w.eval(c), $ = s => w.document.querySelector(s), $$ = s => [...w.document.querySelectorAll(s)];
  const type = v => { $('#msQ').value = v; $('#msQ').dispatchEvent(new w.Event('input', { bubbles: true })); };
  const shown = () => $$('.msr').filter(r => !r.hidden).map(r => r.dataset.name);
  const tick = (name, on = true) => { const cb = $$('.msr').find(r => r.dataset.name === name).querySelector('input'); cb.checked = on; cb.dispatchEvent(new w.Event('change', { bubbles: true })); };

  // no students yet: a hint instead of the dropdown
  E("go('lecture')"); await sleep(400); assert.ok(!$('#msBtn')); assert.ok(w.document.body.textContent.includes('أضف طلاباً أولاً'));
  const names = ['أحمد علي', 'احمد سعيد', 'إبراهيم', 'فاطمة الزهراء', 'سارة', 'محمد عبد الله'];
  for (const n of names) await api('/students', 'POST', { name: n, calc: 'monthly', pay_type: 'prepaid', fee: 100, anchor_kind: 'first_lesson', anchor_date: '2027-01-02' });
  E("go('lecture')"); await sleep(400);
  assert.equal($('#msTxt').textContent, 'اختر الطلاب'); assert.ok($('#msPanel').hidden, 'closed at first'); assert.equal($$('#msChips .ch').length, 0);
  $('#msBtn').click(); assert.ok(!$('#msPanel').hidden, 'opens'); assert.equal($('#msBtn').getAttribute('aria-expanded'), 'true');
  assert.equal(shown().length, 6, 'all students are listed');
  // search: Arabic-friendly
  type('احمد'); console.log('search "احمد" ->', shown().join(' | ')); assert.deepEqual(shown().sort(), ['احمد سعيد', 'أحمد علي'].sort(), 'أ/ا ignored');
  type('ابراهيم'); assert.deepEqual(shown(), ['إبراهيم'], 'إ/ا ignored');
  type('فاطمه'); assert.deepEqual(shown(), ['فاطمة الزهراء'], 'ة/ه ignored');
  type('محمد الله'); assert.deepEqual(shown(), ['محمد عبد الله'], 'several words, any order, any position');
  type('سعيد'); assert.deepEqual(shown(), ['احمد سعيد']);
  type('zzz'); assert.equal(shown().length, 0); assert.ok(!$('#msNone').hidden, '"no such student" message');
  type(''); assert.equal(shown().length, 6); assert.ok($('#msNone').hidden);
  // pick: one student -> title defaults to his name; more -> button summary + removable chips
  tick('سارة'); assert.equal($('#msTxt').textContent, 'سارة'); assert.equal($('#ftl').value, 'سارة', 'one student: his name is the default title');
  tick('إبراهيم'); assert.ok($('#msTxt').textContent.includes('سارة') && $('#msTxt').textContent.includes('إبراهيم') && !/\+/.test($('#msTxt').textContent), 'two names listed'); assert.equal($('#ftl').value, '', 'a group has no automatic title');
  tick('أحمد علي'); console.log('summary:', $('#msTxt').textContent); assert.ok(/\+1$/.test($('#msTxt').textContent), 'summary with a count');
  assert.equal($$('#msChips .ch').length, 3);
  // remove one with its chip: the checkbox follows
  $$('#msChips .ch').find(c => c.textContent.includes('إبراهيم')).click(); assert.equal($$('#msChips .ch').length, 2); assert.ok(!$$('.msr').find(r => r.dataset.name === 'إبراهيم').querySelector('input').checked);
  // search keeps the selection; the panel closes with "تم"
  type('فاطمة'); tick('فاطمة الزهراء'); type(''); assert.equal($$('#msChips .ch').length, 3);
  $('#msDone').click(); assert.ok($('#msPanel').hidden); assert.equal($('#msBtn').getAttribute('aria-expanded'), 'false');
  // save a group lecture (one-off) -> all three students are attached
  $('#fd').value = '2027-02-01'; $('#ft').value = '16:00'; $('#rep [data-r="none"]').click(); $('#ftl').value = 'مجموعة المساء'; $('#save').click(); await sleep(500);
  const ev = (await api('/events?from=2027-02-01&to=2027-02-02'))[0];
  console.log('saved students:', ev.students.map(s => s.name).join(' | ')); assert.deepEqual(ev.students.map(s => s.name).sort(), ['أحمد علي', 'سارة', 'فاطمة الزهراء'].sort());
  // edit: the same three are ticked, summary and chips show them; "مسح الاختيار" clears all
  E(`go('lecture', { ev: ${JSON.stringify(ev)} })`); await sleep(400);
  assert.equal($$('#msChips .ch').length, 3); $('#msBtn').click(); assert.equal($$('.msr input:checked').length, 3);
  $('#msClear').click(); assert.equal($$('#msChips .ch').length, 0); assert.equal($('#msTxt').textContent, 'اختر الطلاب'); assert.equal($$('.msr input:checked').length, 0);
  assert.deepEqual(errs, [], 'no script errors'); console.log('STUDENT MULTI-SELECT OK'); process.exit(0);
})().catch(e => { console.error('FAIL', e && (e.message || e)); process.exit(1); });
