// Headless UI check (jsdom). Run: npm i --no-save jsdom && node tests/ui/lecture-links.js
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
  const api = (p, m, b) => w.LocalAPI.call(p, m, b), E = c => w.eval(c), $ = s => w.document.querySelector(s), vis = el => el.style.display !== 'none';
  const ch = (el, v) => { el.value = v; el.dispatchEvent(new w.Event('change', { bubbles: true })); };

  // ---- no saved links yet
  E("go('lecture')"); await sleep(400);
  const labels = [...w.document.querySelectorAll('label.l')].map(l => l.textContent.trim());
  console.log('labels:', labels.join(' | '));
  assert.ok(labels.includes('مكان الحصة'), 'renamed'); assert.ok(!labels.includes('العنوان'), 'old label gone');
  assert.equal($('#fl').options[0].textContent, 'بدون مكان');
  assert.ok(!vis($('#lmSelWrap')), 'dropdown hidden until "رابط محفوظ" is chosen');
  $('#lmSaved').click(); await sleep(100);
  assert.ok(w.document.body.textContent.includes('لم تحفظ أي رابط بعد'), 'friendly message when there are no saved links'); assert.ok(!vis($('#lmSelWrap')));
  assert.ok($('#lmNew').textContent.includes('Google Meet'), 'the Meet button is still there');

  // ---- two saved links
  await api('/links', 'POST', { name: 'زووم الأساسي', url: 'https://zoom.us/j/123' }); await api('/links', 'POST', { name: 'Meet الدائم', url: 'https://meet.google.com/abc-defg-hij' });
  E("go('lecture')"); await sleep(400);
  assert.equal($('#lmSaved').textContent.trim(), 'رابط محفوظ'); assert.ok(!vis($('#lmSelWrap')));
  $('#lmSaved').click(); await sleep(100);
  assert.ok(vis($('#lmSelWrap')), 'the dropdown appears'); assert.equal($('#lmSaved').className, 'b', 'the button shows it is active');
  const opts = [...$('#lmSel').options].map(o => o.textContent); console.log('dropdown options:', JSON.stringify(opts));
  assert.equal(opts[0], 'اختر رابطاً…'); assert.deepEqual(opts.slice(1).sort(), ['Meet الدائم', 'زووم الأساسي'].sort(), 'the dropdown lists the saved links by name');
  assert.equal(opts.length, 3);
  const pick = [...$('#lmSel').options].find(o => o.textContent === 'زووم الأساسي'); ch($('#lmSel'), pick.value);
  assert.equal($('#flk').value, 'https://zoom.us/j/123', 'choosing a link fills the meeting-link field');
  // save the lecture with it
  $('#fd').value = '2027-02-01'; $('#ft').value = '16:00'; $('#rep [data-r="none"]').click(); $('#save').click(); await sleep(500);
  const saved = (await api('/events?from=2027-02-01&to=2027-02-02'))[0]; assert.equal(saved.link, 'https://zoom.us/j/123');
  // editing it: the dropdown is shown with the right link pre-selected
  E(`go('lecture', { ev: ${JSON.stringify(saved)} })`); await sleep(400);
  assert.ok(vis($('#lmSelWrap'))); assert.equal($('#lmSel').selectedOptions[0].textContent, 'زووم الأساسي'); assert.equal($('#lmSaved').className, 'b');
  // typing another link by hand hides the dropdown and keeps the typed link; picking Meet then switches
  $('#flk').value = 'https://example.com/x'; $('#flk').dispatchEvent(new w.Event('input', { bubbles: true }));
  assert.ok(!vis($('#lmSelWrap'))); assert.equal($('#lmSel').value, '');
  $('#lmSaved').click(); await sleep(50); ch($('#lmSel'), 'https://meet.google.com/abc-defg-hij'); assert.equal($('#flk').value, 'https://meet.google.com/abc-defg-hij');
  // a lecture whose link is NOT a saved one opens with the dropdown hidden
  E(`go('lecture', { ev: ${JSON.stringify({ ...saved, link: 'https://other.example/z' })} })`); await sleep(400); assert.ok(!vis($('#lmSelWrap'))); assert.equal($('#flk').value, 'https://other.example/z');
  assert.deepEqual(errs, [], 'no script errors'); console.log('LECTURE FORM (location + saved links) OK'); process.exit(0);
})().catch(e => { console.error('FAIL', e && (e.message || e)); process.exit(1); });
