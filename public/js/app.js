import { InkCanvas } from './brush.js';
import { loadStrokes, fitCanvas, drawGrid, medianToPoints, resample } from './hanzi.js';
import { mountPractice, settingsControls, bindSettings, downloadImage } from './practice.js';
import { getSettings, getProgress } from './store.js';
import { esc, api, wait, initSpeech, speakButton } from './util.js';

const root = document.getElementById('app');
const HERO_CHAR = '学';

async function homePage() {
  const practiced = Object.keys(getProgress()).length;
  root.innerHTML = `
    <section class="hero">
      <div class="hero-text">
        <p class="eyebrow">汉字 · Hànzì</p>
        <h1>Learn to write Chinese characters, stroke by stroke.</h1>
        <p class="lede">Watch each character drawn in the correct stroke order. Then trace it, copy it,
          and write it from memory. Every stroke is checked for shape, direction and order, and you
          learn the meaning, pinyin and radical as you go.</p>
        <div class="actions">
          <a class="btn primary" href="#/practice/${encodeURIComponent('一')}">Start with 一</a>
          <a class="btn" href="#/learn">Read the lessons</a>
        </div>
        ${
          practiced
            ? `<p class="hint">You have practiced ${practiced} character${practiced > 1 ? 's' : ''}. <a href="#/practice">Continue →</a></p>`
            : ''
        }
      </div>
      <div class="hero-paper">
        <div class="paper" id="hero-paper"><canvas class="guide"></canvas></div>
        <p class="caption">学 xué, “to study”: 8 strokes, written top to bottom.</p>
      </div>
    </section>
    <section class="pillars">
      <a href="#/learn" class="pillar">
        <span class="big">学</span><h3>Learn</h3>
        <p>How characters are built: strokes, stroke-order rules, radicals and structure.</p>
      </a>
      <a href="#/practice" class="pillar">
        <span class="big">练</span><h3>Practice</h3>
        <p>70 characters in themed sets, plus any of 9,000 more. Trace, then copy, then recall.</p>
      </a>
      <a href="#/quiz" class="pillar">
        <span class="big">考</span><h3>Quiz</h3>
        <p>See the pinyin and meaning, then write the character from memory.</p>
      </a>
    </section>`;

  const host = root.querySelector('#hero-paper');
  const guide = host.querySelector('.guide');
  const ink = new InkCanvas(host, { interactive: false, size: 0.034 });
  const drawGuide = () => drawGrid(guide.getContext('2d'), fitCanvas(guide), 'mi', 'rgba(178,52,40,0.35)');
  drawGuide();
  const resizeObserver = new ResizeObserver(drawGuide);
  resizeObserver.observe(host);

  let alive = true;
  loadStrokes(HERO_CHAR)
    .then(async (data) => {
      while (alive) {
        for (const median of data.medians) {
          if (!alive) return;
          await ink.playStroke(medianToPoints(median, 0.8));
          await wait(220);
        }
        await wait(2600);
        if (!alive) return;
        host.classList.add('fading');
        await wait(700);
        ink.clear();
        host.classList.remove('fading');
        await wait(500);
      }
    })
    .catch(() => {});

  return () => {
    alive = false;
    resizeObserver.disconnect();
    ink.destroy();
  };
}

async function lessonsPage() {
  const token = routeId;
  const lessons = await api('/api/lessons');
  if (token !== routeId) return;
  const items = lessons
    .map(
      (l, i) => `
        <li><a href="#/learn/${l.id}">
          <span class="num">${String(i + 1).padStart(2, '0')}</span>
          <span class="zh">${esc(l.zh)}</span>
          <span class="body"><b>${esc(l.title)}</b><small>${esc(l.summary)}</small></span>
          <span class="arrow">→</span>
        </a></li>`,
    )
    .join('');

  root.innerHTML = `
    <header class="page-head">
      <p class="eyebrow">学 · Lessons</p>
      <h1>How Chinese characters work</h1>
      <p class="lede">Short lessons, in order. Each one links to characters you can practice straight away.</p>
    </header>
    <ol class="lesson-list">${items}</ol>`;
}

const practiceLink = (ch) =>
  `<a class="chip" href="#/practice/${encodeURIComponent(ch)}"><b>${esc(ch)}</b> Practice →</a>`;

function lessonItem(item) {
  return `
    <div class="item">
      <div class="item-glyph" lang="zh">${esc(item.glyph)}</div>
      <div>
        <h3>${esc(item.name)} <span class="pinyin">${esc(item.pinyin)}</span></h3>
        <p>${esc(item.tip)}</p>
        ${item.practice ? practiceLink(item.practice) : ''}
      </div>
    </div>`;
}

