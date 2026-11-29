const INK = '#16130f';
const WETNESS = 0.5;

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fillCircle(ctx, x, y, r, alpha) {
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
}

class PenRenderer {
  constructor(layer, stroke) {
    this.layer = layer;
    this.width = stroke.size * layer.S * 1.1;
    this.last = null;
    const ctx = layer.ictx;
    ctx.fillStyle = ctx.strokeStyle = stroke.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }

  add(pt) {
    const { ictx: ctx, S } = this.layer;
    const x = pt.x * S;
    const y = pt.y * S;
    if (!this.last) {
      fillCircle(ctx, x, y, this.width / 2, 1);
    } else {
      ctx.lineWidth = this.width;
      ctx.beginPath();
      ctx.moveTo(this.last.x, this.last.y);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
    this.last = { x, y };
  }

  finish() {}
}

// Ink brush: a solid core plus individual bristle trails, and a soft "bleed" layer
// (blurred with CSS). Thicker when slow, streaky when dry, tapered on a fast exit.
class BrushRenderer {
  constructor(layer, stroke) {
    this.layer = layer;
    this.stroke = stroke;
    this.rand = seededRandom(stroke.seed);
    this.R = stroke.size * layer.S;
    this.r = this.R * 0.55;
    this.target = this.R;
    this.speed = 0;
    this.pos = null;
    this.dir = null;
    this.last = null;

    // Bristles are spread evenly over a round tip (a sunflower pattern), so the stroke
    // has a round cross-section and looks the same in every direction.
    const count = Math.round(clamp(this.R * 1.4, 20, 56));
    this.bristles = Array.from({ length: count }, (_, i) => {
      const radius = Math.sqrt((i + 0.5) / count);
      const angle = i * 2.39996 + this.rand() * 0.3;
      return {
        ox: Math.cos(angle) * radius,
        oy: Math.sin(angle) * radius,
        width: 0.6 + this.rand() * 0.7,
        ink: (1.05 - radius * 0.35) * (0.85 + this.rand() * 0.3),
        dryness: 0.6 + this.rand() * 0.9,
        x: null,
        y: null,
      };
    });

    for (const ctx of [layer.ictx, layer.bctx]) {
      ctx.fillStyle = ctx.strokeStyle = stroke.color;
      ctx.lineCap = 'round';
    }
  }

  inkLoad() {
    const total = this.bristles.reduce((sum, b) => sum + Math.max(0, b.ink), 0);
    return total / this.bristles.length;
  }

  add(pt) {
    const { S, ictx, bctx } = this.layer;
    const x = pt.x * S;
    const y = pt.y * S;

    if (!this.last) {
      this.last = pt;
      this.pos = { x, y };
      fillCircle(ictx, x, y, this.r * 0.75, 1);
      fillCircle(bctx, x, y, this.r * 1.2, WETNESS * 0.12);
      return;
    }

    const dt = Math.max(1, pt.t - this.last.t);
    const moved = Math.hypot(pt.x - this.last.x, pt.y - this.last.y) * 600;
    this.speed += (moved / dt - this.speed) * 0.3;
    this.last = pt;

    const pressure = this.stroke.pressure ? 0.3 + pt.p * 1.05 : 1;
    const slowness = clamp(1.1 - this.speed * 0.3, 0.5, 1.1);
    this.target = this.R * pressure * slowness;

    if (moved < 0.05) {
      this.dwell();
    } else {
      this.moveTo(this.pos.x + (x - this.pos.x) * 0.55, this.pos.y + (y - this.pos.y) * 0.55);
    }
  }

  dwell() {
    const { x, y } = this.pos;
    this.r += (this.R - this.r) * 0.06;
    fillCircle(this.layer.ictx, x, y, this.r * 0.78, 1);
    fillCircle(this.layer.bctx, x, y, this.r * (1.1 + WETNESS * 0.3), WETNESS * 0.03);
  }

  moveTo(nx, ny) {
    const dx = nx - this.pos.x;
    const dy = ny - this.pos.y;
    const len = Math.hypot(dx, dy);
    if (len < 0.01) return;

    const ux = dx / len;
    const uy = dy / len;
    if (!this.dir) {
      this.dir = { x: ux, y: uy };
    } else {
      const mx = this.dir.x + (ux - this.dir.x) * 0.5;
      const my = this.dir.y + (uy - this.dir.y) * 0.5;
      const m = Math.hypot(mx, my) || 1;
      this.dir = { x: mx / m, y: my / m };
    }

    const steps = Math.ceil(len / Math.max(1, this.r * 0.22));
    const { x: ox, y: oy } = this.pos;
    for (let i = 1; i <= steps; i++) {
      this.r += (this.target - this.r) * 0.12;
      this.stamp(ox + (dx * i) / steps, oy + (dy * i) / steps, len / steps, this.r);
    }
    this.pos = { x: nx, y: ny };
  }

