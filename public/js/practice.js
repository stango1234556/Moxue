import { InkCanvas } from './brush.js';
import {
  loadStrokes,
  fitCanvas,
  drawGrid,
  setGlyphTransform,
  strokeMatches,
  medianToPoints,
  glyphSVG,
} from './hanzi.js';
import { getSettings, saveSettings, saveResult, getProgress } from './store.js';
import { esc, api, nextCharacter, wait, speakButton } from './util.js';

const MODES = {
  trace: { zh: '描', label: 'Trace', help: 'Write over the faint model. The next stroke is highlighted.' },
  copy: { zh: '临', label: 'Copy', help: 'Copy the model beside the grid onto a blank square.' },
  recall: {
    zh: '默',
    label: 'Recall',
    help: 'Write it from memory, using only the pinyin and meaning. You get a hint after two misses. Pressing Show me first limits your grade to 可 (pass).',
  },
};

const GRIDS = {
  mi: '米字格 (with diagonals)',
  tian: '田字格 (quarters)',
  jiu: '九宫格 (ninths)',
  none: 'None',
};
const STYLES = { brush: 'Brush', pen: 'Pen' };
const GRADES = { 优: 'Excellent', 良: 'Good', 可: 'Pass' };
const HINT = 'rgba(178, 52, 40, 0.85)';

const options = (map, selected) =>
  Object.entries(map)
    .map(
      ([value, label]) =>
        `<option value="${value}" ${value === selected ? 'selected' : ''}>${label}</option>`,
    )
    .join('');

export function settingsControls(s) {
  return `
    <label class="field"><span>Style</span>
      <select name="style">${options(STYLES, s.style)}</select></label>
    <label class="field"><span>Size</span>
      <input type="range" name="size" min="0.018" max="0.05" step="0.001" value="${s.size}"></label>
    <label class="field"><span>Grid</span>
      <select name="grid">${options(GRIDS, s.grid)}</select></label>`;
}

export function bindSettings(container, ink, onGridChange) {
  container.addEventListener('input', (e) => {
    const { name, value } = e.target;
    if (name === 'size') {
      ink.setSettings({ size: Number(value) });
      saveSettings({ size: Number(value) });
    } else if (name === 'style') {
      ink.setSettings({ style: value });
      saveSettings({ style: value });
    } else if (name === 'grid') {
      saveSettings({ grid: value });
      onGridChange(value);
    }
  });
}

export function downloadImage(ink, paper, name) {
  const link = document.createElement('a');
  link.href = ink.toPNG(getComputedStyle(paper).backgroundColor || '#f4efe3');
  link.download = `moxue-${name}.png`;
  link.click();
}

function template(ch, mode, settings, quizSet) {
  const modeButtons = Object.entries(MODES)
    .map(
      ([key, m]) =>
        `<button role="tab" data-mode="${key}" aria-selected="${key === mode}"><b>${m.zh}</b> ${m.label}</button>`,
    )
    .join('');

  return `
    <section class="studio">
      <div class="studio-main">
        <div class="paper" id="paper">
          <canvas class="guide"></canvas>
          <canvas class="overlay"></canvas>
        </div>
        <p class="message" id="message" aria-live="polite">Loading…</p>
        <div class="order" id="order">
          <h2>Stroke order</h2>
          <div class="order-strip" id="strip"></div>
        </div>
      </div>
      <aside class="studio-side">
        ${
          quizSet
            ? `<p class="eyebrow">Quiz · ${esc(quizSet.title)}</p>`
            : '<a class="back" href="#/practice">← All characters</a>'
        }
        <div class="char-head">
          <div class="model" id="model"></div>
          <div>
            <h1 class="char-title" id="char-title" lang="zh">${esc(ch)}</h1>
            <div class="say"><p class="pinyin" id="pinyin"></p>${speakButton(ch)}</div>
            <p class="meaning" id="meaning"></p>
          </div>
        </div>
        <div class="facts">
          <div class="fact"><span>Strokes</span><b id="count"></b></div>
          <div class="fact" id="radical"></div>
        </div>
        <div class="stroke-dots" id="dots"></div>
        <div class="segmented" role="tablist" aria-label="Practice mode">${modeButtons}</div>
        <p class="hint" id="mode-help">${MODES[mode].help}</p>
        <div class="actions">
          <button class="btn primary" id="show">▶ Show me</button>
          <button class="btn" id="restart">Restart</button>
        </div>
        <details class="settings">
          <summary>Brush &amp; grid</summary>
          <div class="settings-body" id="settings">${settingsControls(settings)}</div>
        </details>
      </aside>
    </section>
    <dialog class="result" id="result"></dialog>`;
}

