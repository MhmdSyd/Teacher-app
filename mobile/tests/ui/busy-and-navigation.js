// Headless UI check (jsdom). Run: npm i --no-save jsdom && node tests/ui/busy-and-navigation.js
const { JSDOM } = require('jsdom'); const path = require('path'); const fs = require('fs'); const assert = require('assert');
const www = path.join(__dirname, '../../www'); let clock = new Date(2027, 0, 30, 12, 0, 0).getTime();
(async () => {
  const html = fs.readFileSync(path.join(www, 'app.html'), 'utf8').replace('src="local-api.js"', 'src="file://' + www + '/local-api.js"').replace('src="app.js"', 'src="file://' + www + '/app.js"');
  const errs = [];
  const dom = new JSDOM(html, { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, url: 'https://localhost/app.html',
    beforeParse(w) { const R = w.Date; w.Date = class extends R { constructor(...a) { a.length ? super(...a) : super(clock); } static now() { return clock; } };
      w.localStorage.setItem('token', '1'); if (!w.crypto || !w.crypto.subtle) Object.defineProperty(w, 'crypto', { value: require('crypto').webcrypto, configurable: true }); w.scrollTo = () => {}; w.addEventListener('error', e => errs.push(e.message)); } });
  const w = dom.window, sleep = ms => new Promise(r => setTimeout(r, ms)); await sleep(700);
  const api = (p, m, b) => w.LocalAPI.call(p, m, b), E = c => w.eval(c), $ = s => w.document.querySelector(s);
  E("go('busy')"); await sleep(400); assert.ok($('#save')); const before = w.document.body.textContent;
  $('#save').click(); await sleep(400);
  const evs = await api('/events?from=2027-01-30T00:00&to=2027-02-20T00:00'); console.log('busy saved ->', evs.length, 'event(s), kinds:', evs.map(e => e.kind + '/' + e.repeat).join(','));
  for (const sc of ['home', 'day', 'students', 'pay', 'settings']) { E(`go('${sc}')`); await sleep(300); }
  E("go('day', { view: 'week', day: new Date() })"); await sleep(300);
  assert.deepEqual(errs, [], 'no script errors'); console.log('BUSY FORM + NAVIGATION OK'); process.exit(0);
})().catch(e => { console.error('FAIL', e && (e.message || e)); process.exit(1); });
