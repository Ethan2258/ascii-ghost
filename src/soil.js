// Under the graves: earth, roots and what is buried there, all in the realm's own characters.
// Plain text in a few <pre>s, worked out once per width, so scrolling past costs nothing.
import { clamp, lerp, smoothstep, rng, hash3, fbm } from "./util.js?v=53b259f8";
import { poseWraith, wraithAt } from "./wraith.js?v=53b259f8";

const RAMP = " .:-=+*#%@";
const shade = (v) => RAMP[clamp(Math.round(v * 9.4), 0, 9)];
const GRIT = " .,:;*"; // for the earth: no dashes, which would run together into lines

// ─── the finds ──────────────────────────────────────────────────────────────
// Each is a density, 0..1, over x and y from -1 to 1 (y down).
const soft = (d, w = 0.12) => smoothstep(w, -w, d); // from a signed distance
const box = (x, y, w, h) => Math.max(Math.abs(x) - w, Math.abs(y) - h);
const ball = (x, y, r) => Math.hypot(x, y) - r;
const pose = poseWraith({ wave: 1, gape: 0.35, eye: 1, lookX: 0, lookY: 0.2, reach: 0, face: 0, slim: 1, asym: 0.2 });
for (const e of pose.eyes) { e.w *= 1.35; e.h *= 1.2; e.cx *= 1.2; } // a face seventeen characters wide needs large eyes
pose.mw *= 1.2;