function lessonSection(section) {
  return `
    <section class="lesson-section">
      ${section.heading ? `<h2>${esc(section.heading)}</h2>` : ''}
      ${(section.body || []).map((p) => `<p>${esc(p)}</p>`).join('')}
      ${section.items ? `<div class="item-grid">${section.items.map(lessonItem).join('')}</div>` : ''}
      ${section.practice ? `<p>${practiceLink(section.practice)}</p>` : ''}
    </section>`;
}

async function lessonPage(id) {
  const token = routeId;
  const lesson = await api(`/api/lessons/${encodeURIComponent(id)}`);
  if (token !== routeId) return;
  const prev = lesson.prev
    ? `<a href="#/learn/${lesson.prev.id}">← ${esc(lesson.prev.title)}</a>`
    : '<span></span>';
  const next = lesson.next
    ? `<a href="#/learn/${lesson.next.id}">${esc(lesson.next.title)} →</a>`
    : '<a href="#/practice">Go practice →</a>';

  root.innerHTML = `
    <article class="lesson">
      <a class="back" href="#/learn">← All lessons</a>
      <header class="page-head">
        <p class="eyebrow" lang="zh">${esc(lesson.zh)}</p>
        <h1>${esc(lesson.title)}</h1>
        <p class="lede">${esc(lesson.summary)}</p>
      </header>
      ${lesson.sections.map(lessonSection).join('')}
      <nav class="lesson-nav">${prev}${next}</nav>
    </article>`;
}

function characterTile(c, grade) {
  return `
    <a class="tile" href="#/practice/${encodeURIComponent(c.char)}" title="${esc(c.pinyin)}: ${esc(c.meaning)}">
      <span class="tile-char" lang="zh">${esc(c.char)}</span>
      <span class="tile-pinyin">${esc(c.pinyin)}</span>
      <span class="tile-meaning">${esc(c.meaning)}</span>
      ${grade ? `<span class="mini-seal">${esc(grade)}</span>` : ''}
    </a>`;
}

const charInfo = (ch) => api(`/api/characters/${encodeURIComponent(ch)}`).catch(() => ({ char: ch }));

// Characters whose most recent grade was 可, least recently practiced first, plus the next
// few characters from the sets that haven't been practiced yet.
async function studySections(sets, progress) {
  const review = Object.entries(progress)
    .filter(([, p]) => (p.lastGrade || p.best) === '可')
    .sort(([, a], [, b]) => (a.last || 0) - (b.last || 0))
    .slice(0, 12);
  const upNext = sets
    .flatMap((set) => set.characters)
    .filter((c) => !progress[c.char])
    .slice(0, 6);
  const reviewInfo = await Promise.all(review.map(([ch]) => charInfo(ch)));

  const section = (zh, title, note, tiles) => `
    <section class="set">
      <div class="set-head"><h2><span class="zh">${zh}</span> ${title}</h2><small>${note}</small></div>
      <div class="tiles">${tiles}</div>
    </section>`;

  return [
    review.length
      ? section(
          '复习',
          'Review',
          'You passed these with 可 last time. Try for 良 or 优.',
          reviewInfo.map((c) => characterTile(c, '可')).join(''),
        )
      : '',
    upNext.length
      ? section(
          '新',
          'Up next',
          'Characters you haven’t practiced yet',
          upNext.map((c) => characterTile(c)).join(''),
        )
      : '',
  ].join('');
}

// Live preview under the lookup box: one tile per Chinese character typed.
function bindLookup(form) {
  const preview = form.nextElementSibling;
  let requestId = 0;
  const typedChars = () => [...new Set([...form.ch.value].filter((c) => /\p{Script=Han}/u.test(c)))];

  form.ch.addEventListener('input', async () => {
    form.ch.setCustomValidity('');
    const id = ++requestId;
    const chars = typedChars().slice(0, 8);
    const infos = await Promise.all(chars.map(charInfo));
    if (id === requestId) preview.innerHTML = infos.map((c) => characterTile(c)).join('');
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const [ch] = typedChars();
    if (ch) {
      location.hash = `#/practice/${encodeURIComponent(ch)}`;
    } else {
      form.ch.setCustomValidity('Please enter a Chinese character');
      form.ch.reportValidity();
    }
  });
}

