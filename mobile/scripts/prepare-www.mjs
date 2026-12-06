// Copies the Cairo font (the same font the web app loads from Google Fonts) into www/fonts so the app works fully offline.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', '@fontsource', 'cairo');
const out = join(root, 'www', 'fonts');
if (!existsSync(src)) { console.error('Run `npm install` first (needs @fontsource/cairo).'); process.exit(1); }
mkdirSync(out, { recursive: true });

let css = '';
for (const subset of ['arabic', 'latin']) {
  for (const w of [400, 600, 700]) {
    const f = join(src, `${subset}-${w}.css`);
    if (!existsSync(f)) { console.error('missing', f); process.exit(1); }
    css += readFileSync(f, 'utf8').replace(/\.\/files\//g, './') + '\n';
  }
}
for (const f of readdirSync(join(src, 'files'))) {
  if (/^cairo-(arabic|latin)-(400|600|700)-normal\.woff2?$/.test(f)) cpSync(join(src, 'files', f), join(out, f));
}
writeFileSync(join(out, 'fonts.css'), css);
console.log('fonts ready:', readdirSync(out).length, 'files');