const FINDS = {
  /** a rain cloud */
  cloud(x, y) {
    const puff = Math.min(ball(x + 0.42, y + 0.12, 0.34), ball(x - 0.02, y + 0.36, 0.44), ball(x - 0.5, y + 0.1, 0.32), box(x - 0.02, y - 0.06, 0.62, 0.16));
    if (puff < 0.1) return soft(puff, 0.1) * (0.95 - 0.45 * smoothstep(-0.7, 0.25, y));
    const lane = (x + y * 0.35 + 2) * 3.2, drop = Math.abs((lane % 1) - 0.5) < 0.17 && Math.abs(x) < 0.72;
    return y > 0.32 && y < 0.95 && drop && Math.floor(y * 6 + Math.floor(lane) * 1.7) % 3 ? 0.42 : 0;
  },
  /** a globe of dots */
  globe(x, y) {
    const r = Math.hypot(x, y) / 0.92;
    if (r > 1) return 0;
    const z = Math.sqrt(1 - r * r), lon = Math.atan2(x / 0.92, z) + 0.5, lat = Math.asin(clamp(y / 0.92, -1, 1));
    const land = fbm(lon * 1.5 + 4, lat * 1.9 + 7, 5, 3) > 0.5, light = clamp(0.25 + 0.75 * (z * 0.75 - x * 0.45 - y * 0.35), 0.1, 1);
    return land ? 0.25 + 0.75 * light : 0.12 + 0.12 * light;
  },
  /** one of the realm's own */
  ghost(x, y) {
    const hx = x / 0.56, hy = (y + 0.42) / 0.5;
    const head = wraithAt(pose, hx, hy), hole = wraithAt.hole;
    const half = 0.46 - 0.06 * y + 0.05 * Math.sin(y * 7), hem = 0.75 + 0.16 * Math.sin(x * 9);
    const body = y > -0.4 ? soft(Math.abs(x) - half, 0.14) * smoothstep(hem + 0.2, -0.3, y) * 0.95 : 0;
    return hole > 0.3 ? 0 : Math.max(head, body);
  },
  /** a folding fan, every other fold in another colour */
  fan(x, y) {
    const dy = 0.66 - y, r = Math.hypot(x, dy), a = Math.atan2(x, dy) / 1.12; // -1..1 across it
    if (Math.abs(a) > 1 || r > 1.3 || dy < -0.02) return 0;
    const fold = (a + 1) * 4.5, i = Math.floor(fold), rib = Math.abs(fold - Math.round(fold)) * r < 0.13;
    if (r < 0.52) return rib && r > 0.06 ? 0.5 : r < 0.1 ? 1 : 0;
    return r > 1.2 || r < 0.6 ? 0.9 : i % 2 ? 0.62 : 0.2;
  },
  /** an arrow, broken off */
  arrow(x, y) {
    const head = Math.max(Math.abs(y) - (0.96 - x) * 0.72, Math.abs(y) * 0.45 - x + 0.12);
    const shaft = Math.max(box(x + 0.4, y, 0.62, 0.1), -(x + 0.94 - Math.abs(y - 0.05) * 1.6));
    if (head < 0.05) return soft(head, 0.05) * (y < 0 ? 1 : 0.5);
    return soft(shaft, 0.05) * 0.62;
  },
  /** something said */
  bubble(x, y) {
    const d = Math.min(box(x, y + 0.14, 0.86, 0.5), Math.max(box(x + 0.4, y - 0.55, 0.22, 0.32), (y - 0.36) - (x + 0.62) * 1.3 - 0.1));
    if (d > 0.02) return 0;
    const word = [-0.42, 0, 0.42].some((c) => Math.hypot(x - c, (y + 0.14) * 1.1) < 0.14);
    return word ? 1 : d > -0.13 ? 0.8 : 0.16;
  },
  /** a key */
  key(x, y) {
    const ring = Math.abs(ball(x + 0.6, y + 0.08, 0.27)) - 0.095, stem = box(x - 0.3, y + 0.08, 0.66, 0.085);
    const teeth = Math.min(box(x - 0.85, y - 0.17, 0.08, 0.2), box(x - 0.55, y - 0.12, 0.08, 0.15));
    return soft(Math.min(ring, stem, teeth), 0.035) * (y < -0.12 ? 1 : 0.7);
  },
  /** bamboo slips, tied twice */
  slips(x, y) {
    const n = (x + 1) * 4.25, i = Math.floor(n), end = 0.76 + 0.1 * Math.sin(i * 2.3); // four characters each
    if (i < 0 || i > 7 || Math.abs(y) > end) return 0;
    if (Math.abs(Math.abs(y) - 0.42) < 0.075) return 1;
    return n - i < 0.25 ? 0 : n - i < 0.5 ? 0.72 : 0.36 + 0.12 * Math.sin(i * 1.9 + y * 2.2);
  },
  /** a framed picture */
  frame(x, y) {
    const d = box(x, y, 0.92, 0.72);
    if (d > 0.02) return 0;
    if (d > -0.14) return 0.95;
    if (Math.hypot(x - 0.38, (y + 0.28) * 1.05) < 0.15) return 0.85;
    const hills = Math.min(Math.abs(x + 0.28) * 0.95 - 0.12, Math.abs(x - 0.34) * 0.8 + 0.12);
    return y > hills ? 0.52 : 0.1;
  },
};
const COLS = 34, ROWS = 16, TALL = 11 / 6; // a character is so much taller than wide, in .layer pre

const LEAN = { ghost: 0.1, arrow: -0.42 }; // how some of them were left lying

/** A find as text. */
export function find(name) {
  const angle = LEAN[name] || 0, c = Math.cos(angle), s = Math.sin(angle), f = FINDS[name], lines = [];
  for (let j = 0; j < ROWS; j++) {
    let line = "";
    for (let i = 0; i < COLS; i++) {
      const x = ((i + 0.5) / COLS) * 2 - 1, y = ((j + 0.5 - ROWS / 2) * TALL * 2) / COLS;
      line += shade(f((x * c + y * s) * 1.06, (-x * s + y * c) * 1.06));
    }
    lines.push(line.trimEnd());
  }
  while (!lines[0]) lines.shift();
  while (!lines.at(-1)) lines.pop();
  return lines.join("\n");
}

// ─── earth and roots ────────────────────────────────────────────────────────

/** The roots of a tree that stands at (x, y): a few thick ones that spread to all sides and turn
 *  downward, each with finer ones leaving it in turn to one side and the other. In pixels, as strokes
 *  [x0, y0, x1, y1, width0, width1]; `size` is how stout they are, `deep` how far they reach. */
