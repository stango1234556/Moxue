// Handwriting recognition against the Make Me a Hanzi stroke medians.
// Every character is reduced to its strokes, each resampled to a few points inside a
// normalized box. A drawing is scored against each candidate with a similar stroke count,
// allowing for extra or missing strokes and for strokes written out of order.

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const POINTS = 10;
const ALL_POINTS = Array.from({ length: POINTS }, (_, i) => i);
const COARSE = [0, 4, 9]; // point indices used by the quick first pass
const SHORTLIST = 300;
const SKIP_COST = 0.3;
const REVERSE_PENALTY = 0.12;
const ORDER_PENALTY = 0.03;
const MAX_STROKES = 64;

// Small score penalties so common characters win close calls against rare lookalikes.
const RARITY_PENALTY = { common: 0, uncommon: 0.012, rare: 0.03 };
const ORDER_TOLERANCE = 0.04;

let index = [];
const costBuffer = new Float32Array(MAX_STROKES * MAX_STROKES);

// The level-1 tables of GB2312 (simplified) and Big5 (traditional) list the most common
// characters, so decoding those byte ranges gives a frequency tier without extra data.
function decodeRange(encoding, highBytes, lowBytes) {
  const decoder = new TextDecoder(encoding);
  const chars = new Set();
  for (const hi of highBytes) {
    for (const lo of lowBytes) {
      const ch = decoder.decode(Uint8Array.of(hi, lo));
      if (/^\p{Script=Han}$/u.test(ch)) chars.add(ch);
    }
  }
  return chars;
}

function buildRarity() {
  const range = (a, z) => Array.from({ length: z - a + 1 }, (_, i) => a + i);
  const trail = range(0xa1, 0xfe);
  try {
    const common = new Set([
      ...decodeRange('gb2312', range(0xb0, 0xd7), trail),
      ...decodeRange('big5', range(0xa4, 0xc6), [...range(0x40, 0x7e), ...trail]),
    ]);
    const uncommon = decodeRange('gb2312', range(0xd8, 0xf7), trail);
    return (ch) => (common.has(ch) ? 'common' : uncommon.has(ch) ? 'uncommon' : 'rare');
  } catch {
    return () => 'common'; // Node built without full ICU: skip the ranking.
  }
}

const rarityOf = buildRarity();

function resample(points, n) {
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  let length = 0;
  for (let i = 1; i < points.length; i++) length += dist(points[i - 1], points[i]);
  if (points.length < 2 || length === 0) return Array.from({ length: n }, () => points[0]);

  const step = length / (n - 1);
  const out = [points[0]];
  let acc = 0;
  let prev = points[0];
  let i = 1;
  while (out.length < n - 1 && i < points.length) {
    const d = dist(prev, points[i]);
    if (acc + d >= step) {
      const t = (step - acc) / d;
      prev = { x: prev.x + (points[i].x - prev.x) * t, y: prev.y + (points[i].y - prev.y) * t };
      out.push(prev);
      acc = 0;
    } else {
      acc += d;
      prev = points[i];
      i++;
    }
  }
  while (out.length < n) out.push(points.at(-1));
  return out;
}

// Centers the drawing and scales its longer side to 1, keeping the aspect ratio.
function normalize(strokes) {
  let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const p of strokes.flat()) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const size = Math.max(maxX - minX, maxY - minY, 1e-6);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return strokes.map((s) => s.map((p) => ({ x: (p.x - cx) / size + 0.5, y: (p.y - cy) / size + 0.5 })));
}

// All strokes packed into one array: stroke s, point i → [base + 2i, base + 2i + 1].
function toFeatures(strokes) {
  const normalized = normalize(strokes);
  const features = new Float32Array(normalized.length * POINTS * 2);
  normalized.forEach((stroke, s) => {
    resample(stroke, POINTS).forEach((p, i) => {
      features[(s * POINTS + i) * 2] = p.x;
      features[(s * POINTS + i) * 2 + 1] = p.y;
    });
  });
  return features;
}

function strokeCost(a, aStroke, b, bStroke, pointIndices) {
  const aBase = aStroke * POINTS * 2;
  const bBase = bStroke * POINTS * 2;
  let forward = 0;
  let reverse = 0;
  for (const i of pointIndices) {
    const ai = aBase + 2 * i;
    const fi = bBase + 2 * i;
    const ri = bBase + 2 * (POINTS - 1 - i);
    let dx = a[ai] - b[fi];
    let dy = a[ai + 1] - b[fi + 1];
    forward += Math.sqrt(dx * dx + dy * dy);
    dx = a[ai] - b[ri];
    dy = a[ai + 1] - b[ri + 1];
    reverse += Math.sqrt(dx * dx + dy * dy);
  }
  return Math.min(forward, reverse + REVERSE_PENALTY * pointIndices.length) / pointIndices.length;
}

function fillCosts(user, n, ref, m, pointIndices) {
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) costBuffer[i * m + j] = strokeCost(user, i, ref, j, pointIndices);
  }
}

