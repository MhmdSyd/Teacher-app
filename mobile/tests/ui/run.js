// Runs every headless UI check:   npm i --no-save jsdom && node tests/ui/run.js
// (kept out of "npm test" on purpose so the GitHub build needs nothing extra)
const { spawnSync } = require('child_process'), fs = require('fs'), path = require('path');
let bad = 0;
for (const f of fs.readdirSync(__dirname).filter(f => f.endsWith('.js') && f !== 'run.js').sort()) {
  const r = spawnSync(process.execPath, [path.join(__dirname, f)], { encoding: 'utf8' });
  const last = (r.stdout + r.stderr).split('\n').filter(l => l.trim() && !/Not implemented|Could not load/.test(l)).pop() || '';
  console.log((r.status === 0 ? '  ✓ ' : '  ✗ ') + f.padEnd(26) + last); if (r.status !== 0) bad++;
}
process.exit(bad ? 1 : 0);