async function practiceIndexPage() {
  const token = routeId;
  const sets = await api('/api/sets');
  if (token !== routeId) return;
  const progress = getProgress();
  const study = await studySections(sets, progress);
  if (token !== routeId) return;
  const sections = sets
    .map(
      (set) => `
        <section class="set">
          <div class="set-head">
            <h2><span class="zh">${esc(set.zh)}</span> ${esc(set.title)}</h2>
            <small>Level ${set.level}</small>
            <a class="btn small" href="#/quiz/${set.id}">Quiz this set</a>
          </div>
          <div class="tiles">${set.characters.map((c) => characterTile(c, progress[c.char]?.best)).join('')}</div>
        </section>`,
    )
    .join('');

  root.innerHTML = `
    <header class="page-head">
      <p class="eyebrow">练 · Practice</p>
      <h1>Choose a character</h1>
      <p class="lede">Start with the numbers. A red seal marks your best grade for each character:
        优 excellent, 良 good, 可 pass.</p>
      <form class="lookup" id="lookup">
        <input name="ch" maxlength="20" placeholder="Search any character or word, e.g. 猫 or 中国" aria-label="Search for Chinese characters" lang="zh" autocomplete="off">
        <button class="btn">Practice</button>
      </form>
      <div class="tiles lookup-preview" aria-live="polite"></div>
    </header>
    ${study}
    ${sections}`;

  bindLookup(root.querySelector('#lookup'));
}

let lastQuizChar = null;

function quizChooser(sets) {
  const progress = getProgress();
  const cards = sets
    .map((set) => {
      const learned = set.characters.filter((c) => progress[c.char]).length;
      return `
        <a class="pillar quiz-card" href="#/quiz/${set.id}">
          <span class="big" lang="zh">${esc(set.zh)}</span>
          <h3>${esc(set.title)}</h3>
          <p lang="zh" class="quiz-chars">${esc(set.characters.map((c) => c.char).join(' '))}</p>
          <p>${learned} of ${set.characters.length} practiced · Level ${set.level}</p>
        </a>`;
    })
    .join('');

  root.innerHTML = `
    <header class="page-head">
      <p class="eyebrow">考 · Quiz</p>
      <h1>Test your memory</h1>
      <p class="lede">Pick a set. You'll see a character's pinyin and meaning, and write it from memory.
        It helps to practice a set in Trace and Copy mode first.</p>
    </header>
    <section class="quiz-grid">${cards}</section>`;
}

async function quizPage(setId, ch) {
  const token = routeId;
  const sets = await api('/api/sets');
  if (token !== routeId) return;
  if (!setId) return quizChooser(sets);

  const set = sets.find((s) => s.id === setId);
  if (!set) return notFoundPage();

  if (!ch) {
    const pool = set.characters.map((c) => c.char).filter((c) => c !== lastQuizChar);
    const pick = pool[Math.floor(Math.random() * pool.length)];
    location.replace(`#/quiz/${setId}/${encodeURIComponent(pick)}`);
    return;
  }
  lastQuizChar = ch;
  return mountPractice(root, ch, { quizSet: set });
}

// Sends the strokes on the scratchpad to the server after each change and shows the guesses.
function createRecognition(panel, ink) {
  let requestId = 0;
  let candidates = [];
  let selected = 0;
  let written = 0;

  const empty = '<p class="hint">Write a character and it will be recognized here.</p>';
  panel.innerHTML = empty;

  function orderNote(c) {
    if (c.inOrder === true) {
      return '<p class="order-note good">✓ Your stroke order matches the standard order.</p>';
    }
    if (c.inOrder === false) {
      return '<p class="order-note warn">Your stroke order is different from the standard order. Open it in Practice to see the correct order.</p>';
    }
    return `<p class="order-note">You wrote ${written} stroke${written === 1 ? '' : 's'}, and ${esc(c.char)} has ${c.strokes}.</p>`;
  }

  function render() {
    if (!candidates.length) {
      panel.innerHTML = written ? '<p class="hint">No match yet. Keep writing.</p>' : empty;
      return;
    }
    const c = candidates[selected];
    const alternatives = candidates
      .map((alt, i) =>
        i === selected
          ? ''
          : `<button class="alt" data-index="${i}" lang="zh" title="${esc(alt.pinyin || '')}">${esc(alt.char)}</button>`,
      )
      .join('');

    panel.innerHTML = `
      <p class="recognition-label">${selected === 0 ? 'Looks like' : 'You picked'}</p>
      <div class="guess">
        <span class="guess-char" lang="zh">${esc(c.char)}</span>
        <div>
          <div class="say">${c.pinyin ? `<p class="pinyin">${esc(c.pinyin)}</p>` : ''}${speakButton(c.char)}</div>
          ${c.meaning ? `<p class="meaning">${esc(c.meaning)}</p>` : ''}
          <p class="hint">${c.strokes} strokes</p>
        </div>
      </div>
      ${orderNote(c)}
      <a class="btn primary" href="#/practice/${encodeURIComponent(c.char)}">Practice ${esc(c.char)} →</a>
      <p class="recognition-label">Other guesses</p>
      <div class="alternatives">${alternatives}</div>`;
  }

  panel.addEventListener('click', (e) => {
    const button = e.target.closest('[data-index]');
    if (!button) return;
    selected = Number(button.dataset.index);
    render();
  });

  async function update() {
    const id = ++requestId;
    written = ink.strokes.length;
    if (!written) {
      candidates = [];
      return render();
    }
    const strokes = ink.strokes.map((s) =>
      resample(s.points, 24).map((p) => [Number(p.x.toFixed(4)), Number(p.y.toFixed(4))]),
    );
    panel.classList.add('busy');
    try {
      const res = await fetch('/api/recognize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ strokes }),
      });
      if (!res.ok) throw new Error(res.statusText);
      const data = await res.json();
      if (id !== requestId) return;
      candidates = data.candidates;
      selected = 0;
      render();
    } catch {
      if (id === requestId) panel.innerHTML = '<p class="hint">Recognition is unavailable right now.</p>';
    } finally {
      if (id === requestId) panel.classList.remove('busy');
    }
  }

  return { update };
}