function rootsOf(x, y, size, deep, r) {
  const strokes = [], STEP = 10;
  const grow = (x, y, angle, length, width, depth) => {
    const n = Math.max(4, Math.round(length / STEP)), bend = ((r() - 0.5) * 0.8) / n;
    let side = r() < 0.5 ? -1 : 1, next = 0.22 + r() * 0.12, sway = 0, w = width;
    for (let k = 1; k <= n; k++) {
      const u = k / n;
      if (depth && u >= next && u < 0.9) {
        grow(x, y, angle + side * (0.6 + r() * 0.4), length * 0.5 * (1.1 - 0.5 * u) * (0.8 + r() * 0.4), w * 0.66, depth - 1);
        side = -side; next = u + 0.2 + r() * 0.12;
      }
      sway = sway * 0.8 + (r() - 0.5) * 0.11;
      angle += bend + sway + ((Math.PI / 2 - angle) * 0.7) / n; // they feel their way down
      const nx = x + Math.cos(angle) * STEP, ny = y + Math.sin(angle) * STEP, nw = width * (1 - 0.88 * u);
      strokes.push([x, y, nx, ny, w, nw]);
      x = nx; y = ny; w = nw;
    }
  };
  for (const [at, angle, length, width] of [[-0.2, 2.7, 0.8, 0.2], [-0.12, 2.15, 0.85, 0.26], [0, 1.64, 1, 0.33], [0.12, 1.05, 0.85, 0.26], [0.2, 0.45, 0.7, 0.21]]) grow(x + at * size, y, angle + (r() - 0.5) * 0.2, deep * length, size * width, 2);
  return strokes;
}

