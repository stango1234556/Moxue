// Downloads the Make Me a Hanzi dictionary and writes a compact pinyin + meaning file.
// Run with `npm run build:dictionary`; the output is committed, so this is only needed to refresh it.

import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = 'https://raw.githubusercontent.com/skishore/makemeahanzi/master/dictionary.txt';
const OUTPUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'hanzi-dictionary.json');
const MAX_MEANING = 60;

function shortMeaning(definition = '') {
  const parts = definition
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  let meaning = parts[0] || '';
  if (parts[1] && meaning.length + parts[1].length + 2 <= MAX_MEANING) meaning += `; ${parts[1]}`;
  return meaning.length > MAX_MEANING ? `${meaning.slice(0, MAX_MEANING - 1).trimEnd()}…` : meaning;
}

const res = await fetch(SOURCE);
if (!res.ok) throw new Error(`Download failed: ${res.status} ${res.statusText}`);
const text = await res.text();

const dictionary = {};
for (const line of text.split('\n')) {
  if (!line.trim()) continue;
  const entry = JSON.parse(line);
  if (typeof entry.character !== 'string' || !/^\p{Script=Han}$/u.test(entry.character)) continue;
  const readings = [...new Set(Array.isArray(entry.pinyin) ? entry.pinyin : [])].filter(
    (p) => typeof p === 'string',
  );
  const pinyin = readings.slice(0, 2).join(', ');
  const meaning = shortMeaning(typeof entry.definition === 'string' ? entry.definition : '');
  if (pinyin || meaning) dictionary[entry.character] = { pinyin, meaning };
}

await writeFile(OUTPUT, JSON.stringify(dictionary));
console.log(`Wrote ${Object.keys(dictionary).length} characters to ${path.relative(process.cwd(), OUTPUT)}`);
