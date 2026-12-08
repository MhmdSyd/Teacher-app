// Headless UI check (jsdom). Run: npm i --no-save jsdom && node tests/ui/render-students.js
const { JSDOM } = require('jsdom'); const path = require('path'); const fs = require('fs'); const assert = require('assert');
const www = path.join(__dirname, '../../www');
(async () => {
  const html = fs.readFileSync(path.join(www, 'app.html'), 'utf8').replace('src="local-api.js"', 'src="file://' + www + '/local-api.js"').replace('src="app.js"', 'src="file://' + www + '/app.js"');
  const errs = [];
  const dom = new JSDOM(html, { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, url: 'https://localhost/app.html',
    beforeParse(w) { w.localStorage.setItem('token', '1'); if (!w.crypto || !w.crypto.subtle) Object.defineProperty(w, 'crypto', { value: require('crypto').webcrypto, configurable: true }); w.scrollTo = () => {}; w.addEventListener('error', e => errs.push(e.message)); } });
  const w = dom.window, sleep = ms => new Promise(r => setTimeout(r, ms)); await sleep(700);
  const api = (p, m, b) => w.LocalAPI.call(p, m, b), pad = n => String(n).padStart(2, '0');
  const ymd = x => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`, now = new Date(), ago = n => { const y = new Date(now); y.setDate(y.getDate() - n); return ymd(y); };
  await api('/students', 'POST', { name: 'مؤخر شهري', calc: 'monthly', pay_type: 'postpaid', fee: 300, anchor_kind: 'first_lesson', anchor_date: ago(40) });
  await api('/students', 'POST', { name: 'مقدم شهري', calc: 'monthly', pay_type: 'prepaid', fee: 200, anchor_kind: 'first_lesson', anchor_date: ago(3) });
  await api('/students', 'POST', { name: 'مقدم حصص', calc: 'lessons', pay_type: 'prepaid', fee: 400, lessons_per: 8, lesson_count: 4 });
  await api('/students', 'POST', { name: 'مؤخر حصص', calc: 'lessons', pay_type: 'postpaid', fee: 400, lessons_per: 8, lesson_count: 8 });
  const E = c => w.eval(c), txt = () => w.document.body.textContent.replace(/\s+/g, ' ');
  for (const sc of ['pay', 'students']) { E(`go('${sc}')`); await sleep(300); console.log(sc, '->', ['متأخر', 'مستحق الدفع', 'غير مستحق', 'تم الدفع'].map(k => k + ':' + (txt().split(k).length - 1)).join(' ')); }
  const sid = (await api('/students'))[0].id; E(`S.cur=${sid}; go('sdet')`); await sleep(300); console.log('details screen ok, chars:', txt().length);
  const row = [...w.document.querySelectorAll('[data-pay],[data-sid],.c')].length; assert.ok(row > 0);
  assert.deepEqual(errs, [], 'no script errors'); console.log('UI RENDER OK, script errors:', errs.length); process.exit(0);
})().catch(e => { console.error('FAIL', e && e.message); process.exit(1); });