/** Fill in the finds, then the earth around them; again whenever the width changes. */
export function dig(soil) {
  soil.querySelectorAll("[data-find]").forEach((el) => { el.textContent = find(el.dataset.find); });
  const dirt = soil.querySelector(".dirt"), roots = soil.querySelector(".roots");
  let width = 0, height = 0;

  function fill() {
    const o = soil.getBoundingClientRect();
    if (o.width === width && Math.abs(o.height - height) < 4) return;
    width = o.width; height = o.height;
    const probe = document.createElement("span");
    probe.textContent = "0".repeat(100);
    dirt.replaceChildren(probe);
    const cw = probe.getBoundingClientRect().width / 100, ch = parseFloat(getComputedStyle(dirt).lineHeight);
    const cols = Math.ceil(width / cw), rows = Math.ceil(height / ch);
    const grid = () => new Array(cols * rows).fill(" ");
    const text = (g) => { let out = ""; for (let j = 0; j * cols < g.length; j++) out += g.slice(j * cols, (j + 1) * cols).join("").trimEnd() + "\n"; return out; };

    // where there is something to read, the earth is dug away: 0 there, 1 a few characters off
    const bare = new Float32Array(cols * rows).fill(1);
    for (const el of soil.querySelectorAll("[data-clear]")) {
      const b = el.getBoundingClientRect(), x0 = b.left - o.left, x1 = b.right - o.left, y0 = b.top - o.top, y1 = b.bottom - o.top;
      for (let j = Math.max(0, Math.floor((y0 - 60) / ch)); j < Math.min(rows, (y1 + 60) / ch); j++) for (let i = Math.max(0, Math.floor((x0 - 70) / cw)); i < Math.min(cols, (x1 + 70) / cw); i++) {
        const x = (i + 0.5) * cw, y = (j + 0.5) * ch, d = Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1));
        bare[j * cols + i] = Math.min(bare[j * cols + i], smoothstep(10, 58, d + (hash3(i, j, 5) - 0.5) * 16));
      }
    }

    // the roots first, so the earth can keep off them: under the scene's big tree, and above any words there
    const tx = width * (innerHeight > innerWidth ? 0.86 : 0.9), size = clamp(Math.min(innerWidth, innerHeight) * 0.115, 40, 110);
    const below = [...soil.querySelectorAll("[data-clear]")].map((el) => el.getBoundingClientRect()).filter((b) => b.left - o.left < tx + size && b.right - o.left > tx - size).map((b) => b.top - o.top);
    const wood = new Float32Array(cols * rows);
    for (const [x0, y0, x1, y1, w0, w1] of rootsOf(tx, -size * 0.1, size, Math.min(size * 4.4, ...below), rng(12))) {
      const reach = w0 / 2 + cw, dx = x1 - x0, dy = y1 - y0, ll = dx * dx + dy * dy;
      for (let j = Math.max(0, Math.floor((Math.min(y0, y1) - reach) / ch)); j <= Math.min(rows - 1, (Math.max(y0, y1) + reach) / ch); j++) for (let i = Math.max(0, Math.floor((Math.min(x0, x1) - reach) / cw)); i <= Math.min(cols - 1, (Math.max(x0, x1) + reach) / cw); i++) {
        const x = (i + 0.5) * cw, y = (j + 0.5) * ch, t = clamp(((x - x0) * dx + (y - y0) * dy) / ll, 0, 1), k = j * cols + i;
        const half = lerp(w0, w1, t) / 2, d = Math.hypot(x - x0 - dx * t, y - y0 - dy * t);
        wood[k] = Math.max(wood[k], clamp((half + cw * 0.6 - d) / cw, 0, 1) * clamp(0.38 + half / 18, 0, 0.85) * bare[k]); // how much of the cell it fills, most of all a stout one
      }
    }
    const trunk = grid();
    for (let k = 0; k < trunk.length; k++) trunk[k] = shade(wood[k]);

    // the earth: one bed for each stretch of time, some coarse and some fine, the lines between uneven
    const beds = [...soil.querySelectorAll(".layer")].map((el) => (el.getBoundingClientRect().top - o.top) / ch);
    const GRAIN = [0.26, 0.52, 0.2, 0.46, 0.28, 0.6]; // how thick each is
    const earth = grid();
    for (let i = 0; i < cols; i++) {
      const edge = beds.map((y, n) => y + Math.sin(i * 0.021 + n * 1.9) * 1.6 + (fbm(i * 0.035, n * 7.3, 13, 3) - 0.5) * 5);
      for (let j = 0; j < rows; j++) {
        const k = j * cols + i;
        let n = 0;
        while (n < edge.length && j > edge[n]) n++;
        const near = n < edge.length ? edge[n] - j : 9, past = n ? j - edge[n - 1] : 9;
        let v = GRAIN[n % GRAIN.length] * (0.35 + 1.3 * fbm(i * 0.03, j * 0.09 + n * 5, 11, 3)) + (hash3(i, j, 3) - 0.5) * 0.42;
        if (near < 1.5) v += 0.22; else if (past < 1.5) v = 0; // packed above each line, a gap under it
        v *= bare[k] * smoothstep(-1, 5, j) * (wood[k] > 0 ? 0 : 1);
        earth[k] = GRIT[clamp(Math.round(v * 5), 0, 5)];
      }
    }
    // stones, bedded in it
    const r = rng(41);
    for (let n = Math.round((cols * rows) / 420); n > 0; n--) {
      const x = r() * cols, y = 4 + r() * (rows - 4), w = 1.6 + r() * r() * 7, h = (w * cw * (0.45 + r() * 0.3)) / ch;
      if ([[0, 0], [-w, 0], [w, 0], [0, -h], [0, h]].some(([a, b]) => { const k = Math.round(y + b) * cols + Math.round(x + a); return !(bare[k] > 0.9) || wood[k] > 0; })) continue;
      for (let j = Math.ceil(y - h - 1); j <= y + h + 1; j++) for (let i = Math.ceil(x - w - 1); i <= x + w + 1; i++) {
        if (i < 0 || j < 0 || i >= cols || j >= rows) continue;
        const d = Math.hypot((i - x) / w, (j - y) / h);
        if (d < 1) earth[j * cols + i] = shade(clamp(0.62 - 0.42 * ((j - y) / h) - 0.2 * ((i - x) / w), 0.2, 1)); else if (d < 1 + 1 / w) earth[j * cols + i] = " ";
      }
    }
    dirt.textContent = text(earth);
    roots.textContent = text(trunk);
  }

  fill();
  let wait = 0;
  new ResizeObserver(() => { clearTimeout(wait); wait = setTimeout(fill, 120); }).observe(soil);
}
