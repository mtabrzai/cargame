'use strict';
// Every requirement must name how it is checked, and every named check must really exist.
const fs = require('fs'), path = require('path'), read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const src = { unit: read('unit.js'), link: read('smoke.js'), play: read('playtest.py'), device: read('device.js') };
const rows = [...read('../requirements.md').matchAll(/^\| ([GHST]\d+) \| (.+?) \| ([^|]+?) \|$/gm)];
let fails = 0; const person = [];
for (const [, id, text, how] of rows) for (const h of how.split(',').map((x) => x.trim())) {
  if (h === 'person') { person.push(`${id}: ${text.replace(/\*/g, '')}`); continue; }
  if (!src[h] || !new RegExp(`['"\`]${id} `).test(src[h])) { console.log(`FAIL: ${id} says it is checked by "${h}", but no such test exists`); fails++; }
}
const ids = new Set(rows.map((r) => r[1]));
for (const [k, s] of Object.entries(src)) for (const m of s.matchAll(/['"`]([GHST]\d+) /g)) if (!ids.has(m[1])) { console.log(`FAIL: ${k} tests ${m[1]}, which is not in requirements.md`); fails++; }
console.log(`${rows.length} requirements, ${rows.length - person.length} checked automatically${fails ? '' : ', all of them have a test'}.\nNeeds a person with a real TV and phone:`);
person.forEach((p) => console.log('  - ' + p)); process.exit(fails || !rows.length ? 1 : 0);