export async function mountPractice(root, ch, { quizSet = null } = {}) {
  const settings = getSettings();
  let mode = quizSet ? 'recall' : MODES[settings.mode] ? settings.mode : 'trace';
  let grid = settings.grid;

  root.innerHTML = template(ch, mode, settings, quizSet);
  const $ = (selector) => root.querySelector(selector);
  const paper = $('#paper');
  const guide = $('.guide');
  const overlay = $('.overlay');
  const ink = new InkCanvas(paper, settings);

  let data;
  let info;
  try {
    [data, info] = await Promise.all([
      loadStrokes(ch),
      api(`/api/characters/${encodeURIComponent(ch)}`).catch(() => ({})),
    ]);
  } catch {
    ink.destroy();
    root.innerHTML = `
      <div class="page-head">
        <h1>No stroke data for “${esc(ch)}”</h1>
        <p class="lede">Try a different character. Most common simplified characters are available.</p>
        <p><a class="btn" href="#/practice">← All characters</a></p>
      </div>`;
    return null;
  }

  const n = data.medians.length;
  const hasClue = Boolean(info.pinyin || info.meaning);
  let index = 0;
  let mistakes = 0;
  let misses = 0;
  let runId = 0;
  let demoRunning = false;
  let peeked = false;
  let done = false;
  let flashTimer;

  // Without pinyin or a meaning there is nothing to recall from, so the character stays visible.
  const isHidden = () => mode === 'recall' && hasClue && !done && !demoRunning;

  function setMessage(text, tone = '') {
    $('#message').textContent = text;
    $('#message').dataset.tone = tone;
  }

  function promptText() {
    if (mode !== 'recall') return `Write stroke 1 of ${n}.`;
    if (!hasClue)
      return `There is no pinyin or meaning for this character, so it is shown. Write it from the model.`;
    const clue = [info.pinyin, info.meaning && `“${info.meaning}”`].filter(Boolean).join(' ');
    return `Write the character for ${clue}.`;
  }

  function renderSide() {
    const hidden = isHidden();
    $('#char-title').textContent = hidden ? '?' : ch;
    $('#pinyin').textContent = info.pinyin || '';
    $('#meaning').textContent = info.meaning || '';
    $('#count').textContent = n;

    $('#model').innerHTML = hidden
      ? '<span class="model-hidden">?</span>'
      : glyphSVG(data.paths, { on: (i) => mode === 'copy' || i < index });

    const radical = data.radical;
    $('#radical').innerHTML =
      radical.length && radical.length < n && !hidden
        ? `<span>Radical</span>${glyphSVG(data.paths, { on: (i) => radical.includes(i) })}`
        : '';

    const dots = Array.from({ length: n }, (_, i) => {
      const cls = i < index ? 'on' : i === index && !done ? 'cur' : '';
      return `<span class="${cls}"></span>`;
    });
    $('#dots').innerHTML = `${dots.join('')}<small>${Math.min(index, n)} / ${n} written</small>`;

    $('#order').hidden = hidden;
    $('#strip').innerHTML = hidden
      ? ''
      : data.paths
          .map((_, i) => {
            const cls = i < index ? 'done' : i === index && !done ? 'cur' : '';
            const svg = glyphSVG(data.paths, { on: (j) => j < i, current: (j) => j === i });
            return `<figure class="${cls}">${svg}<figcaption>${i + 1}</figcaption></figure>`;
          })
          .join('');
  }

  function drawGuide() {
    const S = fitCanvas(guide);
    const ctx = guide.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, S, S);
    drawGrid(ctx, S, grid);
    if (mode === 'trace') {
      setGlyphTransform(ctx, S);
      ctx.fillStyle = 'rgba(30, 26, 22, 0.09)';
      data.outlines.forEach((outline) => ctx.fill(outline));
    }
  }

  function drawOverlay(rejected = null) {
    const S = fitCanvas(overlay);
    const ctx = overlay.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, S, S);
    if (done || index >= n) return;
    if (mode !== 'trace' && misses < 2 && !rejected) return;
    if (mode === 'recall' && misses < 2) {
      drawRejected(ctx, S, rejected);
      return;
    }

    setGlyphTransform(ctx, S);
    ctx.fillStyle = rejected ? 'rgba(178, 52, 40, 0.38)' : 'rgba(178, 52, 40, 0.14)';
    ctx.fill(data.outlines[index]);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    drawStartArrow(ctx, S, data.medians[index]);
    drawRejected(ctx, S, rejected);
  }

  function drawStartArrow(ctx, S, median) {
    const start = { x: median[0].x * S, y: median[0].y * S };
    ctx.fillStyle = ctx.strokeStyle = HINT;
    ctx.beginPath();
    ctx.arc(start.x, start.y, S * 0.012, 0, Math.PI * 2);
    ctx.fill();
    if (median.length < 2) return;

    const ahead = median[Math.min(median.length - 1, 2)];
    const angle = Math.atan2(ahead.y * S - start.y, ahead.x * S - start.x);
    const len = S * 0.035;
    const tip = { x: start.x + Math.cos(angle) * len, y: start.y + Math.sin(angle) * len };
    const wing = (a) => [tip.x + Math.cos(a) * len * 0.4, tip.y + Math.sin(a) * len * 0.4];

    ctx.lineWidth = Math.max(1.5, S / 300);
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(tip.x, tip.y);
    ctx.moveTo(...wing(angle + 2.5));
    ctx.lineTo(tip.x, tip.y);
    ctx.lineTo(...wing(angle - 2.5));
    ctx.stroke();
  }

  function drawRejected(ctx, S, points) {
    if (!points || points.length < 2) return;
    ctx.strokeStyle = 'rgba(178, 52, 40, 0.6)';
    ctx.lineWidth = Math.max(1.5, S / 300);
    ctx.setLineDash([S / 120, S / 120]);
    ctx.beginPath();
    points.forEach((p, i) => (i ? ctx.lineTo(p.x * S, p.y * S) : ctx.moveTo(p.x * S, p.y * S)));
    ctx.stroke();
    ctx.setLineDash([]);
  }

  function restart(text) {
    runId++;
    closeResult();
    clearTimeout(flashTimer);
    ink.cancelStroke();
    ink.clear();
    index = 0;
    mistakes = 0;
    misses = 0;
    done = false;
    demoRunning = false;
    ink.setEnabled(true);
    paper.classList.remove('fading');
    drawGuide();
    drawOverlay();
    renderSide();
    setMessage(text || promptText());
  }

  function closeResult() {
    const dialog = $('#result');
    if (dialog.open) dialog.close();
  }

  const allowedMisses = Math.ceil(n / 3);

  function gradeFor() {
    // Watching the answer before a recall attempt caps the grade.
    if (peeked && mode === 'recall') return '可';
    if (mistakes === 0) return '优';
    return mistakes <= allowedMisses ? '良' : '可';
  }

  function gradeScale(grade) {
    const misses = (k) => `${k} ${k === 1 ? 'miss' : 'misses'}`;
    const rows = [
      ['优', 'no misses'],
      ['良', `up to ${misses(allowedMisses)}`],
      ['可', `more than ${misses(allowedMisses)}`],
    ];
    const items = rows.map(([g, rule]) => {
      const text = `<span lang="zh">${g}</span> ${rule}`;
      return g === grade ? `<b>${text}</b>` : text;
    });
    return `<p class="grade-scale">${items.join(' · ')}</p>`;
  }

  async function complete() {
    const run = runId;
    done = true;
    ink.setEnabled(false);
    drawOverlay();
    renderSide();

    const grade = gradeFor();
    const record = saveResult(ch, grade, mode);
    const nextMode = { trace: 'copy', copy: 'recall' }[mode];
    setMessage(`Complete: ${GRADES[grade]}.`, 'good');

    const next = quizSet
      ? { href: `#/quiz/${quizSet.id}`, label: 'Next question →' }
      : await nextCharacter(ch).then((c) =>
          c
            ? { href: `#/practice/${encodeURIComponent(c)}`, label: `Next: ${esc(c)} →` }
            : { href: '#/practice', label: 'All characters →' },
        );
    if (run !== runId) return;

    const suggestion =
      nextMode && !quizSet && grade !== '可'
        ? `<p class="hint">Ready for the next step? Try <b>${MODES[nextMode].zh} ${MODES[nextMode].label}</b> mode.</p>`
        : '';

    const dialog = $('#result');
    dialog.innerHTML = `
      <div class="seal" aria-hidden="true">${grade}</div>
      <h2><span lang="zh">${esc(ch)}</span> · ${GRADES[grade]}</h2>
      <p>${esc([info.pinyin, info.meaning].filter(Boolean).join(' · '))}</p>
      <p>${n} strokes · ${mistakes} ${mistakes === 1 ? 'miss' : 'misses'} · practiced ${record.sessions}×</p>
      ${gradeScale(grade)}
      ${peeked && mode === 'recall' ? '<p class="hint">You watched the answer first, so this counts as a pass.</p>' : ''}
      ${suggestion}
      <div class="actions">
        <button class="btn" data-action="again">Again</button>
        ${nextMode && !quizSet ? `<button class="btn" data-action="mode" data-mode="${nextMode}">${MODES[nextMode].label} mode</button>` : ''}
        <a class="btn primary" href="${next.href}">${next.label}</a>
      </div>`;
    await wait(500);
    if (run === runId && !dialog.open && root.contains(dialog)) dialog.showModal();
  }

  function onStrokeEnd(stroke) {
    if (demoRunning || done) return;
    const points = stroke.points;

    if (strokeMatches(points, data.medians[index])) {
      index++;
      misses = 0;
      renderSide();
      drawOverlay();
      if (index === n) complete();
      else setMessage(`Good. Stroke ${index + 1} of ${n}.`, 'good');
      return;
    }

    mistakes++;
    misses++;
    ink.undo();
    const other = data.medians.findIndex((m, j) => j > index && strokeMatches(points, m));
    if (other > -1) {
      setMessage(
        `That is stroke ${other + 1}. Stroke order matters: write stroke ${index + 1} first.`,
        'bad',
      );
    } else if (misses >= 2) {
      setMessage('Follow the highlighted shape. Start at the dot and go the way the arrow points.', 'bad');
    } else {
      setMessage(`Not quite. Try stroke ${index + 1} again.`, 'bad');
    }
    drawOverlay(points);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => drawOverlay(), 1100);
  }

  async function showMe() {
    if (demoRunning) return;
    restart();
    const run = runId;
    const stillRunning = () => run === runId;
    demoRunning = true;
    if (mode === 'recall') peeked = true;
    ink.setEnabled(false);
    renderSide();
    setMessage('Watch the order and direction of each stroke…');
    overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);

    for (let i = 0; i < n; i++) {
      index = i;
      renderSide();
      await ink.playStroke(medianToPoints(data.medians[i]));
      await wait(180);
      if (!stillRunning()) return;
    }
    index = n;
    renderSide();
    await wait(900);
    if (!stillRunning()) return;
    paper.classList.add('fading');
    await wait(600);
    if (!stillRunning()) return;
    restart(`Your turn. ${promptText()}`);
  }

  function setMode(newMode) {
    mode = newMode;
    peeked = false;
    if (!quizSet) saveSettings({ mode });
    root.querySelectorAll('.segmented [data-mode]').forEach((btn) => {
      btn.setAttribute('aria-selected', String(btn.dataset.mode === mode));
    });
    $('#mode-help').textContent = MODES[mode].help;
    restart();
  }

  ink.on('strokestart', () => {
    clearTimeout(flashTimer);
    if (!done) drawOverlay();
  });
  ink.on('strokeend', onStrokeEnd);

  $('#result').addEventListener('click', (e) => {
    // A click on the backdrop lands on the dialog element itself.
    if (e.target === e.currentTarget) return closeResult();
    const button = e.target.closest('[data-action]');
    if (!button) return;
    if (button.dataset.action === 'mode') {
      setMode(button.dataset.mode);
    } else {
      peeked = false;
      restart();
    }
  });
  root.querySelector('.segmented').addEventListener('click', (e) => {
    const button = e.target.closest('[data-mode]');
    if (button) setMode(button.dataset.mode);
  });
  $('#show').addEventListener('click', showMe);
  $('#restart').addEventListener('click', () => restart());
  bindSettings($('#settings'), ink, (value) => {
    grid = value;
    drawGuide();
  });

  const resizeObserver = new ResizeObserver(() => {
    drawGuide();
    drawOverlay();
  });
  resizeObserver.observe(paper);

  const best = getProgress()[ch]?.best;
  if (best) restart(`Welcome back (best: ${best}). ${promptText()}`);
  else if (mode === 'recall') restart();
  else restart(`${promptText()} Or press “Show me” to watch first.`);

  return () => {
    runId++;
    clearTimeout(flashTimer);
    resizeObserver.disconnect();
    ink.destroy();
  };
}
