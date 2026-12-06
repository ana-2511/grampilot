// Draws the reel artwork (glass cards, soft blobs, bubbles, icons) straight into PNG files.
// Pure JavaScript: shapes are described by signed distances, so edges are smooth without any graphics library.
import zlib from 'node:zlib';
import fs from 'node:fs';

const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
export const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

class Canvas {
  constructor(w, h) { this.w = w; this.h = h; this.px = new Uint8ClampedArray(w * h * 4); }

  /** Paint one pixel "over" what is there. alpha 0..1 */
  dot(x, y, [r, g, b], alpha) {
    if (alpha <= 0.003) return;
    const i = (y * this.w + x) * 4, p = this.px, a0 = p[i + 3] / 255, a = alpha + a0 * (1 - alpha);
    p[i] = (r * alpha + p[i] * a0 * (1 - alpha)) / a;
    p[i + 1] = (g * alpha + p[i + 1] * a0 * (1 - alpha)) / a;
    p[i + 2] = (b * alpha + p[i + 2] * a0 * (1 - alpha)) / a;
    p[i + 3] = a * 255;
  }

  /** Fill where cover(x, y) > 0. cover returns 0..1; alpha may be a number or a function of (x, y). */
  paint([x0, y0, x1, y1], color, alpha, cover) {
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(this.w, Math.ceil(x1)); y1 = Math.min(this.h, Math.ceil(y1));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const c = cover(x + 0.5, y + 0.5);
      if (c > 0) this.dot(x, y, color, c * (typeof alpha === 'function' ? alpha(x, y) : alpha));
    }
  }

  // ----- shapes -----
  roundRect(x, y, w, h, r, color, alpha, { blur = 0, stroke = 0 } = {}) {
    const cx = x + w / 2, cy = y + h / 2, hw = w / 2 - r, hh = h / 2 - r, pad = blur * 2 + stroke + 2;
    this.paint([x - pad, y - pad, x + w + pad, y + h + pad], color, alpha, (px, py) => {
      const qx = Math.abs(px - cx) - hw, qy = Math.abs(py - cy) - hh;
      const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
      if (stroke) return clamp(stroke / 2 + 0.5 - Math.abs(d + stroke / 2));
      return blur ? clamp(0.5 - d / (blur * 2)) ** 2 * (3 - 2 * clamp(0.5 - d / (blur * 2))) : clamp(0.5 - d);
    });
  }
  circle(cx, cy, r, color, alpha, { blur = 0, stroke = 0 } = {}) {
    const pad = blur * 2 + stroke + 2;
    this.paint([cx - r - pad, cy - r - pad, cx + r + pad, cy + r + pad], color, alpha, (px, py) => {
      const d = Math.hypot(px - cx, py - cy) - r;
      if (stroke) return clamp(stroke / 2 + 0.5 - Math.abs(d + stroke / 2));
      if (!blur) return clamp(0.5 - d);
      const t = clamp(0.5 - d / (blur * 2));
      return t * t * (3 - 2 * t);
    });
  }
  line(x0, y0, x1, y1, width, color, alpha) {
    const dx = x1 - x0, dy = y1 - y0, len2 = dx * dx + dy * dy, r = width / 2;
    this.paint([Math.min(x0, x1) - r - 1, Math.min(y0, y1) - r - 1, Math.max(x0, x1) + r + 1, Math.max(y0, y1) + r + 1], color, alpha, (px, py) => {
      const t = clamp(((px - x0) * dx + (py - y0) * dy) / len2);
      return clamp(0.5 - (Math.hypot(px - x0 - dx * t, py - y0 - dy * t) - r));
    });
  }
  /** Any shape given as an inside(x, y) test, smoothed by sampling each pixel 3x3. */
  shape(box, color, alpha, inside) {
    this.paint(box, color, alpha, (px, py) => {
      let n = 0;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (inside(px + i / 3, py + j / 3)) n++;
      return n / 9;
    });
  }
  polygon(points, color, alpha) {
    const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    this.shape([Math.min(...xs), Math.min(...ys), Math.max(...xs) + 1, Math.max(...ys) + 1], color, alpha, (x, y) => {
      let inside = false;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [xi, yi] = points[i], [xj, yj] = points[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    });
  }
  heart(cx, cy, size, color, alpha) {
    this.shape([cx - size, cy - size, cx + size, cy + size], color, alpha, (px, py) => {
      const x = ((px - cx) / size) * 1.25, y = (-(py - cy) / size) * 1.25 + 0.25;
      return (x * x + y * y - 1) ** 3 - x * x * y * y * y <= 0;
    });
  }

  save(file) {
    const { w, h, px } = this, raw = Buffer.alloc((w * 4 + 1) * h);
    for (let y = 0; y < h; y++) Buffer.from(px.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); // filter byte 0 per row
    const chunk = (type, data) => {
      const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
      out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body) >>> 0, body.length + 4);
      return out;
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
    fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]));
  }
}

