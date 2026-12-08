// Headless UI check (jsdom). Run: npm i --no-save jsdom && node tests/ui/home.js
const { JSDOM } = require('jsdom'); const path = require('path'); const fs = require('fs'); const assert = require('assert');
const www = path.join(__dirname, '../../www');
let clock = new Date(2027, 0, 30, 12, 0, 0).getTime();            // frozen "now": 30 Jan 2027, 12:00
(async () => {
  const html = fs.readFileSync(path.join(www, 'app.html'), 'utf8').replace('src="local-api.js"', 'src="file://' + www + '/local-api.js"').replace('src="app.js"', 'src="file://' + www + '/app.js"');
  const errs = [];
  const dom = new JSDOM(html, { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, url: 'https://localhost/app.html',
    beforeParse(w) { const R = w.Date; w.Date = class extends R { constructor(...a) { a.length ? super(...a) : super(clock); } static now() { return clock; } };
      w.localStorage.setItem('token', '1'); if (!w.crypto || !w.crypto.subtle) Object.defineProperty(w, 'crypto', { value: require('crypto').webcrypto, configurable: true }); w.scrollTo = () => {}; w.addEventListener('error', e => errs.push(e.message)); } });
  const w = dom.window, sleep = ms => new Promise(r => setTimeout(r, ms)); await sleep(700);
  const api = (p, m, b) => w.LocalAPI.call(p, m, b), E = c => w.eval(c), $ = s => w.document.querySelector(s), txt = () => w.document.body.textContent.replace(/\s+/g, ' ');
  const day = '2027-01-30', mk = (hm, dur, title) => api('/events', 'POST', { kind: 'lecture', title, start: `${day}T${hm}`, duration: dur, repeat: 'none' });
  await mk('09:00', 30, 'ended'); await mk('11:30', 60, 'running'); await mk('14:00', 30, 'later1'); await mk('18:00', 30, 'later2'); await mk('15:00', 30, 'cancelled');
  const cx = (await api(`/events?from=${day}&to=2027-01-31`)).find(e => e.title === 'cancelled'); await api(`/events/${cx.id}/cancel?occ=${day}`, 'POST');
  E("go('home')"); await sleep(400);
  const hdrTxt = $('.hd, header, .h') ? ($('.hd, header, .h').textContent.replace(/\s+/g, ' ')) : '';
  console.log('header:', hdrTxt.slice(0, 60));
  assert.ok(txt().includes('مرحباً'), 'greeting'); assert.ok(!txt().includes('مرحباً أ'), 'no "أ." after the greeting');
  assert.ok(!txt().includes('طلاب بحاجة للدفع'), 'old payment card is gone');
  const card = l => [...w.document.querySelectorAll('.c')].find(c => c.textContent.includes(l));
  const val = l => card(l).querySelector('b').textContent;
  console.log('حصص اليوم =', val('حصص اليوم'), '| الحصص المتبقية اليوم =', val('الحصص المتبقية اليوم'), '| cancelled note:', card('حصص اليوم').textContent.includes('ملغاة: 1'));
  assert.equal(val('حصص اليوم'), '4'); assert.equal(val('الحصص المتبقية اليوم'), '3', 'in progress + 14:00 + 18:00 (09:00 ended, 15:00 cancelled)');
  assert.ok(card('حصص اليوم').textContent.includes('ملغاة: 1'));
  // time passes: 14:30 -> the 14:00 lecture has ended; the page refreshes itself on the next tick
  clock = new Date(2027, 0, 30, 14, 30, 0).getTime(); E('homeTick()'); await sleep(400);
  console.log('at 14:30 remaining =', val('الحصص المتبقية اليوم')); assert.equal(val('الحصص المتبقية اليوم'), '1');
  clock = new Date(2027, 0, 30, 18, 31, 0).getTime(); E('homeTick()'); await sleep(400); assert.equal(val('الحصص المتبقية اليوم'), '0');
  // cancelling a lecture from the page lowers it too; restoring raises it again
  clock = new Date(2027, 0, 30, 12, 0, 0).getTime(); E('render()'); await sleep(400); assert.equal(val('الحصص المتبقية اليوم'), '3');
  const b = w.document.querySelector('[data-cx]'); assert.ok(b); w.document.querySelectorAll('[data-cx]')[w.document.querySelectorAll('[data-cx]').length - 1].click(); await sleep(60); $('.m #dok').click(); await sleep(400);
  assert.equal(val('الحصص المتبقية اليوم'), '2', 'a cancelled lecture is no longer remaining');
  // a new day: the page redraws
  clock = new Date(2027, 0, 31, 8, 0, 0).getTime(); E('homeTick()'); await sleep(400); assert.equal(val('الحصص المتبقية اليوم'), '0'); assert.equal(val('حصص اليوم'), '0');
  assert.deepEqual(errs, [], 'no script errors'); console.log('HOME UI OK'); process.exit(0);
})().catch(e => { console.error('FAIL', e && (e.message || e)); process.exit(1); });
