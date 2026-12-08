// Headless UI check (jsdom). Run: npm i --no-save jsdom && node tests/ui/repeat-days.js
const { JSDOM } = require('jsdom'); const path = require('path'); const fs = require('fs'); const assert = require('assert');
const www = path.join(__dirname, '../../www');
let clock = new Date(2027, 0, 30, 12, 0, 0).getTime();         // Saturday 30 Jan 2027
(async () => {
  const html = fs.readFileSync(path.join(www, 'app.html'), 'utf8').replace('src="local-api.js"', 'src="file://' + www + '/local-api.js"').replace('src="app.js"', 'src="file://' + www + '/app.js"');
  const errs = [];
  const dom = new JSDOM(html, { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, url: 'https://localhost/app.html',
    beforeParse(w) { const R = w.Date; w.Date = class extends R { constructor(...a) { a.length ? super(...a) : super(clock); } static now() { return clock; } };
      w.localStorage.setItem('token', '1'); if (!w.crypto || !w.crypto.subtle) Object.defineProperty(w, 'crypto', { value: require('crypto').webcrypto, configurable: true }); w.scrollTo = () => {}; w.addEventListener('error', e => errs.push(e.message)); } });
  const w = dom.window, sleep = ms => new Promise(r => setTimeout(r, ms)); await sleep(700);
  const api = (p, m, b) => w.LocalAPI.call(p, m, b), E = c => w.eval(c), $ = s => w.document.querySelector(s), $$ = s => [...w.document.querySelectorAll(s)];
  const chips = () => $$('#repDays .ch'), on = () => chips().filter(c => c.classList.contains('sel')).map(c => c.textContent);
  const click = nm => chips().find(c => c.textContent === nm).click();
  const setDate = v => { $('#fd').value = v; $('#fd').dispatchEvent(new w.Event('change', { bubbles: true })); };
  const hint = () => $('#repHint').textContent;

  E("go('lecture')"); await sleep(400);
  assert.deepEqual(chips().map(c => c.textContent), ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'], 'Saturday first');
  assert.deepEqual(on(), ['السبت'], "today's weekday is preselected"); console.log('hint:', hint()); assert.equal(hint(), 'يتكرر كل السبت في نفس الوقت');
  assert.ok($('#repX').style.display !== 'none');
  // a few days
  click('الاثنين'); click('الأربعاء'); assert.deepEqual(on(), ['السبت', 'الاثنين', 'الأربعاء']); console.log('hint:', hint()); assert.equal(hint(), 'يتكرر كل السبت والاثنين والأربعاء في نفس الوقت');
  // at least one day stays
  click('السبت'); click('الاثنين'); assert.deepEqual(on(), ['الأربعاء']); click('الأربعاء'); assert.deepEqual(on(), ['الأربعاء'], 'the last day cannot be removed');
  // the date is a Saturday, the only chosen day is Wednesday -> the hint says when the first lecture is
  console.log('hint:', hint()); assert.ok(hint().includes('أول حصة')); assert.ok(hint().includes('الأربعاء'));
  // while untouched the repeat day follows the date; after the teacher chose days it no longer does
  E("go('lecture')"); await sleep(400); setDate('2027-02-01'); assert.deepEqual(on(), ['الاثنين'], 'follows the date (Monday)'); setDate('2027-02-04'); assert.deepEqual(on(), ['الخميس']);
  click('الأحد'); setDate('2027-02-02'); assert.deepEqual(on(), ['الأحد', 'الخميس'], 'chosen days are kept');
  // switch to one-off: the days disappear and nothing is repeated
  $('#rep [data-r="none"]').click(); assert.equal($('#repX').style.display, 'none');
  $('#ft').value = '09:00'; $('#ftl').value = 'مرة'; $('#save').click(); await sleep(500);
  let ev = (await api('/events?from=2027-02-02T00:00&to=2027-02-03T00:00'))[0]; assert.equal(ev.repeat, 'none'); assert.deepEqual(ev.repeat_days, []);
  // a weekly lecture on Saturday + Monday + Wednesday
  E("go('lecture')"); await sleep(400); setDate('2027-02-06'); click('الاثنين'); click('الأربعاء'); $('#ft').value = '10:00'; $('#ftl').value = 'ثلاثية'; $('#save').click(); await sleep(500);
  const list = async (a, b) => (await api(`/events?from=${a}T00:00&to=${b}T00:00`)).filter(e => e.title === 'ثلاثية').map(e => e.start.slice(5, 16));
  console.log('saved:', (await list('2027-02-06', '2027-02-20')).join(' | ')); assert.deepEqual(await list('2027-02-06', '2027-02-20'), ['02-06T10:00', '02-08T10:00', '02-10T10:00', '02-13T10:00', '02-15T10:00', '02-17T10:00']);
  // editing an occurrence (Monday 15 Feb): the three days are shown; change the time "from here on"
  const occ = (await api('/events?from=2027-02-15T00:00&to=2027-02-16T00:00')).find(e => e.title === 'ثلاثية');
  E(`go('lecture', { ev: ${JSON.stringify(occ)} })`); await sleep(400);
  assert.deepEqual(on(), ['السبت', 'الاثنين', 'الأربعاء'], 'the saved days are shown when editing'); assert.equal($('#fd').value, '2027-02-15');
  $('#ft').value = '12:00'; $('#save').click(); await sleep(500);
  console.log('after edit:', (await list('2027-02-06', '2027-02-24')).join(' | ')); assert.deepEqual(await list('2027-02-06', '2027-02-24'),
    ['02-06T10:00', '02-08T10:00', '02-10T10:00', '02-13T10:00', '02-15T12:00', '02-17T12:00', '02-20T12:00', '02-22T12:00']);
  // an old series (saved without days) opens with its weekday only
  await api('/events', 'POST', { kind: 'lecture', title: 'قديمة', start: '2027-03-03T08:00', duration: 30, repeat: 'weekly' });
  const old = (await api('/events?from=2027-03-03T00:00&to=2027-03-04T00:00')).find(e => e.title === 'قديمة'); w.eval('1'); 
  E(`go('lecture', { ev: ${JSON.stringify({ ...old, repeat_days: undefined })} })`); await sleep(400); assert.deepEqual(on(), ['الأربعاء']);
  assert.deepEqual(errs, [], 'no script errors'); console.log('WEEKLY DAYS UI OK'); process.exit(0);
})().catch(e => { console.error('FAIL', e && (e.message || e)); process.exit(1); });
