// Stroke data uses a 1024 box with y pointing up and a baseline at 900.
// It is mapped into the unit square with some padding.
const PAD = 0.07;
const K = (1 - 2 * PAD) / 1024;

export const toNorm = ([x, y]) => ({ x: PAD + x * K, y: PAD + (900 - y) * K });

const cache = new Map();

export async function loadStrokes(ch) {
  if (!cache.has(ch)) {
    const request = fetch(`/api/strokes/${encodeURIComponent(ch)}`).then((res) => {
      if (!res.ok) throw new Error('No stroke data');
      return res.json();
    });
    cache.set(ch, request);
  }
  try {
    const data = await cache.get(ch);
    return {
      paths: data.strokes,
      outlines: data.strokes.map((d) => new Path2D(d)),
      medians: data.medians.map((m) => m.map(toNorm)),
      radical: data.radStrokes || [],
    };
  } catch (err) {
    cache.delete(ch);
    throw err;
  }
}

export function fitCanvas(canvas) {
  const cssSize = canvas.parentElement.clientWidth;
  const S = Math.round(cssSize * Math.min(window.devicePixelRatio || 1, 2));
  if (canvas.width !== S) canvas.width = canvas.height = S;
  return S;
}

export function setGlyphTransform(ctx, S) {
  ctx.setTransform(S * K, 0, 0, -S * K, S * PAD, S * (PAD + 900 * K));
}

export function drawGrid(ctx, S, type, color = 'rgba(178, 52, 40, 0.5)') {
  const line = (x1, y1, x2, y2) => {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  };
  const lw = Math.max(1, S / 400);

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.strokeStyle = color;
  ctx.lineWidth = lw * 2;
  ctx.strokeRect(lw, lw, S - 2 * lw, S - 2 * lw);

  ctx.lineWidth = lw;
  ctx.setLineDash([S / 80, S / 100]);
  if (type === 'tian' || type === 'mi') {
    line(S / 2, 0, S / 2, S);
    line(0, S / 2, S, S / 2);
  }
  if (type === 'mi') {
    line(0, 0, S, S);
    line(S, 0, 0, S);
  }
  if (type === 'jiu') {
    for (const f of [1 / 3, 2 / 3]) {
      line(S * f, 0, S * f, S);
      line(0, S * f, S, S * f);
    }
  }
  ctx.restore();
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function pathLength(pts) {
  let length = 0;
  for (let i = 1; i < pts.length; i++) length += dist(pts[i - 1], pts[i]);
  return length;
}

export function resample(pts, n) {
  const length = pathLength(pts);
  if (pts.length < 2 || length === 0) return Array.from({ length: n }, () => ({ ...pts[0] }));

  const step = length / (n - 1);
  const out = [{ ...pts[0] }];
  let acc = 0;
  let prev = pts[0];
  let i = 1;
  while (out.length < n - 1 && i < pts.length) {
    const d = dist(prev, pts[i]);
    if (acc + d >= step) {
      const t = (step - acc) / d;
      prev = { x: prev.x + (pts[i].x - prev.x) * t, y: prev.y + (pts[i].y - prev.y) * t };
      out.push(prev);
      acc = 0;
    } else {
      acc += d;
      prev = pts[i];
      i++;
    }
  }
  while (out.length < n) out.push({ ...pts.at(-1) });
  return out;
}

// Compares a written stroke with a reference median by shape, position, direction and length.
export function strokeMatches(user, median) {
  const N = 24;
  const a = resample(user, N);
  const b = resample(median, N);

  let total = 0;
  for (let i = 0; i < N; i++) total += dist(a[i], b[i]);
  const avgDistance = total / N;

  const refLength = pathLength(b);
  const userLength = pathLength(a);

  // A quick tap counts for a dot-sized stroke if it lands on the stroke.
  if (userLength < 0.03 && refLength < 0.15) {
    return Math.min(...b.map((p) => dist(a[0], p))) < 0.05;
  }

  const lengthRatio = userLength / Math.max(refLength, 0.03);
  const rightDirection = refLength < 0.08 || dist(a[0], b[0]) < dist(a[0], b[N - 1]);

  return (
    rightDirection &&
    lengthRatio > 0.35 &&
    lengthRatio < 2.6 &&
    avgDistance < 0.075 &&
    dist(a[0], b[0]) < 0.13 &&
    dist(a[N - 1], b[N - 1]) < 0.15
  );
}

// Timed points for animating a stroke: a short press, then a smooth ease along the median.
export function medianToPoints(median, speed = 1) {
  const length = pathLength(median);
  const pts = resample(median, Math.max(12, Math.round(length * 120)));
  const pause = 140 / speed;
  const duration = (260 + length * 900) / speed;
  const ease = (u) => 0.5 - 0.5 * Math.cos(Math.PI * 0.85 * u);
  const easeEnd = ease(1);

  const out = [];
  for (let t = 0; t <= pause; t += 35) out.push({ ...pts[0], t });
  for (let t = 16; t <= duration; t += 16) {
    const f = (ease(t / duration) / easeEnd) * (pts.length - 1);
    const i = Math.min(pts.length - 2, Math.floor(f));
    const k = f - i;
    out.push({
      x: pts[i].x + (pts[i + 1].x - pts[i].x) * k,
      y: pts[i].y + (pts[i + 1].y - pts[i].y) * k,
      t: pause + t,
    });
  }
  out.push({ ...pts.at(-1), t: pause + duration });
  return out;
}

// `on` and `current` are predicates over the stroke index.
export function glyphSVG(paths, { on = () => true, current = () => false } = {}) {
  const strokes = paths
    .map((d, i) => `<path d="${d}" class="${current(i) ? 'cur' : on(i) ? 'on' : 'off'}"/>`)
    .join('');
  return `<svg class="glyph" viewBox="0 0 1024 1024" aria-hidden="true"><g transform="translate(0,900) scale(1,-1)">${strokes}</g></svg>`;
}
