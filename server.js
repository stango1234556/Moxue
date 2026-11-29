import express from 'express';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lessons, characterSets, dictionary } from './data/curriculum.js';
import { loadIndex, recognize } from './recognizer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STROKE_DIR = path.join(__dirname, 'node_modules', 'hanzi-writer-data');
const PORT = process.env.PORT || 3000;

// Pinyin and meanings for every character, with the hand-written curriculum entries taking priority.
const fullDictionary = JSON.parse(
  await readFile(path.join(__dirname, 'data', 'hanzi-dictionary.json'), 'utf8'),
);
const lookup = (ch) => ({ ...(fullDictionary[ch] || {}), ...(dictionary[ch] || {}) });

const app = express();
app.disable('x-powered-by');

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// ---------- API ----------

app.get('/api/lessons', (_req, res) => {
  res.json(lessons.map(({ id, title, zh, summary }) => ({ id, title, zh, summary })));
});

app.get('/api/lessons/:id', (req, res) => {
  const lesson = lessons.find((l) => l.id === req.params.id);
  if (!lesson) return res.status(404).json({ error: 'Lesson not found' });
  const i = lessons.indexOf(lesson);
  res.json({
    ...lesson,
    prev: lessons[i - 1] ? { id: lessons[i - 1].id, title: lessons[i - 1].title } : null,
    next: lessons[i + 1] ? { id: lessons[i + 1].id, title: lessons[i + 1].title } : null,
  });
});

app.get('/api/sets', (_req, res) => {
  res.json(
    characterSets.map((set) => ({
      ...set,
      characters: [...set.characters].map((ch) => ({ char: ch, ...lookup(ch) })),
    })),
  );
});

const isSingleHan = (s) => /^\p{Script=Han}$/u.test(s);

app.get('/api/characters/:char', (req, res) => {
  const ch = req.params.char;
  if (!isSingleHan(ch)) return res.status(400).json({ error: 'Expected a single Chinese character' });
  res.json({ char: ch, ...lookup(ch) });
});

// Stroke outlines + medians (from Make Me a Hanzi via hanzi-writer-data), cached in memory.
const strokeCache = new Map();
app.get('/api/strokes/:char', async (req, res) => {
  const ch = req.params.char;
  if (!isSingleHan(ch)) return res.status(400).json({ error: 'Expected a single Chinese character' });
  try {
    if (!strokeCache.has(ch)) {
      const raw = await readFile(path.join(STROKE_DIR, `${ch}.json`), 'utf8');
      strokeCache.set(ch, JSON.parse(raw));
    }
    res.set('Cache-Control', 'public, max-age=86400');
    res.json(strokeCache.get(ch));
  } catch {
    res.status(404).json({ error: `No stroke data for ${ch}` });
  }
});

// Handwriting recognition. The index takes a few seconds to build, so it loads in the background.
const recognizerReady = loadIndex(STROKE_DIR).then((count) => {
  console.log(`Handwriting recognizer ready (${count} characters)`);
});

const isPoint = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
const isStroke = (s) => Array.isArray(s) && s.length >= 1 && s.length <= 200 && s.every(isPoint);

app.post('/api/recognize', express.json({ limit: '256kb' }), async (req, res) => {
  const strokes = req.body?.strokes;
  if (!Array.isArray(strokes) || strokes.length < 1 || strokes.length > 64 || !strokes.every(isStroke)) {
    return res.status(400).json({ error: 'Expected { strokes: [[[x, y], ...], ...] }' });
  }
  await recognizerReady;
  const candidates = recognize(strokes).map((c) => ({ ...c, ...lookup(c.char) }));
  res.json({ candidates });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

app.listen(PORT, () => {
  console.log(`墨学 Mòxué running at http://localhost:${PORT}`);
});