  stamp(px, py, stepLen, r) {
    const { ictx, bctx, S } = this.layer;
    const load = this.inkLoad();

    const coreR = r * 0.88 * clamp((load - 0.2) / 0.4, 0, 1);
    if (coreR > 0.4) fillCircle(ictx, px, py, coreR, 1);

    const depletion = (stepLen / S) * 0.6 * (0.6 + this.speed * 0.5);
    for (const b of this.bristles) {
      const bx = px + b.ox * r;
      const by = py + b.oy * r;
      if (b.x !== null) {
        b.ink -= depletion * b.dryness;
        const visible = b.ink > 0.32 || this.rand() < Math.max(0, b.ink) * 1.8;
        if (visible) {
          ictx.globalAlpha = clamp(b.ink * 0.9, 0.08, 0.85);
          ictx.lineWidth = Math.max(0.8, r * 0.16 * b.width);
          ictx.beginPath();
          ictx.moveTo(b.x, b.y);
          ictx.lineTo(bx, by);
          ictx.stroke();
        }
      }
      b.x = bx;
      b.y = by;
    }
    ictx.globalAlpha = 1;

    const soak = WETNESS * 0.06 * (0.4 + 0.6 * clamp(1 - this.speed, 0, 1)) * clamp(load, 0, 1);
    if (soak > 0.003) fillCircle(bctx, px, py, r * (1.05 + WETNESS * 0.35), soak);
  }

  finish() {
    if (!this.last) return;
    const S = this.layer.S;
    this.moveTo(this.last.x * S, this.last.y * S);

    if (!this.dir || this.speed <= 0.45) return;
    const r0 = this.r;
    const tail = r0 * clamp(this.speed * 1.4, 0.6, 3);
    const steps = Math.max(4, Math.ceil(tail / Math.max(1, r0 * 0.15)));
    for (let i = 1; i <= steps; i++) {
      const r = r0 * Math.pow(1 - i / steps, 1.2);
      this.pos = {
        x: this.pos.x + (this.dir.x * tail) / steps,
        y: this.pos.y + (this.dir.y * tail) / steps,
      };
      this.stamp(this.pos.x, this.pos.y, tail / steps, Math.max(0.3, r));
    }
  }
}

function createRenderer(layer, stroke) {
  return stroke.style === 'pen' ? new PenRenderer(layer, stroke) : new BrushRenderer(layer, stroke);
}

function makeCanvas(className) {
  const canvas = document.createElement('canvas');
  canvas.className = className;
  return canvas;
}

// Strokes are stored as normalized (0–1) points plus a random seed, so they can be
// replayed identically after an undo or a resize.
export class InkCanvas {
  constructor(host, { size = 0.032, style = 'brush', interactive = true } = {}) {
    this.host = host;
    this.settings = { size, style };
    this.strokes = [];
    this.current = null;
    this.renderer = null;
    this.enabled = interactive;
    this.handlers = {};
    this.S = 0;

    this.bleed = makeCanvas('ink-bleed');
    this.ink = makeCanvas('ink-layer');
    host.append(this.bleed, this.ink);
    this.bctx = this.bleed.getContext('2d');
    this.ictx = this.ink.getContext('2d');

    this.resize();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    if (interactive) this.bindPointer();
  }

  get layer() {
    return { ictx: this.ictx, bctx: this.bctx, S: this.S };
  }

  on(event, fn) {
    (this.handlers[event] ||= []).push(fn);
  }

  emit(event, data) {
    (this.handlers[event] || []).forEach((fn) => fn(data));
  }

  setSettings(settings) {
    Object.assign(this.settings, settings);
  }

  setEnabled(enabled) {
    this.enabled = enabled;
  }

  resize() {
    const cssSize = this.host.clientWidth;
    if (!cssSize) return;
    const S = Math.round(cssSize * Math.min(window.devicePixelRatio || 1, 2));
    if (S === this.S) return;
    this.S = S;
    this.bleed.width = this.bleed.height = S;
    this.ink.width = this.ink.height = S;
    this.redraw();
  }