// Best alignment that keeps both stroke sequences in order.
function orderedCost(n, m) {
  let prev = new Float32Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j * SKIP_COST;
  for (let i = 1; i <= n; i++) {
    const row = new Float32Array(m + 1);
    row[0] = i * SKIP_COST;
    for (let j = 1; j <= m; j++) {
      row[j] = Math.min(
        prev[j - 1] + costBuffer[(i - 1) * m + (j - 1)],
        prev[j] + SKIP_COST,
        row[j - 1] + SKIP_COST,
      );
    }
    prev = row;
  }
  return prev[m];
}

// Order-free matching: each written stroke takes its closest unused reference stroke.
function unorderedCost(n, m) {
  const used = new Uint8Array(m);
  let total = Math.abs(n - m) * SKIP_COST;
  for (let i = 0; i < n; i++) {
    let best = -1;
    for (let j = 0; j < m; j++) {
      if (!used[j] && (best < 0 || costBuffer[i * m + j] < costBuffer[i * m + best])) best = j;
    }
    if (best < 0) break;
    used[best] = 1;
    total += costBuffer[i * m + best];
  }
  return total;
}

// Minimum-cost one-to-one stroke matching (Hungarian algorithm) for an n×n cost matrix.
function optimalMatchingCost(n) {
  const INF = 1e9;
  const u = new Float64Array(n + 1);
  const v = new Float64Array(n + 1);
  const match = new Int32Array(n + 1);
  const way = new Int32Array(n + 1);
  for (let i = 1; i <= n; i++) {
    match[0] = i;
    let j0 = 0;
    const minv = new Float64Array(n + 1).fill(INF);
    const used = new Uint8Array(n + 1);
    do {
      used[j0] = 1;
      const i0 = match[j0];
      let delta = INF;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = costBuffer[(i0 - 1) * n + (j - 1)] - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[match[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (match[j0] !== 0);
    do {
      const j1 = way[j0];
      match[j0] = match[j1];
      j0 = j1;
    } while (j0);
  }
  let total = 0;
  for (let j = 1; j <= n; j++) total += costBuffer[(match[j] - 1) * n + (j - 1)];
  return total;
}

// True when writing the strokes in the standard order is (almost) the best possible pairing.
// Null when the stroke counts differ, since the order can't be judged reliably then.
function strokeOrderMatches(user, n, entry) {
  if (entry.count !== n) return null;
  fillCosts(user, n, entry.features, n, ALL_POINTS);
  let inOrder = 0;
  for (let i = 0; i < n; i++) inOrder += costBuffer[i * n + i];
  return inOrder <= optimalMatchingCost(n) + ORDER_TOLERANCE;
}

function score(user, n, entry, pointIndices) {
  const m = entry.count;
  fillCosts(user, n, entry.features, m, pointIndices);
  const ordered = orderedCost(n, m);
  // The exact matching is affordable on the shortlist; the quick pass uses the greedy one.
  const exact = n === m && pointIndices === ALL_POINTS;
  const unordered = (exact ? optimalMatchingCost(n) : unorderedCost(n, m)) + ORDER_PENALTY * n;
  return Math.min(ordered, unordered) / Math.max(n, m) + RARITY_PENALTY[entry.rarity];
}

export async function loadIndex(dir) {
  const files = (await readdir(dir)).filter((f) => /^\p{Script=Han}\.json$/u.test(f));
  const entries = [];
  for (let i = 0; i < files.length; i += 200) {
    const batch = await Promise.all(
      files.slice(i, i + 200).map(async (file) => {
        const data = JSON.parse(await readFile(path.join(dir, file), 'utf8'));
        const strokes = data.medians.map((m) => m.map(([x, y]) => ({ x, y: -y })));
        const char = path.basename(file, '.json');
        return { char, count: strokes.length, features: toFeatures(strokes), rarity: rarityOf(char) };
      }),
    );
    entries.push(...batch.filter((e) => e.count <= MAX_STROKES));
  }
  index = entries;
  return index.length;
}

export const isReady = () => index.length > 0;

// `strokes` is an array of strokes, each an array of [x, y] points (y pointing down).
export function recognize(strokes, limit = 8) {
  const n = strokes.length;
  if (!n || n > MAX_STROKES) return [];
  const user = toFeatures(strokes.map((s) => s.map(([x, y]) => ({ x, y }))));
  const tolerance = n <= 3 ? 1 : n <= 10 ? 2 : 3;

  // Quick pass on three points per stroke, then a full comparison of the shortlist.
  const shortlist = index
    .filter((entry) => Math.abs(entry.count - n) <= tolerance)
    .map((entry) => ({ entry, coarse: score(user, n, entry, COARSE) }))
    .sort((a, b) => a.coarse - b.coarse)
    .slice(0, SHORTLIST);

  return shortlist
    .map(({ entry }) => ({ entry, score: score(user, n, entry, ALL_POINTS) }))
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map(({ entry, score: s }) => ({
      char: entry.char,
      strokes: entry.count,
      score: Number(s.toFixed(3)),
      inOrder: strokeOrderMatches(user, n, entry),
    }));
}