async function scratchpadPage() {
  const settings = getSettings();
  root.innerHTML = `
    <section class="studio">
      <div class="studio-main">
        <div class="paper" id="paper"><canvas class="guide"></canvas></div>
        <p class="message">Write one character. It is recognized as you go, and nothing is graded.</p>
      </div>
      <aside class="studio-side">
        <p class="eyebrow">写 · Scratchpad</p>
        <h1 class="side-title">Free writing</h1>
        <div class="recognition" id="recognition" aria-live="polite"></div>
        <div class="actions">
          <button class="btn" id="undo">Undo</button>
          <button class="btn" id="clear">Clear</button>
          <button class="btn" id="save">Save image</button>
        </div>
        <details class="settings">
          <summary>Brush &amp; grid</summary>
          <div class="settings-body" id="settings">${settingsControls(settings)}</div>
        </details>
        <p class="hint">Ctrl+Z undoes the last stroke.</p>
      </aside>
    </section>`;

  const paper = root.querySelector('#paper');
  const guide = paper.querySelector('.guide');
  const ink = new InkCanvas(paper, settings);
  let grid = settings.grid;

  const drawGuide = () => {
    const S = fitCanvas(guide);
    const ctx = guide.getContext('2d');
    ctx.clearRect(0, 0, S, S);
    drawGrid(ctx, S, grid);
  };
  drawGuide();
  const resizeObserver = new ResizeObserver(drawGuide);
  resizeObserver.observe(paper);

  bindSettings(root.querySelector('#settings'), ink, (value) => {
    grid = value;
    drawGuide();
  });
  const recognition = createRecognition(root.querySelector('#recognition'), ink);
  const undo = () => {
    ink.undo();
    recognition.update();
  };
  ink.on('strokeend', recognition.update);
  root.querySelector('#undo').onclick = undo;
  root.querySelector('#clear').onclick = () => {
    ink.clear();
    recognition.update();
  };
  root.querySelector('#save').onclick = () => downloadImage(ink, paper, 'scratchpad');

  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
      e.preventDefault();
      undo();
    }
  };
  window.addEventListener('keydown', onKey);

  return () => {
    resizeObserver.disconnect();
    ink.destroy();
    window.removeEventListener('keydown', onKey);
  };
}

function notFoundPage(message = 'Page not found') {
  root.innerHTML = `
    <div class="page-head">
      <h1>${esc(message)}</h1>
      <p><a href="#/">Go home</a></p>
    </div>`;
}

const routes = {
  '': () => homePage(),
  learn: (id) => (id ? lessonPage(id) : lessonsPage()),
  practice: (ch) => (ch ? mountPractice(root, ch) : practiceIndexPage()),
  quiz: (setId, ch) => quizPage(setId, ch),
  write: () => scratchpadPage(),
};

let cleanup = null;
let routeId = 0;

async function route() {
  const id = ++routeId;
  cleanup?.();
  cleanup = null;

  let page = '';
  let args = [];
  try {
    [page = '', ...args] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  } catch {
    page = null; // Malformed URL encoding.
  }
  document.querySelectorAll('.nav a').forEach((a) => {
    a.classList.toggle('active', a.dataset.page === page);
  });
  window.scrollTo(0, 0);

  try {
    const handler = routes[page];
    const teardown = handler ? await handler(...args) : notFoundPage();
    if (typeof teardown === 'function') {
      // A newer navigation started while this page was loading.
      if (id !== routeId) teardown();
      else cleanup = teardown;
    }
  } catch (err) {
    console.error(err);
    if (id === routeId) notFoundPage(err.status === 404 ? 'Page not found' : 'Something went wrong');
  }
}

initSpeech();
window.addEventListener('hashchange', route);
route();