  redraw() {
    this.ictx.clearRect(0, 0, this.S, this.S);
    this.bctx.clearRect(0, 0, this.S, this.S);
    for (const stroke of this.strokes) {
      const renderer = createRenderer(this.layer, stroke);
      stroke.points.forEach((p) => renderer.add(p));
      renderer.finish();
    }
  }

  clear() {
    this.cancelStroke();
    this.strokes = [];
    this.redraw();
  }

  undo() {
    if (!this.strokes.length) return;
    this.strokes.pop();
    this.redraw();
  }

  begin(pt, usePressure = false) {
    this.current = {
      seed: (Math.random() * 2 ** 32) >>> 0,
      size: this.settings.size,
      style: this.settings.style,
      color: INK,
      pressure: usePressure,
      points: [],
    };
    this.renderer = createRenderer(this.layer, this.current);
    this.extend(pt);
  }

  extend(pt) {
    if (!this.current) return;
    this.current.points.push(pt);
    this.renderer.add(pt);
  }

  end() {
    if (!this.current) return null;
    this.renderer.finish();
    const stroke = this.current;
    this.strokes.push(stroke);
    this.current = null;
    this.renderer = null;
    this.emit('strokeend', stroke);
    return stroke;
  }

  cancelStroke() {
    this.current = null;
    this.renderer = null;
    clearInterval(this.dwellTimer);
    this.animationId = (this.animationId || 0) + 1;
  }

  bindPointer() {
    const host = this.host;
    let pointerId = null;
    let startTime = 0;
    let lastMove = 0;

    const toPoint = (e) => {
      const rect = host.getBoundingClientRect();
      return {
        x: (e.clientX - rect.left) / rect.width,
        y: (e.clientY - rect.top) / rect.height,
        p: e.pointerType === 'pen' ? e.pressure || 0.5 : 0.5,
        t: (e.timeStamp || performance.now()) - startTime,
      };
    };

    host.addEventListener('pointerdown', (e) => {
      if (!this.enabled || e.button > 0 || this.current) return;
      e.preventDefault();
      host.setPointerCapture(e.pointerId);
      pointerId = e.pointerId;
      startTime = e.timeStamp || performance.now();
      lastMove = performance.now();
      this.emit('strokestart');
      this.begin(toPoint(e), e.pointerType === 'pen');

      // While the pointer rests, keep adding points so the brush can pool ink.
      this.dwellTimer = setInterval(() => {
        if (!this.current || performance.now() - lastMove < 60) return;
        const last = this.current.points.at(-1);
        this.extend({ ...last, t: performance.now() - startTime });
      }, 50);
    });

    host.addEventListener('pointermove', (e) => {
      if (e.pointerId !== pointerId || !this.current) return;
      const events = e.getCoalescedEvents?.() || [];
      for (const ev of events.length ? events : [e]) this.extend(toPoint(ev));
      lastMove = performance.now();
    });

    const release = (e) => {
      if (e.pointerId !== pointerId) return;
      pointerId = null;
      clearInterval(this.dwellTimer);
      this.end();
    };
    host.addEventListener('pointerup', release);
    host.addEventListener('pointercancel', release);
  }

  playStroke(points) {
    const id = (this.animationId = (this.animationId || 0) + 1);
    return new Promise((resolve) => {
      if (!points.length) return resolve();
      const start = performance.now();
      let i = 0;
      const frame = () => {
        if (id !== this.animationId) return resolve();
        const elapsed = performance.now() - start;
        while (i < points.length && points[i].t <= elapsed) {
          const pt = { p: 0.5, ...points[i] };
          if (i === 0) this.begin(pt);
          else this.extend(pt);
          i++;
        }
        if (i < points.length) return requestAnimationFrame(frame);
        this.end();
        resolve();
      };
      requestAnimationFrame(frame);
    });
  }

  toPNG(background) {
    const out = document.createElement('canvas');
    out.width = out.height = this.S;
    const ctx = out.getContext('2d');
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, this.S, this.S);
    ctx.globalAlpha = 0.85;
    ctx.filter = `blur(${Math.round(this.S / 220)}px)`;
    ctx.drawImage(this.bleed, 0, 0);
    ctx.filter = 'none';
    ctx.globalAlpha = 1;
    ctx.drawImage(this.ink, 0, 0);
    return out.toDataURL('image/png');
  }

  destroy() {
    this.cancelStroke();
    this.resizeObserver.disconnect();
  }
}