const WHITE = [255, 255, 255], INK = [18, 16, 32];

/** Big soft colour clouds that drift behind everything. */
export function blobs(file, accent, light) {
  const c = new Canvas(1400, 2300), a = rgb(accent);
  c.circle(260, 420, 330, light ? WHITE : a, light ? 0.75 : 0.30, { blur: 150 });
  c.circle(1130, 980, 380, light ? a : WHITE, light ? 0.16 : 0.13, { blur: 170 });
  c.circle(330, 1700, 400, light ? a : WHITE, light ? 0.13 : 0.11, { blur: 170 });
  c.circle(1080, 2040, 300, light ? WHITE : a, light ? 0.7 : 0.24, { blur: 140 });
  c.save(file);
}

/** Crisp glass bubbles that float in front of the clouds. */
export function bubbles(file, light) {
  const c = new Canvas(1300, 2200);
  for (const [x, y, r] of [[170, 300, 74], [1090, 420, 46], [1010, 1500, 96], [210, 1820, 58], [650, 2050, 34], [1160, 980, 28], [120, 1080, 30]]) {
    c.circle(x, y, r, WHITE, light ? 0.5 : 0.11);
    c.circle(x, y, r, WHITE, light ? 0.95 : 0.42, { stroke: 3 });
    c.circle(x - r * 0.32, y - r * 0.36, r * 0.2, WHITE, light ? 0.9 : 0.35, { blur: r * 0.1 });
  }
  c.save(file);
}

function glass(c, x, y, w, h, light) {
  c.roundRect(x + 14, y + 34, w - 28, h - 10, 56, light ? [40, 70, 140] : [0, 0, 0], light ? 0.16 : 0.30, { blur: 34 }); // shadow
  c.roundRect(x, y, w, h, 56, WHITE, (px, py) => (light ? 0.74 : 0.26) - (light ? 0.22 : 0.14) * ((px - x) / w + (py - y) / h) / 2);
  c.roundRect(x, y, w, h, 56, WHITE, light ? 1 : 0.55, { stroke: 3 });
}

/**
 * The card behind one scene, on a 1080x900 canvas (the card body spans x 80..1000, y 110..770).
 * kind: 'hook' (app window with three dots), 'point' (number badge + step dots), 'cta' (comment box with send button).
 */
export function card(file, kind, { accent, light, step = 0, steps = 0 }) {
  const c = new Canvas(1080, 900), a = rgb(accent);
  glass(c, 80, 110, 920, 660, light);
  if (kind === 'hook') {
    [[255, 95, 87], [254, 188, 46], [40, 200, 64]].forEach((col, i) => c.circle(142 + i * 42, 168, 13, col, 0.95));
    c.roundRect(140, 690, 800, 10, 5, light ? INK : WHITE, 0.14);
    c.roundRect(140, 690, 300, 10, 5, a, 0.95);
  } else if (kind === 'point') {
    c.circle(540, 126, 86, light ? [40, 70, 140] : [0, 0, 0], 0.22, { blur: 16 });
    c.circle(540, 110, 78, a, 1);
    c.circle(540, 110, 78, WHITE, 0.9, { stroke: 5 });
    const x0 = 540 - ((steps - 1) * 46) / 2;
    for (let i = 0; i < steps; i++) c.circle(x0 + i * 46, 706, i < step ? 13 : 10, i < step ? a : light ? INK : WHITE, i < step ? 1 : 0.28);
  } else {
    c.roundRect(150, 270, 780, 150, 75, WHITE, 0.96); // the comment field
    c.roundRect(150, 270, 780, 150, 75, a, 0.9, { stroke: 5 });
    c.circle(540, 588, 82, light ? [40, 70, 140] : [0, 0, 0], 0.22, { blur: 16 });
    c.circle(540, 574, 74, a, 1); // send button
    c.polygon([[503, 548], [585, 574], [503, 600], [519, 574]], WHITE, 1); // paper plane
    c.line(519, 574, 552, 574, 5, a, 1);
    c.heart(810, 560, 34, [255, 77, 109], 0.95);
    c.heart(868, 494, 22, [255, 77, 109], 0.8);
    c.heart(770, 482, 15, [255, 77, 109], 0.65);
    c.heart(270, 560, 26, [255, 77, 109], 0.75);
    c.heart(226, 492, 16, [255, 77, 109], 0.6);
  }
  c.save(file);
}
