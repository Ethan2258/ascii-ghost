// ASCII ghost realm: a graveyard horizon in low fog, and wraiths drifting over it.
// Everything moving is glyphs on one canvas grid. The wraiths are density fields with their
// faces cut out, lit by a soft glow that follows their shape and leaving fading afterimages.
// Static layers (sky, graves, vignette) are painted once per theme and size; the graves and the
// trees are laid over the ghosts again, which so pass behind them.
//
//   mount(canvas, { theme: "dark" | "light" })                    live page
//
// The canvas may sit anywhere on the page and at any size: it is laid out to its
// own box, follows that box as it changes, and stops drawing while it is scrolled
// out of sight. Ghosts keep clear of [data-sky-avoid] elements and fade, without
// being pushed away, under the text of [data-sky-dim] ones. destroy() stops it.
// leftTree: false leaves out the small tree at the left, for a page whose text
// runs down that side. fps caps the frames drawn a second (absent or 0: every
// display frame); maxDpr caps the pixel density drawn at (default 2), as a number
// or a function read on each resize, e.g. 1 on phones. gpu: false draws the
// characters with fillText even where WebGL would do (see glyphs.js).
//   mount(canvas, { record: { width, height, frames, fps, scale } })   deterministic seamless loop,
//                                                                 drive it with frame(i)

import { TAU, clamp, lerp, smoothstep, mixRgb, rgba, rng, hash3, valueNoise, fbm, lineGlyph } from "./util.js?v=e3b83442";
import { wraithAt, poseWraith } from "./wraith.js?v=e3b83442";
import { glyphLayer } from "./glyphs.js?v=e3b83442";

const CHARS = " .:-=+*#%@~"; // 1..9 is the density ramp, 10 is fog
const GL = 32, FL = 16, SPINE = 12; // ghost / fog colour levels, shroud links
const COLOURS = GL + FL;
const FOG_EVERY = 1 / 12, BANDS = 8; // seconds for the slow fog to be worked out once over, a band of rows at a time
const TILE_X = 8, TILE_Y = 6; // cells per tile, for drawing the glow only where there is some

// Dark: a black night, pale glowing ghosts. Light: an overcast grey dusk, white ghosts with
// dark hollow faces. Each has a variant for the README recording, drawn on GitHub's own page
// colour (#0d1117 / #ffffff), where a white ghost would vanish.
const THEMES = {
  // dark: a moonless, overcast night; nothing in the sky, only a sickly grey-green fog glow
  // low on the horizon, and the ghosts' cold phosphor light
  dark: {
    key: "dark",
    page: [6, 8, 8], skyTop: [3, 4, 4], edge: [0, 0, 0, 0.92], sky: [34, 48, 43],
    fog: [108, 128, 118], ground: [3, 4, 4], groundEdge: [76, 94, 86], rim: 0.5,
    ghostLo: [66, 76, 74], ghostHi: [232, 240, 238], glow: [138, 154, 148], glowA: 0.46, blend: "lighter",
    socket: [3, 5, 5], hollow: 0.92, ripple: [170, 196, 186], flashC: [178, 198, 194], mist: [90, 112, 104, 0.46], mistAbove: 0.85, whisper: [150, 168, 160],
  },
  // light: a dead, overcast day; low grey-green light, darker overhead, near-black graves
  // under a light vignette, pale fog drifting among them, and the ghosts as dark shadow
  light: {
    key: "light",
    page: [184, 191, 189], skyTop: [148, 157, 155], sky: [226, 231, 228], edge: [26, 32, 31, 0.32],
    fog: [236, 241, 238], ground: [26, 31, 31], groundEdge: [92, 102, 100], rim: 0.4, mistAbove: 1,
    // dark smoke, the page glowing through its hollow face
    ghostLo: [56, 64, 64], ghostHi: [8, 11, 11], glow: [78, 88, 88], glowA: 0.34, blend: "source-over", // a soft body of smoke under the glyphs
    socket: [232, 238, 235], hollow: 0.85, ripple: [24, 30, 30], mist: [242, 246, 244, 0.6], whisper: [40, 48, 47],
  },
};
// The README on GitHub's dark page: a blue-grey mist on the horizon that the graves and the tree
// stand out against, fading into the page colour at every edge.
THEMES.dark.embed = {
  ...THEMES.dark, key: "dark-embed", page: [13, 17, 23], skyTop: null, edge: [13, 17, 23, 1], sky: [44, 55, 68],
  mist: [78, 94, 108, 0.42], ground: [3, 5, 8], groundEdge: [70, 83, 98], socket: [8, 11, 16], hollow: 0.94,
  rim: 0.75, glow: [150, 168, 184], glowA: 0.52,
};
// The README on GitHub's white: no grey panel (it read as a smudge), just the ghosts as dark
// smoke on white with the page showing through their faces, faint mist low down, and the graves
// near black, everything fading to white at the edges.
THEMES.light.embed = {
  ...THEMES.light, key: "light-embed",
  page: [255, 255, 255], skyTop: null, sky: [218, 224, 223], edge: [255, 255, 255, 1],
  fog: [138, 146, 146], mist: [140, 150, 150, 0.2], ground: [34, 39, 40], groundEdge: [150, 158, 160],
  ghostLo: [70, 78, 80], ghostHi: [10, 13, 14], glow: [120, 128, 130], glowA: 0.3, blend: "source-over",
  socket: [252, 254, 253], hollow: 0.94,
};
for (const t of [THEMES.dark, THEMES.light, THEMES.dark.embed, THEMES.light.embed]) {
  t.cssN = []; // [r, g, b, a] of each glyph colour
  const darkSmoke = t.ghostHi[0] < t.ghostLo[0];
  for (let i = 0; i < GL; i++) {
    const k = i / (GL - 1);
    const alpha = darkSmoke ? 0.28 + 0.72 * Math.pow(k, 0.7) : 0.18 + 0.82 * k;
    t.cssN.push([...mixRgb(t.ghostLo, t.ghostHi, Math.pow(k, 0.75)), alpha]);
  }
  for (let i = 0; i < FL; i++) t.cssN.push([...t.fog, 0.04 + (i / (FL - 1)) * 0.5]);
}

// A theme part-way to another: every colour blended, so a theme switch can play inside the scene
// itself (the ghosts drift on, nothing is snapshotted or masked). Reuses one object per frame.
const MIX_KEYS = ["sky", "fog", "ground", "groundEdge", "ghostLo", "ghostHi", "glow", "mist", "socket", "ripple", "flashC", "whisper", "edge"];
const mixPal = { cssN: THEMES.dark.cssN.map(() => [0, 0, 0, 0]), key: "mix" };
function blendThemes(A, B, k) {
  const m = mixPal;
  for (const key of MIX_KEYS) {
    const a = A[key], b = B[key];
    if (!a || !b) { m[key] = (k < 0.5 ? a : b) || a || b; continue; }
    const o = m[key] && m[key].length === a.length ? m[key] : (m[key] = a.slice());
    for (let i = 0; i < a.length; i++) o[i] = a[i] + (b[i] - a[i]) * k;
  }
  for (const key of ["glowA", "hollow", "mistAbove"]) m[key] = A[key] + (B[key] - A[key]) * k;
  for (let i = 0; i < A.cssN.length; i++) {
    const a = A.cssN[i], b = B.cssN[i], o = m.cssN[i];
    for (let n = 0; n < 4; n++) o[n] = a[n] + (b[n] - a[n]) * k;
  }
  m.css = null;
  m.from = A; m.to = B; m.k = k;
  return m;
}
const easeInOutSine = (x) => 0.5 - 0.5 * Math.cos(Math.PI * x); // CSS: cubic-bezier(.37, 0, .63, 1)

export function mount(canvas, opts = {}) {
  const ctx = canvas.getContext("2d");
  const rec = opts.record || null;
  // embed: the site's look recorded on GitHub's README background (#0d1117 / #ffffff), its edges
  // fading into that colour so the animation melts into the profile page
  const embed = !!(rec && rec.embed);
  const loopT = rec ? rec.frames / rec.fps : 0;
  const seed = rec ? 2258 : (Math.random() * 1e6) | 0;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  let P = THEMES[opts.theme === "light" ? "light" : "dark"];

  let W = 0, H = 0, S = 0, dpr = 1, cw = 9, ch = 12, cols = 0, rows = 0, horizon = 0;
  let upright = 0; // how much taller than wide it is: 0, or up to 1 for a phone's screen
  let dens, trail, hole, marked, ground, hillRow, avoid, gcols = 0, grows = 0, fogGrid;
  let shade, shadeGrid; // how far into the darkened edges each cell is, 0..255, and each fog point, 0..1
  let lowRow, lowGrid, hillFade, fogHash, fogCell, mistGrid; // worked out once per size, or with the fog
  let opB, opK, opC, counts, starts, order;
  let ghosts = [];
  const ripples = [];
  let avoidRects = [];
  const WHISPERS = ["behind you", "do not look", "we never left", "stay", "it is cold here", "who is there", "come closer", "you can see us"];
  let whisper = null, nextWhisper = 12 + Math.random() * 14;
  const ptr = { x: -1e5, y: -1e5, lastMove: -1e9, light: 0 };
  let time = 0, flash = 0, nextFlash = 20 + Math.random() * 20;
  let caches = {};
  let dead = false; // destroy() was called
  const fogC = document.createElement("canvas"); // one pixel per fog node, scaled up smooth
  const fctx = fogC.getContext("2d", { willReadFrequently: true }); // CPU canvas: putImageData every frame is ~0.1 ms here vs ~9 ms on a GPU canvas
  let fogImg = null;
  const glowC = document.createElement("canvas");
  const gctx = glowC.getContext("2d", { willReadFrequently: true });
  let glowImg = null;
  // Fog and glow grow to full screen in two steps: a smooth (bicubic) 3x on a small canvas, then
  // a plain bilinear stretch. Looks the same as one bicubic stretch, but where the page is drawn
  // without a GPU that stretch alone cost ~7-10 ms a frame per layer; this way it is ~2 ms.
  const UP = 3;
  const fogU = document.createElement("canvas"), fuctx = fogU.getContext("2d");
  const glowU = document.createElement("canvas"), guctx = glowU.getContext("2d");
  function smoothUp(src, dst, x, only) {
    x.save();
    if (only) { x.beginPath(); only(x); x.clip(); }
    x.globalCompositeOperation = "copy";
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = "high";
    x.drawImage(src, 0, 0, dst.width, dst.height);
    x.restore();
    return dst;
  }
  // Behind everything: the static sky with the mist already on it, kept between frames and repainted
  // a band at a time as the fog is worked out. Each band is a canvas of its own, because changing a
  // canvas that has just been drawn copies all of it. One set for the theme in use; during a switch, two.
  let backs = {}, bands = []; // bands: { from, to (fog rows), y, h (device pixels) }
  // In front of the ghosts: the same backdrop cut to the outline of the ground, the graves and the
  // trees, band by band, made when a ghost is behind one. Where there is none it changes nothing to be seen.
  // For a recording, and while lightning lights the sky, all of it is cut anew each frame, into `cut`.
  let fronts = {}, cut = null, outline = null, groundTile; // groundTile: the tiles with some of the outline in them
  let fogBand = -1, fogDue = 0; // the next band to work out (-1: all of them), and bands owed
  let tileCols = 0, tileRows = 0, tiles; // where the glow is, in coarse tiles
  let layer = null, layerFor = null, layerSlow = 0; // the WebGL glyph layer, once it is set up

  // --------------------------------------------------------------- layout

  function layout(w, h, ratio) {
    for (const g of ghosts) keepPlace(g, w, h);
    W = w; H = h; dpr = ratio; S = Math.min(W, H); upright = clamp(H / W - 1, 0, 1);
    canvas.width = Math.max(1, Math.round(W * dpr));
    canvas.height = Math.max(1, Math.round(H * dpr));
    cw = embed ? 9 : clamp(Math.round(W / 165), 6, 10);
    ch = Math.round(cw * 1.35);
    cols = Math.ceil(W / cw);
    rows = Math.ceil(H / ch);
    horizon = H * (H > W ? 0.92 : 0.9);
    const n = cols * rows;
    dens = new Float32Array(n); trail = new Float32Array(n); hole = new Float32Array(n); marked = new Uint8Array(n); avoid = new Float32Array(n);
    opB = new Uint8Array(n); opK = new Uint32Array(n); opC = new Uint8Array(n); order = new Uint32Array(n);
    counts = new Uint32Array(COLOURS); starts = new Uint32Array(COLOURS);
    gcols = Math.ceil(cols / 2) + 2; grows = Math.ceil(rows / 2) + 2;
    fogGrid = new Float32Array(gcols * grows);
    fogC.width = gcols; fogC.height = grows; fogImg = fctx.createImageData(gcols, grows);
    glowC.width = cols; glowC.height = rows;
    glowImg = gctx.createImageData(cols, rows);
    fogU.width = gcols * UP; fogU.height = grows * UP;
    glowU.width = cols * UP; glowU.height = rows * UP;
    lowRow = Float64Array.from({ length: rows }, (_, j) => lowFog(j));
    lowGrid = Float64Array.from({ length: grows }, (_, gj) => 0.12 + 0.88 * lowFog(gj * 2));
    hillFade = Float64Array.from({ length: grows }, (_, gj) => smoothstep(horizon - ch, horizon + ch * 2, gj * 2 * ch));
    fogHash = Float64Array.from({ length: n }, (_, k) => hash3(k % cols, (k / cols) | 0, 17));
    // Live, the darkened edges are painted into the backdrop, and whatever is drawn on that takes on
    // their tint by itself: the same picture without a last full-screen layer. Recording keeps the layer.
    shade = Uint8Array.from({ length: n }, (_, k) => (rec ? 0 : 255 * edgeAt(((k % cols) + 0.5) * cw, (((k / cols) | 0) + 0.5) * ch)));
    shadeGrid = Float64Array.from({ length: gcols * grows }, (_, q) => (rec ? 0 : edgeAt((q % gcols) * 2 * cw, ((q / gcols) | 0) * 2 * ch)));
    fogCell = new Float64Array(n); mistGrid = new Float64Array(gcols * grows);
    fogBand = -1; fogDue = 0;
    dropBacks();
    const edge = (row) => (row >= grows ? canvas.height : row ? clamp(Math.round((2 * row - 1) * ch * dpr), 0, canvas.height) : 0);
    bands = Array.from({ length: BANDS }, (_, b) => {
      const from = Math.floor((grows * b) / BANDS), to = Math.floor((grows * (b + 1)) / BANDS);
      return { from, to, y: edge(from), h: edge(to) - edge(from) };
    });
    tileCols = Math.ceil(cols / TILE_X); tileRows = Math.ceil(rows / TILE_Y); tiles = new Uint8Array(tileCols * tileRows);
    layerFor = null;
    buildGround();
    outline = null; groundTile = new Uint8Array(tiles.length);
    for (let k = 0; k < n; k++) if (ground[k] > 0) groundTile[(((k / cols) | 0) / TILE_Y | 0) * tileCols + (((k % cols) / TILE_X) | 0)] = 1;
    caches = {};
    prewarm();
    measure(); // before anyone arrives: they keep clear of the text

    if (rec) ghosts = recordCast();
    else if (!ghosts.length) {
      ghosts.push(spawnGhost("emerge", Math.random, "wraith"));
      ghosts.push(spawnGhost("materialize", Math.random, "wisp"));
      const bg = makeGhost("shade", Math.random); bg.age = 3; bg.fadeIn = 1.2;
      [bg.x, bg.y] = clearPlace(radius(bg), () => [W * (0.1 + Math.random() * 0.8), H * (0.12 + Math.random() * 0.5)]);
      ghosts.push(bg);
      ghosts.push(spawnGhost("side", Math.random, "wraith"));
    }
  }

  /** The canvas is about to be w x h: a ghost stays where it is in the picture, in one piece, and so does
   *  what it is after. One beyond an edge stays as far beyond it. */
  function keepPlace(g, w, h) {
    const along = (v, from, to) => (v < 0 ? v : v > from ? v + to - from : (v * to) / from);
    const dx = along(g.x, W, w) - g.x, dy = along(g.y, H, h) - g.y;
    g.x += dx; g.y += dy;
    for (const p of g.spine || []) { p[0] += dx; p[1] += dy; }
    g.cx = along(g.cx, W, w); g.cy = along(g.cy, H, h); // the grave it circles
    g.invX = along(g.invX, W, w); g.invY = along(g.invY, H, h); // the noise it goes to see
  }

  /** Graves, crosses and a dead tree on a low rise, drawn once and read back per cell. */
  const hill = (x) => horizon + Math.sin(x / W * 5.1 + 1.3) * S * 0.018 + Math.sin(x / W * 13.7) * S * 0.008;

  function buildGround() {
    const m = document.createElement("canvas");
    m.width = cols; m.height = rows;
    const g = m.getContext("2d", { willReadFrequently: true }); // read back at once: no round trip to the GPU
    g.scale(1 / cw, 1 / ch);
    paintGround(g);
    const a = g.getImageData(0, 0, cols, rows).data;
    ground = new Float32Array(cols * rows);
    for (let k = 0; k < ground.length; k++) ground[k] = a[k * 4 + 3] / 255;
    hillRow = new Int16Array(cols);
    for (let i = 0; i < cols; i++) hillRow[i] = Math.floor(hill((i + 0.5) * cw) / ch);
  }

  /** A bare tree. Every limb is one smooth curve; its branches leave it in turn to one side and the other,
   *  never so close to it as to run beside it, then reach upward. It ends in a finer one that goes on from
   *  its tip, and the last of them, the twigs, thin to a point. */
  function tree(g, x, y, lean, height, width, r) {
    const UP = -Math.PI / 2;
    const limb = (x, y, angle, length, width, depth) => {
      const trunk = depth === 3, n = Math.max(6, Math.round(length / (S * 0.011))), thin = depth ? 0.62 : 0.94, left = [], right = [];
      const bend = ((r() - 0.5) * (trunk ? 0.4 : 1)) / n, lift = (trunk ? 1.1 : 0.9) / n, wild = trunk ? 0.05 : 0.12;
      const fine = embed ? S * 0.004 : 0; // seen small, anything thinner would vanish
      let side = r() < 0.5 ? -1 : 1, next = (trunk ? 0.42 : 0.24) + r() * 0.12, sway = 0, w = 0;
      for (let k = 0; k <= n; k++) {
        const u = k / n;
        w = Math.max(width * (1 - thin * u) * (trunk ? 1 + 0.6 * (1 - smoothstep(0, 0.2, u)) : 1), depth ? fine : fine * (1 - u)); // the trunk spreads at its foot
        const ax = (-Math.sin(angle) * w) / 2, ay = (Math.cos(angle) * w) / 2;
        left.push([x + ax, y + ay]); right.push([x - ax, y - ay]);
        if (k === n) break;
        if (depth && u >= next && u < 0.9) {
          limb(x, y, angle + side * (0.6 + r() * 0.4), length * (trunk ? 0.7 : 0.6) * (1.1 - 0.5 * u) * (0.8 + r() * 0.4), w * 0.7, depth - 1);
          angle -= side * (0.06 + r() * 0.12); // and the limb leans away from it
          side = -side; next = u + (trunk ? 0.14 : 0.16) + r() * 0.1;
        }
        sway = sway * 0.75 + (r() - 0.5) * wild;
        angle += bend + sway + (UP - angle) * lift;
        x += (Math.cos(angle) * length) / n; y += (Math.sin(angle) * length) / n;
      }
      g.beginPath();
      for (const [px, py] of left.concat(right.reverse())) g.lineTo(px, py);
      g.closePath(); g.fill();
      if (depth) limb(x, y, angle, length * (trunk ? 0.6 : 0.55), w, depth - 1);
    };
    limb(x, y, UP + lean, height * 0.62, width, 3);
  }

  function paintGround(g) {
    g.fillStyle = "#fff"; g.strokeStyle = "#fff"; g.lineCap = "round";
    const r = rng(seed + 5);
    g.beginPath(); g.moveTo(0, H);
    for (let x = 0; x < W + 6; x += 6) g.lineTo(x, hill(x));
    g.lineTo(W, H); g.closePath(); g.fill();
    const u = S * (embed ? 0.12 : 0.075);
    let x = W * 0.03;
    while (x < W * 0.84) {
      const kind = r(), hgt = u * (0.7 + r() * 0.9), wid = hgt * (0.5 + r() * 0.25), lean = (r() - 0.5) * 0.25;
      g.save(); g.translate(x, hill(x) + u * 0.15); g.rotate(lean);
      if (kind < 0.55) {
        g.beginPath(); g.moveTo(-wid / 2, 0); g.lineTo(-wid / 2, -hgt + wid / 2);
        g.arc(0, -hgt + wid / 2, wid / 2, Math.PI, 0); g.lineTo(wid / 2, 0); g.closePath(); g.fill();
      } else if (kind < 0.85) {
        const t = wid * 0.28;
        g.fillRect(-t / 2, -hgt * 1.15, t, hgt * 1.15);
        g.fillRect(-wid * 0.45, -hgt * 0.85, wid * 0.9, t);
      } else {
        g.fillRect(-wid * 0.7, -hgt * 0.35, wid * 1.4, hgt * 0.35);
      }
      g.restore();
      x += u * (1.3 + r() * 2.4);
    }
    const tx = W * (H > W || embed ? 0.86 : 0.9), big = embed ? 1.3 : 1, stout = embed ? 1.82 : 1; // the README is seen small: larger trees, stouter still
    tree(g, tx, hill(tx) + S * 0.012, -0.16, S * 0.6 * big, S * 0.038 * stout, r);
    const t2 = W * 0.06; // a smaller, bent tree on the other side
    if (opts.leftTree !== false) tree(g, t2, hill(t2) + S * 0.01, 0.3, S * 0.37 * big, S * 0.025 * stout, r);
    // a broken iron fence along part of the crest: leaning pickets and a sagging rail
    const f0 = W * 0.34, f1 = W * 0.62, step = S * 0.022;
    g.lineWidth = Math.max(1.5, cw * 0.35);
    for (let x = f0, n = 0; x < f1; x += step, n++) {
      if (r() < 0.14) continue; // missing pickets
      const hy = hill(x), lean = (r() - 0.5) * 0.35, hgt = S * (0.05 + r() * 0.014);
      g.beginPath(); g.moveTo(x, hy + 3); g.lineTo(x + Math.sin(lean) * hgt, hy - Math.cos(lean) * hgt); g.stroke();
    }
    g.beginPath();
    for (let x = f0; x <= f1; x += step) { const y = hill(x) - S * 0.034 + Math.sin(x / W * 40) * S * 0.004; x === f0 ? g.moveTo(x, y) : g.lineTo(x, y); }
    g.stroke();
  }

  /** The vignette: 0 in the middle, 1 in the far corners. On an upright screen it is stretched downward,
   *  or the graveyard, so far below the middle there, would be lost in it. */
  const edgeX = () => 1 + 0.2 * upright, edgeY = () => 1 - 0.4 * upright;
  const edgeAt = (x, y) => clamp((Math.hypot((x - W / 2) * edgeX(), (y - H * 0.45) * edgeY()) - S * 0.3) / (Math.hypot(W, H) * 0.62 - S * 0.3), 0, 1);
  /** A colour as it looks under the vignette, s (0..1) of the way into it. */
  const tint = (c, pal, s) => { const a = s * pal.edge[3]; return [c[0] + (pal.edge[0] - c[0]) * a, c[1] + (pal.edge[1] - c[1]) * a, c[2] + (pal.edge[2] - c[2]) * a]; };

  // In a worker, Chrome sticks to what a font string first came out as, even once the real font is there.
  // So when that arrives the string is made a new one, by a family more at the end that is never reached.
  let fontCame = 0;
  function font() { return `600 ${Math.round(ch * 0.8)}px "Geist Mono", ui-monospace, Consolas, Menlo, monospace${", serif".repeat(fontCame)}`; }

  /** Sky, graves and the vignette never move: paint them once per theme. */
  /** Break up 8-bit gradient steps (they show as rings on a dark screen) with a little noise. */
  // A small tile of faint black and white specks, laid over the cached gradients: it breaks
  // up their 8-bit steps (which show as rings on a dark screen) at almost no cost.
  let noiseTile = null;
  function dither(c) {
    if (!noiseTile) {
      noiseTile = document.createElement("canvas");
      noiseTile.width = noiseTile.height = 128;
      const nx = noiseTile.getContext("2d"), im = nx.createImageData(128, 128), d = im.data;
      const r = rec ? rng(seed + 9) : Math.random; // a recording comes out the same every time
      for (let i = 0; i < d.length; i += 4) {
        d[i] = d[i + 1] = d[i + 2] = r() < 0.5 ? 0 : 255;
        d[i + 3] = (r() * 7) | 0;
      }
      nx.putImageData(im, 0, 0);
    }
    const x = c.getContext("2d");
    x.save();
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.fillStyle = x.createPattern(noiseTile, "repeat");
    x.fillRect(0, 0, c.width, c.height);
    x.restore();
  }

  /** While the page is idle, one thing at a time: both themes' static layers, one half-blended frame off
   *  screen, so the first theme switch meets nothing new, and the glyph layer. */
  let warming = 0;
  function prewarm() {
    if (rec) return;
    // with a time limit: a page that fills every frame is never idle, and it needs the glyph layer most
    const run = ++warming, idle = window.requestIdleCallback ? (f) => requestIdleCallback(f, { timeout: 500 }) : (f) => setTimeout(f, 200);
    const jobs = [() => cache(THEMES[P.key]), () => cache(THEMES[P.key === "dark" ? "light" : "dark"]), () => {
      if (fade) return;
      const c = document.createElement("canvas"); c.width = canvas.width; c.height = canvas.height;
      paintTheme(c.getContext("2d"), blendThemes(THEMES.dark, THEMES.light, 0.5), time);
      c.width = c.height = 0;
    }];
    if (layer) jobs.unshift(setLayer);
    else { // Making a WebGL context waits for all the GPU has queued, up to 0.4 s in a page's first moments: later
      const step = (job, ms) => setTimeout(() => { if (run === warming && !dead) fade ? step(job, 300) : idle(job); }, ms);
      step(() => { makeLayer(); step(setLayer, 250); }, 1200); // its shaders compile in between
    }
    const next = () => { if (dead || run !== warming || !jobs.length) return; jobs.shift()(); idle(next); };
    idle(next);
  }

  /** Paint everything that is kept afresh: the font it was drawn with, or the GPU's memory, has changed. */
  function refresh() {
    if (dead || !dens) return;
    caches = {}; layerFor = null;
    dropBacks();
    prewarm();
  }

  function makeLayer() { if (!rec && !dead && opts.gpu !== false) layer ??= glyphLayer() || false; }

  /** The WebGL glyph layer, laid out for this size and font. */
  function setLayer() {
    if (dead || !dens) return;
    const key = `${canvas.width}x${canvas.height}@${dpr}`;
    if (layerFor === key) return;
    makeLayer();
    if (!layer) return;
    layer.setup({ width: canvas.width, height: canvas.height, dpr, cols, rows, cw, ch, font: font(), chars: CHARS });
    layerFor = key;
  }

  function cache(pal) {
    const key = pal.key;
    if (caches[key]) return caches[key];
    const mk = () => { const c = document.createElement("canvas"); c.width = canvas.width; c.height = canvas.height; const x = c.getContext("2d"); x.scale(dpr, dpr); return [c, x]; };
    const [bg, b] = mk();
    if (!outline) { const [c, x] = mk(); paintGround(x); outline = c; }
    b.fillStyle = rgba(pal.page); b.fillRect(0, 0, W, H);
    if (pal.skyTop) { // light: a cooler sky overhead, warming toward the horizon
      const up = b.createLinearGradient(0, 0, 0, horizon);
      up.addColorStop(0, rgba(pal.skyTop)); up.addColorStop(1, rgba(pal.skyTop, 0));
      b.fillStyle = up; b.fillRect(0, 0, W, horizon);
    }
    const reach = Math.max(S * 0.55, H * 0.36), sky = b.createLinearGradient(0, horizon - reach, 0, horizon + S * 0.05); // an upright screen has more sky to light
    sky.addColorStop(0, rgba(pal.sky, 0)); sky.addColorStop(1, rgba(pal.sky, 1));
    b.fillStyle = sky; b.fillRect(0, horizon - reach, W, reach + S * 0.05);
    b.font = font(); b.textAlign = "center"; b.textBaseline = "middle";
    const [tc, t] = mk(); // the graves and the trees, in the theme's colour
    t.setTransform(1, 0, 0, 1, 0, 0);
    const lay = (colour, alpha, off) => { // off: only the edge that the same outline, moved so far down and right, leaves free
      t.globalCompositeOperation = "copy"; t.drawImage(outline, 0, 0);
      t.globalCompositeOperation = "source-in"; t.fillStyle = rgba(colour); t.fillRect(0, 0, tc.width, tc.height);
      if (off) {
        t.globalCompositeOperation = "destination-out"; t.drawImage(outline, off, off);
        t.drawImage(outline, 0, 0, off, tc.height, 0, off, off, tc.height); // there is more earth past the left side: no edge there
      }
      b.save(); b.setTransform(1, 0, 0, 1, 0, 0); b.globalAlpha = alpha; b.drawImage(tc, 0, 0); b.restore();
    };
    lay(pal.ground, 1, 0);
    lay(pal.groundEdge, pal.rim, Math.max(1, Math.round(1.1 * dpr))); // a faint light along it, or the thin branches would be lost at night
    tc.width = tc.height = 0;
    for (let k = 0; k < ground.length; k++) {
      const gd = ground[k];
      if (gd <= 0.6) continue;
      const i = k % cols, j = (k / cols) | 0;
      if (j < hillRow[i]) { // the stones and the tree have a faint grain of glyphs, cut into them
        const h = hash3(i, j, 33);
        if (h < 0.55) { b.fillStyle = rgba(pal.groundEdge, 0.22 + 0.12 * h); b.fillText(h < 0.2 ? "%" : h < 0.4 ? "#" : "=", (i + 0.5) * cw, (j + 0.5) * ch); }
      }
      if (gd < 0.75) continue;
      // earth: a sparse scatter of glyphs, thicker near the crest, so the ground is not a flat slab
      const depthBelow = j - hillRow[i], h = hash3(i, j, 21);
      if (depthBelow >= 0 && h < 0.5 - Math.min(0.32, depthBelow * 0.05)) {
        b.fillStyle = rgba(pal.groundEdge, 0.16 + 0.22 * Math.max(0, 1 - depthBelow / 6));
        b.fillText(depthBelow < 2 && h < 0.18 ? (h < 0.09 ? "\"" : ",") : h < 0.2 ? "." : h < 0.32 ? ":" : h < 0.42 ? "-" : "'", (i + 0.5) * cw, (j + 0.5) * ch);
      }
    }
    const [vg, v] = mk();
    if (embed) { // melt into the README: every edge fades out completely, the middle stays as bright as it is
      const melt = (x0, y0, x1, y1) => {
        const f = v.createLinearGradient(x0, y0, x1, y1);
        for (let i = 0; i <= 8; i++) f.addColorStop(i / 8, rgba(pal.edge, 1 - smoothstep(0, 1, i / 8)));
        v.fillStyle = f; v.fillRect(0, 0, W, H);
      };
      melt(W * 0.005, 0, W * 0.22, 0); melt(W * 0.995, 0, W * 0.78, 0);
      melt(0, H * 0.02, 0, H * 0.2); melt(0, H * 0.99, 0, H * 0.86);
    } else {
      const grad = v.createRadialGradient(0, 0, S * 0.3, 0, 0, Math.hypot(W, H) * 0.62), kx = edgeX(), ky = edgeY();
      grad.addColorStop(0, rgba(pal.edge, 0)); grad.addColorStop(1, rgba(pal.edge, pal.edge[3]));
      v.save(); v.translate(W / 2, H * 0.45); v.scale(1 / kx, 1 / ky);
      v.fillStyle = grad; v.fillRect((-W / 2) * kx, -H * 0.45 * ky, W * kx, H * ky);
      v.restore();
    }
    if (!embed) { dither(bg); dither(vg); } // grain on the README would show GitHub's flat colour as a frame
    if (rec) return (caches[key] = { bg, vg });
    b.setTransform(1, 0, 0, 1, 0, 0); b.drawImage(vg, 0, 0);
    vg.width = vg.height = 0;
    return (caches[key] = { bg });
  }

  // Three kinds, all unmistakably ghosts: wraiths with arms, small quick ones, and big faint
  // shades far back that barely move. They lean into their motion but stay upright.
  const KINDS = {
    wraith: { size: 1, face: true, arms: true, slim: 1, tail: 1, speed: [24, 44], follow: 0.8, z: [0.55, 1] },
    wisp: { size: 0.7, face: true, arms: false, slim: 0.88, tail: 1.3, speed: [45, 80], follow: 1.0, z: [0.35, 0.85] },
    // a big, faint one that sweeps past close to the viewer and is gone
    passer: { size: 1.9, face: true, arms: true, slim: 1, tail: 1.1, speed: [70, 90], follow: 0.6, z: [1, 1], alpha: 0.5, passer: true },
    shade: { size: 1.45, face: true, arms: true, slim: 1.1, tail: 1.25, speed: [10, 18], follow: 0.4, z: [0.08, 0.3] },
  };
  let nextId = 0;

  function makeGhost(kind, r) {
    const K = KINDS[kind];
    return {
      id: nextId++, kind, K, z: lerp(K.z[0], K.z[1], r()),
      x: W * r(), y: H * (0.1 + r() * 0.55),
      vx: 0, vy: 0, hd: r() * TAU, speed: lerp(K.speed[0], K.speed[1], r()),
      ph: r() * TAU, ph2: r() * TAU, ph3: r(),
      lean: 0, tilt: 0, wave: r() * 10, startle: 0, blink: 0, blinkAt: 3 + r() * 5, gape: 0.2,
      lookX: 0, lookY: 0, reach: 0, vis: 0, flick: 0, glitch: 0,
      age: 0, life: 12 + r() * 18, leaving: false, gone: false, out: 0, fadeIn: 1.5 + r() * 2,
      // temperament: how curious, how easily frightened, how restless, how much it keeps company
      cur: r(), shy: r(), rest: r(), soc: r(),
      face: (r() * 3) | 0, // terror, anger or sorrow
      loll: (r() - 0.5) * 0.5, asym: (r() - 0.5) * 1.6, // a head held crooked, uneven eyes
      mood: "wander", moodT: 3 + r() * 6, hd2: r() * TAU, listen: 0, lsx: 0, lsy: 0, cx: 0, cy: 0, invX: 0, invY: 0, pvx: 0,
      // build: no two alike -- a taller or rounder hood, a fuller or leaner shroud, a ragged or clean hem
      hood: 0.02 + r() * 0.1, girth: 0.86 + r() * 0.28, tatter: 0.45 + r() * 0.55, droop: 0.45 + r() * 0.3,
      stretch: 0, flare: 0, curl: 0,
    };
  }

  const radius = (g) => clamp(S * (1 + 0.16 * upright) * (0.055 + 0.03 * g.z), 22, 72) * g.K.size * (embed ? (g.kind === "wisp" ? 1.85 : 1.5) : rec ? 1.15 : 1);

  // --------------------------------------------------------------- motion

  /** Record mode: four figures on paths whose periods divide the loop, so it closes seamlessly. */
  function recordCast() {
    const r = rng(seed);
    const cast = [makeGhost("shade", r), makeGhost("wisp", r), makeGhost("wraith", r)];
    if (!embed) cast.push(makeGhost("passer", r)); // the README keeps to three, well apart
    cast[0].z = 0.2; cast[1].z = 0.6; cast[2].z = 0.9;
    cast[0].face = 2; cast[1].face = 1; cast[2].face = 0; if (cast[3]) cast[3].face = 2;
    return cast;
  }

  function poseLoop(g, idx, t) {
    const w = TAU / loopT, u = t / loopT;
    let x, y, vx, vy;
    if (g.kind === "passer") { // sweeps left to right, close and faint, once a loop
      const span = W * 1.9, f = ((u + 0.15) % 1 + 1) % 1;
      x = -W * 0.45 + f * span; y = H * 0.4 + H * 0.05 * Math.sin(TAU * f * 2 + g.ph);
      vx = span / loopT; vy = H * 0.05 * TAU * 2 / loopT * Math.cos(TAU * f * 2 + g.ph);
    } else if (g.kind === "wisp") { // a slow loop left of centre: never fast enough to stream flat
      x = W * (embed ? 0.39 : 0.38) + W * (embed ? 0.075 : 0.09) * Math.sin(w * t + g.ph);
      y = H * 0.3 + H * 0.07 * Math.sin(2 * w * t + g.ph2);
      vx = W * 0.09 * w * Math.cos(w * t + g.ph); vy = H * 0.07 * 2 * w * Math.cos(2 * w * t + g.ph2);
    } else if (g.kind === "wraith") { // a wide, slow figure eight right of centre, clear of the others
      x = W * (embed ? 0.65 : 0.68) + W * (embed ? 0.095 : 0.13) * Math.sin(w * t + g.ph); // in the README as far as the tree
      y = H * 0.3 + H * 0.08 * Math.sin(2 * w * t + g.ph2);
      vx = W * 0.2 * w * Math.cos(w * t + g.ph); vy = H * 0.08 * 2 * w * Math.cos(2 * w * t + g.ph2);
    } else { // far back on the left, barely moving
      x = W * (embed ? 0.19 : 0.2) + W * (embed ? 0.035 : 0.05) * Math.sin(w * t + g.ph);
      y = H * 0.26 + H * 0.04 * Math.sin(w * t + g.ph2);
      vx = W * 0.05 * w * Math.cos(w * t + g.ph); vy = H * 0.04 * w * Math.cos(w * t + g.ph2);
    }
    g.x = x; g.y = y; g.vx = vx; g.vy = vy;
    g.lean = clamp(vx / 40, -1, 1) * 0.3;
    g.wave = TAU * 4 * t / loopT + g.ph;
    const sp = Math.hypot(vx, vy) || 1;
    g.lookX = (vx / sp) * (embed ? 0.4 : 0.7); g.lookY = 0.2; // seen small, a face turned away is no face
    g.reach = 0; // no arms in the recording: they only reach for a cursor
    g.gape = 0;
    const v = ((u + g.ph3) % 1 + 1) % 1;
    g.blink = v > 0.5 && v < 0.54 ? Math.sin(((v - 0.5) / 0.04) * Math.PI) : 0; // shut and open again in 0.4 s
    g.glitch = 0;
    g.vis = 1;
  }

  /** A place to arrive at that is clear of the others and of the text: the first such of a dozen picked at
   *  random, or else the best of them. */
  function clearPlace(r, pick) {
    let best = null, most = -Infinity;
    for (let n = 0; n < 12 && most < S * 0.34; n++) {
      const [x, y] = pick();
      let room = Math.min(S, ...ghosts.map((o) => Math.hypot(o.x - x, o.y - y) - radius(o) * 0.5));
      if (avoidRects.some((b) => x > b.left - r && x < b.right + r && y > b.top - r * 3 && y < b.bottom + r)) room -= S;
      if (room > most) { most = room; best = [x, y]; }
    }
    return best;
  }

  function spawnGhost(how, rfn = Math.random, kindOverride = null) {
    const roll = rfn();
    const kind = kindOverride || (roll < 0.44 ? "wraith" : roll < 0.82 ? "wisp" : roll < 0.94 ? "shade" : "passer");
    const g = makeGhost(kind, rfn);
    const r = radius(g);
    const left = ghosts.filter((o) => o.x < W / 2).length, right = ghosts.length - left;
    const side = left === right ? (rfn() < 0.5 ? -1 : 1) : left < right ? -1 : 1;
    const mode = g.K.passer ? "side" : how;
    if (mode === "emerge") { // climbs straight out of a grave on the horizon
      [g.x, g.y] = clearPlace(r, () => { const x = W * (0.08 + rfn() * 0.82); return [x, hill(x) + r * 0.25]; });
      g.vx = 0; g.vy = -g.speed * 1.4; g.hd = -Math.PI / 2;
      g.fadeIn = 0.35;
      g.mood = "emerge"; g.moodT = 2.8 + rfn() * 1.2;
      g.reach = 0.45;
    } else if (mode === "materialize") { // condenses out of thin air in mid-sky
      [g.x, g.y] = clearPlace(r, () => [W * (0.12 + rfn() * 0.76), H * (0.16 + rfn() * 0.44)]);
      g.vx = 0; g.vy = -6; g.hd = -Math.PI / 2;
      g.fadeIn = 1.4;
      g.mood = "materialize"; g.moodT = 2.2;
      const seg = r * 0.52 * g.K.tail;
      g.spine = [];
      for (let i = 0; i < SPINE; i++) g.spine.push([g.x, g.y + r * 0.48 + i * seg]);
    } else { // sweeps in from the side
      g.x = side < 0 ? -r * 2 : W + r * 2;
      g.y = H * (0.1 + rfn() * 0.55);
      g.vx = -side * g.speed * 1.5;
      g.hd = side < 0 ? 0 : Math.PI;
      g.fadeIn = 0.4;
    }
    return g;
  }

  /** Live: how many there are drifts over time; they come and go on their own. */
  function population(dt) {
    const max = clamp(Math.round((W * H) / 190000), 3, 7);
    const resting = time - ptr.lastMove > 0.6 && ptr.x > -1e4;
    const want = resting ? Math.min(Math.max(max, 4), (ptr.cap || 3) + 2) : Math.round(lerp(2, max, smoothstep(0.25, 0.75, valueNoise(time * 0.035, 3.7, seed)))); // a resting cursor fills the page
    const alive = ghosts.filter((g) => !g.leaving).length;
    if (alive < want && Math.random() < dt * (resting ? 1.5 : 0.75)) {
      const p = Math.random();
      const how = p < 0.45 ? "emerge" : p < 0.85 ? "materialize" : "side"; // out of a grave, out of the mist, or in from the side: never dropping from the sky
      ghosts.push(spawnGhost(how, Math.random));
    }
    if (alive > want && Math.random() < dt * 0.25) {
      const c = ghosts.filter((g) => !g.leaving);
      c[(Math.random() * c.length) | 0].leaving = true;
    }
    ghosts = ghosts.filter((g) => !g.gone);
    ghosts.sort((a, b) => a.z - b.z);
  }

  const CALM = new Set(["wander", "drift", "hover", "follow", "circle", "sink", "wail"]);

  /** A new mood when the old one runs out, weighted by temperament. */
  function pickMood(g, r) {
    const others = ghosts.filter((o) => o !== g && !o.K.passer && !o.leaving);
    const w = {
      wander: 3, drift: 2, hover: 0.4 + 2.2 * (1 - g.rest), circle: 1,
      follow: others.length ? 2.6 * g.soc : 0, sink: g.K.face ? 1 : 0,
      wail: g.K.face && !embed ? 0.35 + 0.5 * (1 - g.shy) : 0, // rare: it stops, rises and screams without a sound
    };
    let roll = Math.random() * Object.values(w).reduce((a, b) => a + b, 0);
    let m = "wander";
    for (const [k, v] of Object.entries(w)) { if ((roll -= v) <= 0) { m = k; break; } }
    g.mood = m;
    g.moodT = { wander: 5 + Math.random() * 6, drift: 4 + Math.random() * 5, hover: 3 + Math.random() * 4,
      circle: 6 + Math.random() * 5, follow: 6 + Math.random() * 7, sink: 12, wail: 2.6 + Math.random() * 1.4 }[m];
    if (m === "follow") { // keep company with the nearest one
      others.sort((a, b) => Math.hypot(a.x - g.x, a.y - g.y) - Math.hypot(b.x - g.x, b.y - g.y));
      g.leader = others[0]; g.side = Math.random() < 0.5 ? -1 : 1;
    }
    if (m === "circle") { // slowly round a grave
      g.cx = W * (0.15 + Math.random() * 0.7); g.cy = horizon - r * (1.6 + Math.random() * 1.4);
      g.ca = Math.atan2(g.y - g.cy, g.x - g.cx); g.cdir = Math.random() < 0.5 ? -1 : 1;
    }
    if (m === "sink") g.phase = "down"; // down among the graves, and up again
  }

  function step(dt) {
    const idle = time - ptr.lastMove;
    ptr.light += ((idle < 3 && ptr.x > -1e4 ? 1 : 0) - ptr.light) * Math.min(1, dt * 2);
    population(dt);
    // A cursor that rests draws them in, a few at a time: how many come this time is left to
    // chance (two to six), the first one or two soon, more the longer it rests. Each comes from
    // its own side to a place of its own, near or far, and the timid hang back before they come.
    if (idle > 0.6 && ptr.x > -1e4) {
      if (ptr.restAt !== ptr.lastMove) { ptr.restAt = ptr.lastMove; ptr.cap = Math.random() < 0.12 ? 2 : 3 + Math.floor(Math.random() * 4); ptr.nextJoin = 0; } // usually three to six, now and then just two
      const busy = ghosts.filter((g) => g.mood === "approach" || g.mood === "linger");
      const allowed = Math.min(ptr.cap, 2 + Math.floor((idle - 0.6) / 1.3));
      if (busy.length < allowed && idle >= ptr.nextJoin) {
        const free = ghosts.filter((g) => g.K.face && !g.K.passer && !g.leaving && (CALM.has(g.mood) || g.mood === "investigate") && !(g.cool > 0));
        free.sort((a, b) => (Math.hypot(a.x - ptr.x, a.y - ptr.y) * (1.6 - a.cur)) - (Math.hypot(b.x - ptr.x, b.y - ptr.y) * (1.6 - b.cur)));
        const g = free[0];
        if (g) {
          // its own place: roughly on its side of the cursor, kept clear of the others', at its own distance
          let ang = Math.atan2(g.y - ptr.y, g.x - ptr.x) + (Math.random() - 0.5) * 0.9;
          for (let tries = 0; tries < 8; tries++) {
            const clash = busy.some((o) => Math.abs(Math.atan2(Math.sin(o.slot - ang), Math.cos(o.slot - ang))) < 0.75);
            if (!clash) break;
            ang += (tries % 2 ? -1 : 1) * 0.5 * (tries + 1);
          }
          g.mood = "approach"; g.slot = ang;
          g.slotR = (0.45 + 0.55 * Math.random()) * (1 + 0.5 * g.shy); // the shy keep further back
          g.slotY = (Math.random() - 0.5) * 0.5;
          g.slotDrift = (Math.random() - 0.5) * 0.18;
          g.hesitate = 0.15 + 1.6 * g.shy * Math.random(); // the shy ones watch a while before drifting in
          ptr.nextJoin = idle + 0.35 + Math.random() * 1.1;
        }
      }
    }
    for (const g of ghosts) {
      const r = radius(g);
      g.age += dt;
      if (g.age > g.life && !g.K.passer) g.leaving = true;
      // a slow current runs through the whole page; each one also wanders on its own
      const fa = valueNoise(g.x / S * 1.3 + time * 0.04, g.y / S * 1.3, seed + 77) * TAU * 2;
      g.hd += (valueNoise(time * 0.15, g.id * 7.31, seed) - 0.5) * dt * 3.2;
      const sp = g.speed * (0.55 + 0.45 * Math.sin(time * 0.33 + g.ph));
      let tx = (Math.cos(g.hd) * 0.6 + Math.cos(fa) * 0.4) * sp;
      let ty = (Math.sin(g.hd) * 0.6 + Math.sin(fa) * 0.4) * sp * 0.75;
      // now and then a short smooth surge onto a new course, then it drifts again
      if (CALM.has(g.mood) && g.mood !== "sink" && g.mood !== "wail" && !(g.surgeT > 0) && Math.random() < dt * (0.025 + 0.09 * g.rest) * (g.mood === "hover" ? 0.15 : 1)) {
        g.surgeA = g.hd + (Math.random() - 0.5) * 1.4;
        g.surgeD = 1.0 + Math.random() * 0.6;
        g.surgeT = g.surgeD;
        g.surgeP = 32 + Math.random() * 30;
        g.hd = g.surgeA;
        if (Math.random() < 0.4) g.flick = 0.35;
      }
      if (g.surgeT > 0) {
        g.surgeT = Math.max(0, g.surgeT - dt);
        const sBell = Math.sin((1 - g.surgeT / g.surgeD) * Math.PI);
        tx += Math.cos(g.surgeA) * g.surgeP * sBell;
        ty += Math.sin(g.surgeA) * g.surgeP * 0.7 * sBell;
      }
      const seek = (x, y, v) => {
        const ex = x - g.x, ey = y - g.y, ed = Math.hypot(ex, ey) || 1, s2 = Math.min(v, ed * 0.9);
        tx = (ex / ed) * s2; ty = (ey / ed) * s2;
        return ed;
      };
      if (!g.K.passer && CALM.has(g.mood)) {
        if ((g.moodT -= dt) <= 0) pickMood(g, r);
        if (g.mood === "drift") { // a long, slow glide
          g.hd2 += (valueNoise(time * 0.08, g.id * 3.1, seed + 5) - 0.5) * dt;
          tx = Math.cos(g.hd2) * sp * 0.5; ty = Math.sin(g.hd2) * sp * 0.2;
        } else if (g.mood === "hover") { // hangs in the air, bobbing, looking about
          tx *= 0.06; ty = ty * 0.06 + Math.sin(time * 1.3 + g.ph) * 6;
        } else if (g.mood === "follow") {
          const L = g.leader;
          if (!L || L.gone || L.leaving) g.moodT = 0;
          else {
            const lv = Math.hypot(L.vx, L.vy) || 1;
            seek(L.x - (L.vx / lv) * r * 2.6 + g.side * r * 1.3, L.y - (L.vy / lv) * r * 1.2, sp * 1.7);
          }
        } else if (g.mood === "circle") {
          g.ca += g.cdir * dt * (0.3 + 0.35 * g.rest);
          seek(g.cx + Math.cos(g.ca) * r * 2.4, g.cy + Math.sin(g.ca) * r * 1.0, sp * 1.5);
        } else if (g.mood === "wail") { // stops dead, draws itself up tall, and wails
          tx *= 0.08; ty = ty * 0.08 - 10 * Math.sin(Math.PI * clamp(g.moodT / 2.6, 0, 1));
        } else if (g.mood === "sink") {
          if (g.phase === "down") { if (seek(g.x + Math.sin(time * 0.3 + g.ph) * r, horizon + r * 0.6, sp * 0.9) < r * 0.5) g.phase = "up"; }
          else if (seek(g.x, H * (0.22 + 0.2 * g.ph3), sp * 0.8) < r) g.moodT = 0;
        }
      } else if (g.mood === "investigate") { // heard something: goes to have a look
        if (seek(g.invX, g.invY, sp * 1.5) < r * 1.2 || (g.moodT -= dt) <= 0) { g.mood = "hover"; g.moodT = 2.5 + Math.random() * 2; }
      } else if (g.mood === "emerge") { // climbing out of the earth
        tx = Math.sin(time * 2.2 + g.ph) * 16;
        ty = -g.speed * (1.15 + 0.6 * (g.moodT / 3.5));
        if ((g.moodT -= dt) <= 0 || g.y < H * 0.52) pickMood(g, r);
      } else if (g.mood === "materialize") { // condensing out of swirling sky mist
        tx = Math.sin(time * 1.8 + g.ph) * 8;
        ty = -6 + Math.cos(time * 1.4 + g.ph2) * 6;
        if ((g.moodT -= dt) <= 0) pickMood(g, r);
      }
      if (g.K.passer) { // straight across, then gone
        tx = Math.sign(g.vx || 1) * g.speed; ty *= 0.3;
        if (g.x < -r * 3 || g.x > W + r * 3) g.gone = g.age > 2;
      }
      // keep clear of the text: the head and the hanging shroud both stay off it
      for (const b of avoidRects) {
        const l = b.left - r * 1.3, rt = b.right + r * 1.3, tp = b.top - r * 3.2, bt = b.bottom + r * 1.1;
        if (g.x > l && g.x < rt && g.y > tp && g.y < bt) {
          const pushX = g.x - l < rt - g.x ? -(g.x - l) : rt - g.x, pushY = g.y - tp < bt - g.y ? -(g.y - tp) : bt - g.y;
          const soft = g.mood === "approach" || g.mood === "linger" ? 0.12 : 1.5;
          if (Math.abs(pushX) < Math.abs(pushY)) tx += pushX * soft; else ty += pushY * soft;
        }
      }
      if (!g.leaving && !g.K.passer) { // soft edges: they may brush past, but turn back
        const m = -r * 0.5;
        if (g.x < m) tx += (m - g.x) * 1.2;
        if (g.x > W - m) tx -= (g.x - (W - m)) * 1.2;
        if (g.y < r * 0.8) ty += (r * 0.8 - g.y) * 0.4;
        if (g.mood !== "sink" && g.mood !== "emerge" && g.y > horizon - r * 0.6) ty -= (g.y - (horizon - r * 0.6)) * 0.4;
      }
      if (g.leaving && !g.K.passer) { // sink back into a grave or dissolve upward into ash
        if (!g.leaveHow) g.leaveHow = Math.random() < 0.5 ? "sink" : "dissolve";
        if (g.leaveHow === "sink") { tx *= 0.2; ty = g.speed * 1.1; }
        else { tx *= 0.15; ty = -18; }
      }
      // curiosity: drawn to a cursor that rests, it comes close, lingers, then turns and goes
      const dx = ptr.x - g.x, dy = ptr.y - g.y, d = Math.hypot(dx, dy);
      g.cool = Math.max(0, (g.cool || 0) - dt);
      if (g.mood === "approach" || g.mood === "linger") {
        if (idle < 0.15 || ptr.x < -1e4) { g.mood = "retreat"; g.moodT = 2.0; g.cool = 2.5; } // the cursor moved away: it shies off
      }
      if (g.mood === "approach" || g.mood === "linger") {
        // its own place near the cursor, drifting a little; first it may just stare, then it comes
        g.slot += dt * g.slotDrift;
        const dist = r * 1.15 + S * (0.045 + 0.065 * g.slotR);
        const ox = ptr.x + Math.cos(g.slot) * dist, oy = ptr.y + Math.sin(g.slot) * dist * 0.7 - r * 0.5 + g.slotY * r;
        const ex = ox - g.x, ey = oy - g.y, ed = Math.hypot(ex, ey) || 1;
        g.hesitate = Math.max(0, (g.hesitate || 0) - dt);
        const pace = 95 + 110 * g.cur; // the curious come fast, the timid slowly
        const want = g.hesitate > 0 ? 0 : g.mood === "approach" ? Math.min(pace, 30 + ed * 1.2) : Math.min(30, ed * 1.4);
        tx = tx * (g.hesitate > 0 ? 0.05 : 0.12) + (ex / ed) * want; ty = ty * (g.hesitate > 0 ? 0.05 : 0.12) + (ey / ed) * want;
        if (g.mood === "approach" && ed < r * 1.1) { g.mood = "linger"; g.moodT = 8 + 12 * g.cur * Math.random() + 4 * Math.random(); }
        // it stays a good while, then drifts off, and is soon drawn back if the cursor is still there
        if (g.mood === "linger" && (g.moodT -= dt) <= 0) { g.mood = "retreat"; g.moodT = 2.2; g.cool = 4; }
      } else if (g.mood === "retreat") { // turns away and drifts off, a little fainter
        const ad = d || 1;
        tx = tx * 0.3 - (dx / ad) * 60; ty = ty * 0.3 - (dy / ad) * 40 - 12;
        if ((g.moodT -= dt) <= 0) g.mood = "wander";
      }
      const near = g.mood === "approach" || g.mood === "linger";
      const wailing = g.mood === "wail" ? Math.sin(Math.PI * clamp(1 - g.moodT / 2.8, 0, 1)) : 0;
      const wantReach = Math.max(wailing * 0.75, g.mood === "linger" ? 1 : g.mood === "emerge" ? 0.5 * clamp(g.moodT / 2.5, 0, 1) : near && d < r * 4.5 ? 0.7 : 0);
      g.reach += (wantReach - g.reach) * Math.min(1, dt * 1.8);
      for (const o of ghosts) {
        if (o === g) continue;
        const ox = g.x - o.x, oy = g.y - o.y, od = Math.hypot(ox, oy) || 1, room = (r + radius(o)) * 1.6;
        const give = (g.mood === "approach" || g.mood === "linger") ? 0.55 : 0.8; // they keep apart round the ring
        if (od < room) { tx += (ox / od) * (room - od) * give; ty += (oy / od) * (room - od) * give; }
      }
      const turn = g.mood === "approach" ? 1.2 + 1.4 * g.cur : 0.7; // called, the curious turn at once
      g.vx += (tx - g.vx) * Math.min(1, dt * turn);
      g.vy += (ty - g.vy) * Math.min(1, dt * turn);
      g.x += g.vx * dt; g.y += g.vy * dt;
      const ax = (g.vx - g.pvx) / Math.max(dt, 1e-3); g.pvx = g.vx;
      g.lean += (clamp(g.vx / 40, -1, 1) * 0.3 - clamp(ax / 260, -0.45, 0.45) - g.lean) * Math.min(1, dt * 2.5);
      // body language: drawn out long when it moves fast or wails, squashed when it recoils; the
      // shroud flares when it wails or lingers, pulls in tight when frightened; it curls when idle
      const spd = Math.hypot(g.vx, g.vy);
      const wantStretch = clamp(spd / 160, 0, 0.45) + wailing * 0.4 - g.startle * 0.35;
      g.stretch += (wantStretch - g.stretch) * Math.min(1, dt * 4);
      const wantFlare = wailing * 0.35 + (g.mood === "linger" ? 0.12 : 0) - g.startle * 0.3 + (g.mood === "retreat" ? -0.1 : 0);
      g.flare += (wantFlare - g.flare) * Math.min(1, dt * 3);
      const wantCurl = g.mood === "hover" || g.mood === "linger" ? 1 : g.mood === "circle" ? 0.6 : 0.2;
      g.curl += (wantCurl - g.curl) * Math.min(1, dt * 1.2);
      g.startle *= Math.exp(-dt * (reducedMotion.matches ? 4.5 : 0.9)); // as soon over where less motion is asked for, though all else is slower there
      g.scatter = (g.scatter || 0) * Math.exp(-dt * 0.7);
      g.wave += dt * (1.6 + g.startle * 5 + Math.hypot(g.vx, g.vy) * 0.012);
      let lx = g.vx, ly = g.vy * 0.3 + 4, ll = Math.hypot(lx, ly) || 1;
      g.listen = Math.max(0, g.listen - dt);
      if (g.listen > 0) { lx = g.lsx - g.x; ly = g.lsy - g.y; ll = Math.hypot(lx, ly) || 1; }
      else if (near || g.mood === "retreat") { lx = dx; ly = dy; ll = d || 1; } // even going, it looks back
      else if (g.mood === "emerge") { lx = Math.sin(time * 1.4 + g.ph) * 0.35; ly = -0.75; ll = 1; }
      else if (g.mood === "hover") { lx = Math.sin(time * 0.7 + g.ph); ly = 0.3 * Math.sin(time * 0.43 + g.ph2); ll = 1; }
      g.lookX += ((lx / ll) * 0.9 - g.lookX) * Math.min(1, dt * 2);
      g.lookY += ((ly / ll) * 0.6 - g.lookY) * Math.min(1, dt * 2);
      const targetGape = Math.max(g.startle * 1.1, wailing * 1.3, g.mood === "linger" ? 0.35 + 0.15 * Math.sin(time * 2 + g.ph) : g.mood === "materialize" ? 0.4 * clamp(g.moodT / 2.2, 0, 1) : 0);
      g.gape += (targetGape - g.gape) * Math.min(1, dt * 6); // opens slightly when haunting the cursor, wider in fright
      g.blinkAt -= dt;
      if (g.blinkAt <= 0) { g.blink = 1; g.blinkAt = 4 + Math.random() * 7; }
      g.blink = Math.max(0, g.blink - dt * 5);
      if (Math.random() < dt * 0.015) g.flick = 0.8;
      g.flick = Math.max(0, g.flick - dt);
      // fade in on arrival; dissolve when leaving, or simply drift off the page
      let life = smoothstep(0, g.fadeIn, g.age);
      if (g.leaving) {
        g.out += dt;
        life *= 1 - smoothstep(0, 2.5, g.out);
        if (g.leaveHow === "dissolve") g.scatter = Math.max(g.scatter || 0, smoothstep(0, 2.5, g.out) * 0.7);
        const off = g.x < -r * 3 || g.x > W + r * 3 || g.y < -r * 4 || g.y > H + r * 2;
        if (g.out > 2.6 || off) g.gone = true;
      }
      const flickering = g.flick > 0; // arrivals simply fade in
      g.glitch = g.startle > 0.32 ? (g.startle - 0.32) * 1.1 : 0; // rows slip only when a click startles it
      // a flicker is a slow waver in strength, never a hard on/off strobe
      g.fadeMood = (g.fadeMood ?? 1) + ((g.mood === "retreat" ? 0.55 : 1) - (g.fadeMood ?? 1)) * Math.min(1, dt * 1.5);
      g.vis = life * (flickering ? 0.72 + 0.28 * Math.cos(time * 9 + g.id) : 1) * (1 - 0.85 * (g.scatter || 0)) * g.fadeMood;
    }
    // now and then a silent sheet of lightning lights the graves from behind; the ghosts flinch
    if (!embed && (nextFlash -= dt) <= 0) {
      flash = 1; nextFlash = 24 + Math.random() * 30;
      if (P === THEMES.dark) for (const g of ghosts) g.startle = Math.max(g.startle, 0.25);
    }
    flash = Math.max(0, flash - dt * 1.1);
    // now and then a few words surface in the fog, letter by letter, and sink again
    if (!embed && (nextWhisper -= dt) <= 0) {
      const text = WHISPERS[(Math.random() * WHISPERS.length) | 0];
      whisper = { text, t0: time, u: 0.15 + Math.random() * 0.6, v: 0.12 + Math.random() * 0.5 }; // begins at these shares of the width and the height
      nextWhisper = 22 + Math.random() * 26;
    }
    if (whisper && time - whisper.t0 > 7) whisper = null;
    for (let i = ripples.length - 1; i >= 0; i--) if (time - ripples[i].t0 > 2.6) ripples.splice(i, 1);
  }

  // --------------------------------------------------------------- fog

  function fogField(px, py, t) {
    const x = px / S, y = py / S;
    const q = fbm(x * 1.1 + t * 0.025, y * 2.0 - t * 0.01, seed + 3, 3);
    return fbm(x * 1.4 + q * 1.5 - t * 0.02, y * 2.6 + q, seed + 9, 3);
  }

  /** Work out rows [from, to) of the fog, and what follows from them alone: the mist, and how thick
   *  the fog characters are in each cell (-1 on the ground, where there are none). */
  function computeFog(t, from = 0, to = grows) {
    const w = loopT ? t / loopT : 0;
    const norm = loopT ? 1 / Math.sqrt((1 - w) ** 2 + w * w) : 1;
    for (let gj = from; gj < to; gj++) for (let gi = 0; gi < gcols; gi++) {
      const px = gi * 2 * cw, py = gj * 2 * ch, q = gj * gcols + gi;
      let d = fogField(px, py, t);
      if (loopT) d = 0.5 + ((1 - w) * d + w * fogField(px, py, t - loopT) - 0.5) * norm;
      fogGrid[q] = d;
      mistGrid[q] = smoothstep(0.4, 0.78, fogGrid[q]) * lowGrid[gj];
    }
    for (let j = Math.max(0, (from - 1) * 2), j1 = Math.min(rows, to * 2); j < j1; j++) {
      const fy = j / 2, fyi = fy | 0, ffy = fy - fyi, thick = 0.35 + 0.65 * lowRow[j];
      for (let i = 0; i < cols; i++) {
        const k = j * cols + i;
        if (ground[k] > 0.15) { fogCell[k] = -1; continue; }
        const fx = i / 2, fxi = fx | 0, ffx = fx - fxi, q = fyi * gcols + fxi;
        const raw = lerp(lerp(fogGrid[q], fogGrid[q + 1], ffx), lerp(fogGrid[q + gcols], fogGrid[q + gcols + 1], ffx), ffy);
        fogCell[k] = smoothstep(0.48, 0.76, raw) * thick;
      }
    }
  }

  /** The fog creeps, so it is worked out a band of rows at a time, all of it every FOG_EVERY seconds:
   *  the same small cost on every frame. The kept backdrop is repainted for the same band. */
  function rollFog(t, dt) {
    if (fogBand < 0) { computeFog(t); fogBand = 0; fogDue = 0; dropBacks(); return; }
    fogDue = Math.min(BANDS, fogDue + (BANDS * dt) / FOG_EVERY);
    for (; fogDue >= 1; fogDue--, fogBand = (fogBand + 1) % BANDS) {
      const { from, to } = bands[fogBand];
      computeFog(t, from, to);
      for (const key in backs) paintBand(THEMES[key], fogBand);
    }
  }

  const lowFogAt = (y) => smoothstep(horizon - S * 0.28, horizon + S * 0.02, y), lowFog = (j) => lowFogAt((j + 0.5) * ch);

  // --------------------------------------------------------------- wraiths

  // The shroud hangs from a spine of 12 links, like a rope: the head drags it, gravity pulls it
  // down, so it trails along the path just travelled and swings out on every turn.
  const segVx = new Float32Array(SPINE), segVy = new Float32Array(SPINE), segInv = new Float32Array(SPINE), segLenInv = new Float32Array(SPINE), widthAt = new Float32Array(SPINE + 1), nearLinks = new Uint8Array(SPINE);
  function updateSpine(g, dt) {
    const r = radius(g), seg = r * 0.52 * g.K.tail;
    const bob = Math.sin(g.wave * 0.5 + g.ph2) * r * 0.16;
    // the head leans the way its shroud trails (plus its crooked set and a slow sway), so head and
    // body always read as one figure: no stiff upright head on a body streaming off sideways
    let tilt = g.tilt || 0;
    if (g.spine) {
      const tdx = g.spine[3][0] - g.spine[0][0], tdy = g.spine[3][1] - g.spine[0][1];
      const cock = g.mood === "linger" ? 0.16 * Math.sin(time * 0.6 + g.ph) : 0; // lingering, it cocks its head this way and that
      const want = clamp(Math.atan2(-tdx, Math.max(1e-3, tdy)) * 0.6 + g.loll * 0.35 + Math.sin(g.wave * 0.25 + g.ph) * 0.05 + cock, -0.28, 0.28);
      tilt += (want - tilt) * Math.min(1, dt * 3);
    }
    g.tilt = tilt;
    const ax = -Math.sin(tilt), ay = Math.cos(tilt); // the head's own "down"
    const nx = g.x + ax * r * 0.48, ny = g.y + bob + ay * r * 0.48; // upper shroud below the head
    if (!g.spine) { g.spine = []; for (let i = 0; i < SPINE; i++) g.spine.push([nx, ny + i * seg]); }
    const sp = g.spine;
    sp[0][0] = nx; sp[0][1] = ny;
    const steps = rec ? 1 : dt * 165; // the pull below was tuned at 165 frames a second; same pull at any rate
    for (let i = 1; i < SPINE; i++) {
      const p = sp[i], q = sp[i - 1], f = i / SPINE;
      p[1] += (1.7 + 1.1 * f) * r * dt; // gravity: the cloth hangs and only sweeps back so far, never streams flat
      // a ripple runs down the cloth, quicker the faster it goes, and curls its end when idle
      const ux = q[1] - p[1], uy = p[0] - q[0], ul = Math.hypot(ux, uy) || 1; // across the cloth
      const amp = r * f * (0.45 + 0.9 * f) * (0.55 + 0.6 * (g.curl || 0) + Math.min(0.8, Math.hypot(g.vx, g.vy) / 90));
      const wv = Math.sin(g.wave * 1.25 - i * 0.62 + g.ph) * amp * dt;
      p[0] += (ux / ul) * wv; p[1] += (uy / ul) * wv;
      if (i < 4) { // the shoulders carry on along the head's axis before the cloth swings free
        const k = 1 - Math.pow(1 - 0.3 * (1 - i / 4), steps);
        p[0] += (q[0] + ax * seg - p[0]) * k; p[1] += (q[1] + ay * seg - p[1]) * k;
      }
      const dx = p[0] - q[0], dy = p[1] - q[1], d = Math.hypot(dx, dy) || 1;
      p[0] = q[0] + (dx / d) * seg; p[1] = q[1] + (dy / d) * seg;
    }
  }

  function stampGhost(g, t) {
    const r = radius(g), K = g.K, sp = g.spine;
    if (!sp) return;
    const bob = Math.sin(g.wave * 0.5 + g.ph2) * r * 0.16;
    const hx = g.x, hy = g.y + bob;
    const pose = poseWraith({
      wave: g.wave, gape: g.gape, reach: g.reach,
      eye: Math.max(0.08, 1 - g.blink), lookX: g.lookX, lookY: g.lookY,
      face: K.face ? g.face : false, slim: K.slim * (g.girth || 1) * (1 - 0.1 * Math.max(0, g.stretch || 0)), asym: g.asym,
      hood: g.hood ?? 0.06, stretch: g.stretch || 0, bold: embed ? 1.25 : 1,
    });
    // the head leans with the shoulders (worked out in updateSpine)
    const tilt = g.tilt || 0, ct = Math.cos(tilt), st = Math.sin(tilt);
    g.eyes = null;
    const depth = ((embed ? 0.62 : 0.45) + (embed ? 0.38 : 0.55) * g.z) * g.vis * (K.alpha || 1); // the README is small: keep far ones readable
    if (depth < 0.02) return;
    const tick = Math.floor(t * 18);
    // bounds: the head, the arms and every link of the spine, padded by the shroud's width
    let x0 = hx - r * 2.1, x1 = hx + r * 2.1, y0 = hy - r * 1.3, y1 = hy + r * 2.4;
    for (const [px, py] of sp) { x0 = Math.min(x0, px - r * 1.2); x1 = Math.max(x1, px + r * 1.2); y0 = Math.min(y0, py - r); y1 = Math.max(y1, py + r); }
    const i0 = Math.max(0, Math.floor(x0 / cw)), i1 = Math.min(cols - 1, Math.floor(x1 / cw));
    const j0 = Math.max(0, Math.floor(y0 / ch)), j1 = Math.min(rows - 1, Math.floor(y1 / ch));
    const N = SPINE - 1, slim = K.slim * (g.girth || 1) * (1 + (g.flare || 0)) * (1 + 0.04 * Math.sin(g.wave * 0.4 + g.ph3 * 6)); // and it breathes
    // per-link values, worked out once instead of for every cell
    for (let n = 0; n < N; n++) {
      const vx = sp[n + 1][0] - sp[n][0], vy = sp[n + 1][1] - sp[n][1], ll = vx * vx + vy * vy || 1;
      segVx[n] = vx; segVy[n] = vy; segInv[n] = 1 / ll; segLenInv[n] = 1 / Math.sqrt(ll);
    }
    for (let n = 0; n <= N; n++) {
      const s = n / N;
      const swell = 1 + 0.22 * Math.sin(Math.min(1, s * 2.6) * Math.PI);
      widthAt[n] = r * slim * swell * (0.92 * Math.pow(1 - s, g.droop ?? 0.58) + 0.06);
    }
    const emerging = g.mood === "emerge" ? clamp(g.moodT / 2.2, 0, 1) : 0;
    const form = g.mood === "materialize" ? clamp(g.moodT / 2.0, 0, 1) : 0;
    const reach1 = r * slim * 1.35, reach2 = reach1 ** 2;
    const headR = form > 0.01 ? Infinity : pose.radius; // swirling, the head may be anywhere
    // Under some three characters from eye to eye, cutting them from the characters takes the bridge of
    // the nose too: such a face keeps its characters and has its hollows only drawn over them.
    const small = pose.eyes ? smoothstep(3.2, 2.4, ((pose.eyes[1].cx - pose.eyes[0].cx) * r) / cw) : 0;
    const whole = 1 - Math.min(1, 4 * Math.max(form, g.glitch)); // swirling or slipping, the face is not in its place
    if (pose.eyes && whole > 0) {
      // It goes before the body does: when that is all but gone, whole or low down in the fog, the hollows
      // would hang there as smudges.
      const there = whole * smoothstep(0.43, 0.62, g.vis), left = (y) => 1 - (0.85 - 0.72 * emerging) * lowFogAt(y);
      const put = (x, y, a, w, h) => {
        const px = hx + (x * ct - y * st) * r, py = hy + (x * st + y * ct) * r;
        const k = clamp(Math.floor(py / ch), 0, rows - 1) * cols + clamp(Math.floor(px / cw), 0, cols - 1);
        hollows.push({ g, k, x: px, y: py, a: a + tilt, w: w * r * 1.15, h: h * r * 1.15, o: there * smoothstep(0.16, 0.5, depth * left(py)), small });
        marked[k] = 1;
        return [px, py];
      };
      // a face a few characters wide has its eyes a little further apart, or they would run into one
      g.eyes = pose.eyes.map((e) => put(pose.mx + (e.cx - pose.mx) * (1 + 0.22 * small), e.cy, Math.atan2(e.sa, e.ca), e.w, e.h));
      put(pose.mx, pose.my, 0, pose.mw, pose.mh);
    }
    for (let j = j0; j <= j1; j++) {
      const cy = (j + 0.5) * ch;
      const sink = 1 - (0.85 - 0.72 * emerging) * lowRow[j];
      const slip = g.glitch > 0 && hash3(j, tick, g.id) < 0.35 * g.glitch ? (hash3(tick, j, 9) - 0.5) * 5 * cw : 0;
      const dy = (cy - hy) / r;
      // only the links and the head that come near this row, and only the cells they span
      let near = 0, xa = Infinity, xb = -Infinity;
      for (let n = 0; n < N; n++) {
        const ay = sp[n][1], by = sp[n + 1][1];
        if (cy < (ay < by ? ay : by) - reach1 || cy > (ay < by ? by : ay) + reach1) continue;
        nearLinks[near++] = n;
        const ax = sp[n][0], bx = sp[n + 1][0];
        xa = Math.min(xa, ax, bx); xb = Math.max(xb, ax, bx);
      }
      xa -= reach1; xb += reach1;
      if (Math.abs(dy) < headR) { xa = Math.min(xa, hx - headR * r); xb = Math.max(xb, hx + headR * r); }
      if (xa > xb) continue;
      const ia = Math.max(i0, Math.floor((xa + slip) / cw) - 1), ib = Math.min(i1, Math.ceil((xb + slip) / cw) + 1);
      for (let i = ia; i <= ib; i++) {
        const cx = (i + 0.5) * cw - slip;
        const dx = (cx - hx) / r;
        const x = dx * ct + dy * st, y = -dx * st + dy * ct;
        let sx = x, sy = y;
        if (form > 0.01) {
          const swirl = form * 0.65;
          const ang = swirl * (1.8 - Math.min(1.5, Math.hypot(x, y)));
          const ca = Math.cos(ang), sa = Math.sin(ang);
          sx = x * ca - y * sa + Math.sin(y * 3 + t * 4) * swirl * 0.35;
          sy = x * sa + y * ca + Math.cos(x * 3 - t * 3.5) * swirl * 0.35;
        }
        const k = j * cols + i;
        let d = 0, keep = 1, cut = 0;
        if (dx * dx + dy * dy < headR * headR) { // head, face and arms
          d = lerp(wraithAt(pose, sx, sy), wraithAt.full, small);
          keep = lerp(wraithAt.keep, 1, small);
          if (wraithAt.hole > 0.05) cut = Math.min(1, wraithAt.hole * 1.5);
        }
        // the shroud: distance to the spine, with a width that tapers from the shoulders
        let body = 0, bs = 1;
        for (let e = 0; e < near; e++) {
          const n = nearLinks[e];
          const ax = sp[n][0], ay = sp[n][1], vx = segVx[n], vy = segVy[n];
          const px = cx - ax, py = cy - ay;
          let u = (px * vx + py * vy) * segInv[n];
          if (n === 0 && u < 0) continue; // nothing above the neck: that is the face
          u = u < 0 ? 0 : u > 1 ? 1 : u;
          const qx = px - vx * u, qy = py - vy * u, q2 = qx * qx + qy * qy;
          if (q2 > reach2) continue; // too far from this link to matter
          const sN = (n + u) / N;
          let wd = widthAt[n] + (widthAt[n + 1] - widthAt[n]) * u;
          if (sN > 0.35) { // the hem tears into strands that sway
            const side = (vx * qy - vy * qx) * segLenInv[n];
            wd *= 1 - 0.8 * (g.tatter ?? 0.75) * smoothstep(0.35, 1, sN) * (0.5 - 0.5 * Math.cos(side / r * 7.5 + sN * 5 + g.wave * 0.75));
          }
          const q = Math.sqrt(q2);
          const v = smoothstep(wd * 1.25, wd * 0.4, q) * (1 - 0.2 * smoothstep(0, 0.3, sN) - 0.38 * sN); // as dense as the head at the neck, thinning down the hem
          if (v > body) { body = v; bs = sN; }
        }
        body *= keep;
        d = d + body - d * body; // soft union of head and shroud: no seam where they overlap
        if (marked[k]) coverFaces(k, g, Math.max(d, cut) * depth * sink);
        if (cut) hole[k] = Math.max(hole[k], cut * depth * depth * sink * (1 - small));
        if (d < 0.02) continue;
        const nz = fbm(x * 1.7 + g.id * 13 - g.wave * 0.2, y * 1.4 - g.wave * 0.35, seed + 61, 3);
        d *= 1 - (1 - d) * (1 - d) * 0.95 * clamp(1.7 - nz * 2.4, 0, 1) * (0.3 + (body > 0 ? bs : 0));
        const vv = clamp(d, 0, 1) * depth * sink;
        if (vv > dens[k]) dens[k] = vv;
        if (!cut && hole[k] > 0) hole[k] *= 1 - Math.min(1, vv * 1.5); // a face further back is behind this one's body
      }
    }
    // specks of the shroud lifting off and fading, from along its length
    for (let s2 = 0; s2 < 8; s2++) {
      const rate = rec ? 2 / loopT : 0.35;
      const u = (((t * rate + s2 / 8 + g.ph3) % 1) + 1) % 1;
      const p = sp[4 + ((hash3(g.id, s2, 2) * (SPINE - 5)) | 0)];
      const sx = p[0] + (hash3(g.id, s2, 1) - 0.5) * r * 1.2 + Math.sin(u * 4 + s2) * r * 0.3;
      const sy = p[1] - u * r * 1.4;
      const i = Math.floor(sx / cw), j = Math.floor(sy / ch);
      if (i < 0 || j < 0 || i >= cols || j >= rows) continue;
      const k = j * cols + i;
      dens[k] = Math.max(dens[k], (1 - u) * 0.3 * depth);
    }
    if (form > 0.02) { // converging spiral mist when condensing in mid-air
      for (let p2 = 0; p2 < 14; p2++) {
        const ang = (p2 / 14) * TAU + t * 2.4 + form * 5 + g.ph;
        const rad = r * (0.3 + 1.9 * form) * (0.7 + 0.5 * hash3(g.id, p2, 7));
        const px = hx + Math.cos(ang) * rad, py = hy + Math.sin(ang) * rad * 0.85;
        const ci = Math.floor(px / cw), cj = Math.floor(py / ch);
        if (ci >= 0 && cj >= 0 && ci < cols && cj < rows) {
          const ck = cj * cols + ci;
          dens[ck] = Math.max(dens[ck], (0.25 + 0.45 * (1 - form)) * depth);
        }
      }
    }
    if (emerging > 0.02) { // rising grave-mist specks around the base when climbing out of the earth
      for (let p2 = 0; p2 < 10; p2++) {
        const u = (((t * 0.8 + p2 / 10 + g.ph3) % 1) + 1) % 1;
        const px = g.x + (hash3(g.id, p2, 11) - 0.5) * r * 2.2;
        const py = g.y + r * 0.9 - u * r * 1.8;
        const ci = Math.floor(px / cw), cj = Math.floor(py / ch);
        if (ci >= 0 && cj >= 0 && ci < cols && cj < rows) {
          const ck = cj * cols + ci;
          dens[ck] = Math.max(dens[ck], (1 - u) * 0.45 * emerging * depth);
        }
      }
    }
    if (g.leaving && g.leaveHow === "dissolve") { // upward ash specks when dissolving in mid-air
      const dis = clamp(g.out / 2.5, 0, 1);
      for (let p2 = 0; p2 < 10; p2++) {
        const u = (((t * 0.7 + p2 / 10 + g.ph2) % 1) + 1) % 1;
        const px = hx + (hash3(g.id, p2, 15) - 0.5) * r * (1.2 + dis * 1.6);
        const py = hy - u * r * (1.2 + dis * 1.5);
        const ci = Math.floor(px / cw), cj = Math.floor(py / ch);
        if (ci >= 0 && cj >= 0 && ci < cols && cj < rows) {
          const ck = cj * cols + ci;
          dens[ck] = Math.max(dens[ck], (1 - u) * (1 - dis * 0.7) * 0.35 * depth);
        }
      }
    }
  }

  // this frame's eyes and mouths: { g (whose), k (the cell its middle is in), x, y, a (turned), w, h (half its size), o (how clear), small }
  const hollows = [];
  /** At a cell where another ghost, nearer than those before it, has this much of itself: their faces are behind that. */
  function coverFaces(k, g, v) { for (const f of hollows) if (f.k === k && f.g !== g) f.o *= 1 - Math.min(1, v * 1.5); }

  /** Stamp this frame's wraiths, then let last frame's fade behind them as an afterimage. */
  function updateGhosts(t, dt) {
    dens.fill(0); hole.fill(0); marked.fill(0); hollows.length = 0;
    for (const g of ghosts) { updateSpine(g, dt); stampGhost(g, t); }
    const keep = Math.exp(-dt * 7);
    tiles.fill(0);
    for (let j = 0, k = 0; j < rows; j++) {
      // the glow is smoothed over a couple of cells, so it reaches into the tiles beside its own
      const t0 = Math.max(0, ((j - 3) / TILE_Y) | 0) * tileCols, t1 = Math.min(tileRows - 1, ((j + 3) / TILE_Y) | 0) * tileCols;
      for (let i = 0; i < cols; i++, k++) {
        let v = trail[k];
        if (v > 0) { v *= keep * (1 - 0.88 * hole[k]); if (v < 0.01) v = 0; } // too faint to show: gone, not halved for ever
        if (dens[k] > v) v = dens[k];
        trail[k] = v;
        if (v > 0.02) {
          const i0 = i > 3 ? ((i - 3) / TILE_X) | 0 : 0, i1 = Math.min(tileCols - 1, ((i + 3) / TILE_X) | 0);
          tiles[t0 + i0] = tiles[t0 + i1] = tiles[t1 + i0] = tiles[t1 + i1] = 1;
        }
      }
    }
    glowRects();
  }

  /** The tiles with glow in them as a few rectangles, in device pixels: [x, y, w, h, ...]. */
  const rects = [], tileRects = [];
  function glowRects() {
    rects.length = tileRects.length = 0;
    const px = (i) => Math.min(canvas.width, Math.round(i * TILE_X * cw * dpr)), py = (j) => Math.min(canvas.height, Math.round(j * TILE_Y * ch * dpr));
    for (let j = 0; j < tileRows; j++) for (let i = 0; i < tileCols; i++) {
      if (tiles[j * tileCols + i] !== 1) continue;
      let i1 = i, j1 = j;
      while (i1 + 1 < tileCols && tiles[j * tileCols + i1 + 1] === 1) i1++;
      grow: while (j1 + 1 < tileRows) { // the same run on the next rows joins it
        for (let e = i; e <= i1; e++) if (tiles[(j1 + 1) * tileCols + e] !== 1) break grow;
        j1++;
      }
      for (let y = j; y <= j1; y++) for (let e = i; e <= i1; e++) tiles[y * tileCols + e] = 2;
      rects.push(px(i), py(j), px(i1 + 1) - px(i), py(j1 + 1) - py(j));
      tileRects.push(i, j, i1 + 1 - i, j1 + 1 - j);
      i = i1;
    }
  }

  // --------------------------------------------------------------- drawing

  /** Every character of this frame: its cell, its colour and its shape. Returns how many. */
  function collectGlyphs() {
    let n = 0;
    const lx = ptr.x, ly = ptr.y, lr2 = (S * 0.22) ** 2, lit = ptr.light > 0.01 ? ptr.light : 0;
    const far = lr2 * 9; // beyond three radii the cursor's light adds nothing
    for (let j = 0, k = 0; j < rows; j++) {
      const dy = (j + 0.5) * ch - ly, dy2 = dy * dy, litRow = lit > 0 && dy2 < far;
      for (let i = 0; i < cols; i++, k++) {
        const v = trail[k];
        let b, c;
        if (v >= 0.05) {
          b = Math.round(clamp(v * (1 - 0.8 * avoid[k]), 0, 1) * (GL - 1));
          c = clamp(Math.round(v * 9.4), 1, 9);
        } else {
          let f = fogCell[k], boost = 0;
          if (f < 0) continue;
          if (litRow) { const dx = (i + 0.5) * cw - lx, d2 = dx * dx + dy2; if (d2 < far) boost = lit * Math.exp(-d2 / lr2); }
          f = Math.min(1, f + boost * 0.35);
          if (f < 0.1 || fogHash[k] > f * 1.4) continue;
          b = GL + Math.round(clamp((0.15 + 0.6 * f + boost * 0.5) * (1 - 0.8 * avoid[k]), 0, 1) * (FL - 1));
          c = f > 0.62 ? 10 : f > 0.36 ? 3 : 1;
        }
        opB[n] = b; opK[n] = k; opC[n] = c; n++;
      }
    }
    return n;
  }

  /** fillText, colour by colour: the way without WebGL. */
  function drawText(targetCtx, pal, n) {
    pal.css ||= []; // spelled out as they come up
    counts.fill(0);
    for (let m = 0; m < n; m++) counts[opB[m]]++;
    let acc = 0;
    for (let b = 0; b < COLOURS; b++) { starts[b] = acc; acc += counts[b]; }
    for (let m = 0; m < n; m++) order[starts[opB[m]]++] = m;
    for (let b = 0, m = 0; b < COLOURS; b++) {
      const cnt = counts[b];
      for (let e = 0, was = -1; e < cnt; e++, m++) {
        const o = order[m], k = opK[o], s = shade[k] >> 3; // the vignette in 32 steps
        if (s !== was) { was = s; targetCtx.fillStyle = pal.css[b * 32 + s] ||= rgba(tint(pal.cssN[b], pal, s / 31), pal.cssN[b][3]); }
        targetCtx.fillText(CHARS[opC[o]], ((k % cols) + 0.5) * cw, (((k / cols) | 0) + 0.5) * ch);
      }
    }
  }

  /** All of them at once on the GPU. False if that is not to be had. */
  function drawLayer(targetCtx, pal, n) {
    if (!layer || !layerFor) return false;
    const c = layer.draw(n, opK, opC, opB, pal.cssN, shade, pal.edge);
    if (!c) return false;
    const t0 = performance.now();
    targetCtx.drawImage(c, 0, 0);
    // Taking the layer over is instant between two GPU canvases. If the 2D canvas is not one, every
    // frame waits for a copy: after thirty such in a row, give the layer up for good.
    layerSlow = performance.now() - t0 > 3 ? layerSlow + 1 : 0;
    if (layerSlow >= 30) { layer.free(); layer = false; }
    return true;
  }

  /** The mist's own small picture, in a palette's colour: rows [from, to), and the few beside them that
   *  smoothing reads, which may still have another palette's. With lightning, the sky lit up behind it:
   *  brightest at the horizon. */
  function paintMist(pal, from = 0, to = grows, light = 0) {
    from = Math.max(0, from - 3); to = Math.min(grows, to + 3);
    const d = fogImg.data, c = pal.mist, above = pal.mistAbove; // how much of it lies behind the crest, not on the earth
    const E = pal.edge, F = pal.flashC;
    for (let gj = from; gj < to; gj++) {
      const a = c[3] * (1 - above * hillFade[gj]), y = gj * 2 * ch;
      const lit = light && y < horizon + ch ? light * lerp(0.08, 0.42, Math.min(1, y / horizon)) : 0;
      for (let gi = 0; gi < gcols; gi++) {
        const q = gj * gcols + gi, o = q * 4, e = shadeGrid[q] * E[3], m = a * mistGrid[q];
        const sum = m + lit * (1 - m), w = lit ? m / sum : 1; // mist over lightning
        for (let n = 0; n < 3; n++) { const v = lit ? c[n] * w + F[n] * (1 - w) : c[n]; d[o + n] = v + (E[n] - v) * e; }
        d[o + 3] = 255 * sum;
      }
    }
    fctx.putImageData(fogImg, 0, 0, 0, from, gcols, to - from);
    return smoothUp(fogC, fogU, fuctx);
  }

  /** One band of the kept backdrop: sky, graves and mist. */
  function paintBand(pal, b) {
    const { from, to, y, h } = bands[b], x = backs[pal.key][b];
    if (!x) return;
    const mist = paintMist(pal, from, to);
    x.setTransform(1, 0, 0, 1, 0, -y);
    x.drawImage(cache(pal).bg, 0, y, canvas.width, h, 0, y, canvas.width, h);
    drawMist(x, mist);
    if (fronts[pal.key]?.[b]) fronts[pal.key][b].old = true;
  }
  /** Lay the outline over the ghosts again: in each band, from the first to the last ghost that is
   *  behind some of it. During a switch, with as much of the other theme's backdrop in it as the
   *  scene has: `k` of `to`. Two outlines one over the other would leave the old one's rim. */
  function drawFront(targetCtx, pal, to, k) {
    const kept = fronts[pal.key] ||= [], tw = TILE_X * cw * dpr, th = TILE_Y * ch * dpr;
    bands.forEach(({ y, h }, b) => {
      if (h < 1) return;
      let i0 = tileCols, i1 = -1;
      for (let j = Math.floor(y / th), j1 = Math.min(tileRows, Math.ceil((y + h) / th)); j < j1; j++) for (let i = 0; i < tileCols; i++) {
        if (tiles[j * tileCols + i] && groundTile[j * tileCols + i]) { if (i < i0) i0 = i; if (i > i1) i1 = i; }
      }
      if (i1 < 0) return;
      const f = kept[b] ||= newFront(h);
      if (f.old || i0 < f.i0 || i1 > f.i1) { // cut afresh, as wide as is wanted now and a tile more
        f.old = false; f.i0 = i0 - 1; f.i1 = i1 + 1;
        const x = Math.max(0, Math.round(f.i0 * tw)), w = Math.min(canvas.width, Math.round((f.i1 + 1) * tw)) - x;
        f.x.clearRect(x, 0, w, h);
        f.x.globalCompositeOperation = "source-over"; f.x.drawImage(outline, x, y, w, h, x, 0, w, h);
        f.x.globalCompositeOperation = "source-atop"; f.x.drawImage(backs[pal.key][b].canvas, x, 0, w, h, x, 0, w, h);
      }
      const x = Math.round(i0 * tw), w = Math.min(canvas.width, Math.round((i1 + 1) * tw)) - x;
      let from = f.x;
      if (to) {
        from = ((fronts.mix ||= [])[b] ||= newFront(h)).x;
        from.globalAlpha = 1; from.globalCompositeOperation = "source-over";
        from.clearRect(x, 0, w, h); from.drawImage(f.x.canvas, x, 0, w, h, x, 0, w, h);
        from.globalAlpha = k; from.globalCompositeOperation = "source-atop";
        from.drawImage(backs[to.key][b].canvas, x, 0, w, h, x, 0, w, h);
      }
      targetCtx.drawImage(from.canvas, x, 0, w, h, x, y, w, h);
    });
  }
  function newFront(h) {
    const c = document.createElement("canvas"); c.width = canvas.width; c.height = h;
    return { x: c.getContext("2d"), old: true };
  }
  /** Lay a theme's kept backdrop down, painting it first if there is none. */
  function drawBack(targetCtx, pal) {
    keepBack(pal);
    backs[pal.key].forEach((x, b) => { if (x) targetCtx.drawImage(x.canvas, 0, bands[b].y); });
  }
  function keepBack(pal) {
    if (backs[pal.key]) return;
    backs[pal.key] = bands.map(({ h }) => {
      if (h < 1) return null;
      const c = document.createElement("canvas"); c.width = canvas.width; c.height = h;
      return c.getContext("2d", { alpha: false });
    });
    for (let b = 0; b < BANDS; b++) paintBand(pal, b);
  }
  function dropBacks(but) {
    for (const key in backs) if (key !== but) { for (const x of backs[key]) if (x) x.canvas.width = x.canvas.height = 0; delete backs[key]; }
    if (cut && (!but || !(flash > 0))) { cut.canvas.width = cut.canvas.height = 0; cut = null; }
    for (const key in fronts) if (key !== but) { fronts[key].forEach(({ x }) => { x.canvas.width = x.canvas.height = 0; }); delete fronts[key]; }
  }
  function drawMist(x, mist) {
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = "low";
    x.drawImage(mist, -cw * dpr, -ch * dpr, gcols * 2 * cw * dpr, grows * 2 * ch * dpr);
  }

  /** The eyes and mouths once more, as soft hollows of their own shape. Cut from the characters alone
   *  they are only as sharp as a cell is wide, and a small ghost's run into one another. */
  function drawHollows(targetCtx, pal) {
    if (!hollows.length) return;
    const kept = pal === mixPal ? [] : softs[pal.key] ||= [];
    for (const f of hollows) {
      const a = f.o * (1 - 0.8 * avoid[f.k]) * lerp(pal.hollow, 0.95, f.small);
      if (a < 0.03) continue;
      const s = shade[f.k] >> 3; // the vignette in 32 steps
      if (!kept[s]) {
        const c = tint(pal.socket, pal, s / 31), soft = kept[s] = targetCtx.createRadialGradient(0, 0, 0.35, 0, 0, 1);
        soft.addColorStop(0, rgba(c)); soft.addColorStop(0.6, rgba(c, 0.8)); soft.addColorStop(1, rgba(c, 0));
      }
      const ca = Math.cos(f.a) * dpr, sa = Math.sin(f.a) * dpr;
      targetCtx.setTransform(ca * f.w, sa * f.w, -sa * f.h, ca * f.h, f.x * dpr, f.y * dpr);
      targetCtx.globalAlpha = a; targetCtx.fillStyle = kept[s];
      targetCtx.fillRect(-1, -1, 2, 2);
    }
    targetCtx.globalAlpha = 1;
  }
  const softs = {}; // the hollow's gradient per theme and step of the vignette, one unit in radius

  /** One frame. Layers go down in device pixels; from the characters on, in CSS pixels. */
  function paintTheme(targetCtx, pal, t) {
    const mixing = pal === mixPal, k = mixing ? pal.k : 1;
    const lightning = flash > 0 && pal === THEMES.dark;
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    targetCtx.globalAlpha = 1;
    targetCtx.globalCompositeOperation = "source-over";
    if (rec || lightning) {
      targetCtx.drawImage(cache(pal).bg, 0, 0);
      drawMist(targetCtx, paintMist(pal, 0, grows, lightning ? flashLight() : 0)); // fog banks rolling low over the graves
      cut ||= newFront(canvas.height).x;
      if (lightning) { cut.globalCompositeOperation = "source-over"; drawBack(cut, pal); } // as it is unlit: the light comes from behind
      else { cut.globalCompositeOperation = "copy"; cut.drawImage(targetCtx.canvas, 0, 0); }
      cut.globalCompositeOperation = "destination-in"; cut.drawImage(outline, 0, 0);
      if (lightning) targetCtx.drawImage(cut.canvas, 0, 0);
    } else if (mixing) { // one theme's backdrop fading in over the other's
      drawBack(targetCtx, pal.from);
      targetCtx.globalAlpha = k; drawBack(targetCtx, pal.to); targetCtx.globalAlpha = 1;
    } else drawBack(targetCtx, pal);
    // soft light that follows each wraith's exact shape
    if (rects.length) {
      const gd = glowImg.data, gl = pal.glow, E = pal.edge, strength = 255 * pal.glowA;
      for (let k = 0, o = 0, n = trail.length; k < n; k++, o += 4) {
        const v = trail[k] > 0.02 ? trail[k] * (1 - 0.88 * avoid[k]) * (1 - 0.65 * hole[k]) : 0;
        if (v > 0.02) { const e = (shade[k] / 255) * E[3]; gd[o] = gl[0] + (E[0] - gl[0]) * e; gd[o + 1] = gl[1] + (E[1] - gl[1]) * e; gd[o + 2] = gl[2] + (E[2] - gl[2]) * e; gd[o + 3] = Math.min(255, v * strength); } else gd[o + 3] = 0;
      }
      gctx.putImageData(glowImg, 0, 0);
      smoothUp(glowC, glowU, guctx, glowClip);
      if (mixing && pal.from.blend !== pal.to.blend) { // each theme lights its ghosts its own way: fade one into the other
        drawGlow(targetCtx, pal.from.blend, 1 - k);
        drawGlow(targetCtx, pal.to.blend, k);
      } else drawGlow(targetCtx, mixing ? pal.to.blend : pal.blend, 1);
    }

    const count = collectGlyphs(), drawn = drawLayer(targetCtx, pal, count);
    targetCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    targetCtx.font = font();
    targetCtx.textAlign = "center";
    targetCtx.textBaseline = "middle";
    if (!drawn) drawText(targetCtx, pal, count);
    targetCtx.save();
    drawHollows(targetCtx, pal);
    targetCtx.setTransform(1, 0, 0, 1, 0, 0);
    if (rec || lightning) targetCtx.drawImage(cut.canvas, 0, 0);
    else if (mixing) drawFront(targetCtx, pal.from, pal.to, k);
    else drawFront(targetCtx, pal);
    targetCtx.restore();

    if (whisper) {
      const age = t - whisper.t0, i = Math.max(0, Math.min(Math.floor(cols * whisper.u), cols - 2 * whisper.text.length)), j = Math.floor(rows * whisper.v);
      for (let n = 0; n < whisper.text.length; n++) {
        const a = smoothstep(0, 1.2, age - n * 0.09) * (1 - smoothstep(4.2, 6.8, age)) * (0.75 + 0.25 * Math.sin(t * 3 + n));
        const k = j * cols + i + n * 2;
        if (a <= 0.02 || whisper.text[n] === " " || trail[k] > 0.1) continue;
        targetCtx.fillStyle = rgba(tint(pal.whisper, pal, shade[k] / 255), 0.42 * a * (1 - 0.8 * (avoid[k] || 0)));
        targetCtx.fillText(whisper.text[n], (i + n * 2 + 0.5) * cw, (j + 0.5) * ch + Math.sin(t * 1.3 + n * 0.7) * 1.5);
      }
    }
    for (const rp of ripples) {
      const age = t - rp.t0, rad = 14 + age * 90, a = 1 - age / 2.6;
      if (a <= 0) continue;
      const i0 = Math.max(0, Math.floor((rp.x - rad - cw) / cw)), i1 = Math.min(cols - 1, Math.floor((rp.x + rad + cw) / cw));
      const j0 = Math.max(0, Math.floor((rp.y - rad - ch) / ch)), j1 = Math.min(rows - 1, Math.floor((rp.y + rad + ch) / ch));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const dx = (i + 0.5) * cw - rp.x, dy = (j + 0.5) * ch - rp.y, d = Math.hypot(dx, dy);
        if (Math.abs(d - rad) >= ch * 0.55) continue;
        targetCtx.fillStyle = rgba(tint(pal.ripple, pal, shade[j * cols + i] / 255), a * 0.6);
        targetCtx.fillText(lineGlyph(-dy, dx), (i + 0.5) * cw, (j + 0.5) * ch);
      }
    }

    if (rec) { targetCtx.setTransform(1, 0, 0, 1, 0, 0); targetCtx.drawImage(cache(pal).vg, 0, 0); }
  }

  /** Lightning: two quick pulses, then a long, soft fade. */
  const flashLight = () => (flash > 0.86 ? (flash - 0.86) / 0.14 : flash > 0.72 ? 0.25 : flash > 0.62 ? (flash - 0.62) * 6 : flash * 0.55);

  /** Where the enlarged glow is wanted: its rectangles and a cell round them, which the next step also reads. */
  function glowClip(x) {
    const w = TILE_X * UP, h = TILE_Y * UP;
    for (let e = 0; e < tileRects.length; e += 4) x.rect(tileRects[e] * w - UP, tileRects[e + 1] * h - UP, tileRects[e + 2] * w + 2 * UP, tileRects[e + 3] * h + 2 * UP);
  }

  /** Lay the glow over the page, only where there is any: stretching it over all of it is most of a
   *  frame's work where the page is drawn without a GPU. */
  function drawGlow(targetCtx, blend, alpha) {
    for (let e = 0; e < rects.length; e += 4) {
      targetCtx.save();
      targetCtx.beginPath(); targetCtx.rect(rects[e], rects[e + 1], rects[e + 2], rects[e + 3]); targetCtx.clip();
      targetCtx.imageSmoothingEnabled = true; targetCtx.imageSmoothingQuality = "low";
      targetCtx.globalCompositeOperation = blend; targetCtx.globalAlpha = alpha;
      targetCtx.drawImage(glowU, -cw * 0.5 * dpr, -ch * 0.5 * dpr, (cols + 1) * cw * dpr, (rows + 1) * ch * dpr);
      targetCtx.restore();
    }
  }

  // a theme change in progress: { from, to, start (how far along it began, 0..1), t0, dur (ms), done, settled }
  let fade = null;
  const fadedTo = (f) => lerp(f.start, 1, easeInOutSine(clamp((performance.now() - f.t0) / f.dur, 0, 1)));
  function themeAt() {
    if (embed) return P.embed;
    if (!fade) return P;
    if (performance.now() - fade.t0 >= fade.dur) { const f = fade; fade = null; f.done(); return P; }
    return blendThemes(fade.from, fade.to, fadedTo(fade));
  }
  function drawScene(t) {
    if (dead || !dens) return;
    paintTheme(ctx, themeAt(), t);
    if (!fade) dropBacks(P.key);
  }
  /** Switch theme; with a duration the scene blends from the old palette to the new one, frame by
   *  frame, while everything keeps moving. Resolves once the new theme is fully in. */
  function changeTheme(light, o = {}) {
    const to = THEMES[light ? "light" : "dark"], midway = fade;
    let dur = reducedMotion.matches || embed || !dens || dead ? 0 : o.duration || 0, from = P, start = 0;
    if (midway && midway.to === to && dur) return midway.settled; // on its way there already
    if (midway) {
      const k = fadedTo(midway);
      fade = null; midway.done();
      // turn round from where it has got to, in as much less time as there is less to undo: what CSS does
      if (to === midway.from) { from = midway.to; start = 1 - k; dur *= k; }
    } else if (from === to) return Promise.resolve(); // nothing to change
    P = to;
    if (!dur) { if (dens) drawScene(time); return Promise.resolve(); }
    keepBack(to); // ready before the first blended frame
    let done;
    const settled = new Promise((r) => { done = r; });
    const f = fade = { from, to, start, t0: performance.now(), dur, done, settled };
    setTimeout(() => { if (fade === f) drawScene(time); }, dur + 120); // a hidden tab still settles
    return settled;
  }

  /** Mark the cells under a box (canvas pixels) as dimmed, feathering 2 cells round the edge. */
  function dimCells(r, padX, padY) {
    const f = 2;
    const i0 = Math.max(0, Math.floor((r.left - padX) / cw) - f), i1 = Math.min(cols - 1, Math.floor((r.right + padX) / cw) + f);
    const j0 = Math.max(0, Math.floor((r.top - padY) / ch) - f), j1 = Math.min(rows - 1, Math.floor((r.bottom + padY) / ch) + f);
    const ci0 = Math.floor((r.left - padX) / cw), ci1 = Math.floor((r.right + padX) / cw);
    const cj0 = Math.floor((r.top - padY) / ch), cj1 = Math.floor((r.bottom + padY) / ch);
    for (let j = j0; j <= j1; j++) {
      const dy = j < cj0 ? cj0 - j : j > cj1 ? j - cj1 : 0;
      for (let i = i0; i <= i1; i++) {
        const dx = i < ci0 ? ci0 - i : i > ci1 ? i - ci1 : 0;
        const w = 1 - Math.hypot(dx, dy) / (f + 1);
        if (w > avoid[j * cols + i]) avoid[j * cols + i] = w;
      }
    }
  }

  /**
   * Read the page: [data-sky-avoid] boxes the ghosts steer clear of (and fade
   * under), [data-sky-dim] text they may cross but fade beneath, line by line, so
   * the empty space beside a short line stays clear. Boxes are taken relative to
   * the canvas, which need not sit at the window's corner.
   */
  function measure() {
    if (!avoid) return;
    avoid.fill(0);
    avoidRects = [];
    const o = canvas.getBoundingClientRect();
    const local = (r) => ({ left: r.left - o.left, right: r.right - o.left, top: r.top - o.top, bottom: r.bottom - o.top, width: r.width, height: r.height });
    const range = document.createRange();
    for (const el of document.querySelectorAll("[data-sky-dim]")) {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let t; (t = walk.nextNode());) {
        if (!t.nodeValue.trim()) continue;
        range.selectNodeContents(t);
        for (const rr of range.getClientRects()) if (rr.width > 1 && rr.height > 1) dimCells(local(rr), 6, 3);
      }
    }
    // Avoid and dim by the text actually on screen, line by line: an element's own box can be far
    // wider than its words (a full-width nav), and a hidden view still has a box.
    for (const el of document.querySelectorAll("[data-sky-avoid]")) {
      if (el.closest(".view:not([data-active])")) continue;
      let l = Infinity, t0 = Infinity, rt = -Infinity, bt = -Infinity;
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let t; (t = walk.nextNode());) {
        if (!t.nodeValue.trim()) continue;
        range.selectNodeContents(t);
        for (const rr of range.getClientRects()) {
          if (rr.width <= 1 || rr.height <= 1) continue;
          const r = local(rr);
          dimCells(r, 8, 4);
          l = Math.min(l, r.left); t0 = Math.min(t0, r.top); rt = Math.max(rt, r.right); bt = Math.max(bt, r.bottom);
        }
      }
      if (rt > l) avoidRects.push({ left: l, right: rt, top: t0, bottom: bt, width: rt - l, height: bt - t0 });
    }
  }

  // --------------------------------------------------------------- record mode

  if (rec) {
    canvas.style.width = rec.width + "px";
    canvas.style.height = rec.height + "px";
    layout(rec.width, rec.height, rec.scale || 1);
    const dt = 1 / rec.fps;
    const advance = (i) => {
      const t = (((i % rec.frames) + rec.frames) % rec.frames) / rec.fps;
      ghosts.forEach((g, n) => poseLoop(g, n, t));
      computeFog(t);
      updateGhosts(t, dt);
      return t;
    };
    for (let i = -Math.max(rec.frames, 30); i < 0; i++) advance(i); // once round first: the bodies and afterimages of frame 0 follow from the last frame's
    return {
      frame(i) { const t = advance(i); drawScene(t); return canvas.toDataURL("image/png"); },
      setTheme(light) { P = THEMES[light ? "light" : "dark"]; },
    };
  }

  // --------------------------------------------------------------- live

  // Laid out to the canvas's own box, and again whenever that box changes size --
  // the window resizing, or the page around an embedded canvas reflowing.
  let sized = "";
  const resize = () => {
    // opts.maxDpr: a number, or a function read on each resize (say 1 on a phone)
    const cap = typeof opts.maxDpr === "function" ? opts.maxDpr() : opts.maxDpr ?? 2;
    const w = canvas.clientWidth, h = canvas.clientHeight, r = Math.min(cap, devicePixelRatio || 1);
    if (w < 1 || h < 1 || `${w}x${h}@${r}` === sized) return;
    const first = !sized;
    sized = `${w}x${h}@${r}`;
    layout(w, h, r);
    if (first) return; // the loop is about to draw it
    rollFog(time, 0); updateGhosts(time, 0); drawScene(time); // a resized canvas is empty: fill it now, not at the next frame due
  };
  resize();
  let resizeTimer = 0;
  const onResize = () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(resize, 80); };
  const boxObserver = typeof ResizeObserver === "function" ? new ResizeObserver(onResize) : null;
  if (boxObserver) boxObserver.observe(canvas);
  addEventListener("resize", onResize); // devicePixelRatio changes (zoom) do not resize the box
  // The kept layers and the glyphs are drawn with the page's font: again, whenever that arrives.
  const newFont = () => { fontCame++; refresh(); };
  const onFont = (e) => { faces = document.fonts.size; if (!e.fontfaces || e.fontfaces.some((f) => /Geist Mono/.test(f.family))) newFont(); };
  if (document.fonts) document.fonts.addEventListener("loadingdone", onFont);
  // No event tells of a face that was loaded before it was added to the page: look now and then.
  let faces = document.fonts ? document.fonts.size : 0, facesAt = 0;
  function lookForFont(now) {
    if (!document.fonts || now - facesAt < 1000) return;
    facesAt = now;
    if (document.fonts.size === faces) return;
    faces = document.fonts.size;
    if ([...document.fonts].some((f) => f.status === "loaded" && /Geist Mono/.test(f.family))) newFont();
  }
  const onRestored = () => { noiseTile = outline = null; refresh(); }; // the GPU lost what it held, the kept layers with it
  canvas.addEventListener("contextrestored", onRestored);

  // Out of sight -- scrolled away, or display:none -- it neither steps nor draws.
  let inView = true;
  const sight = typeof IntersectionObserver === "function"
    ? new IntersectionObserver(([e]) => { inView = e.isIntersecting; if (inView) measure(); })
    : null;
  if (sight) sight.observe(canvas);

  /** A pointer event's position in the canvas's own pixels. */
  const at = (e) => { const o = canvas.getBoundingClientRect(); return { x: e.clientX - o.left, y: e.clientY - o.top }; };
  const onMove = (e) => {
    const p = at(e);
    ptr.x = p.x; ptr.y = p.y;
    // a hand resting on the mouse jitters; only a real move resets the stillness
    if (Math.hypot(p.x - (ptr.rx ?? -1e5), p.y - (ptr.ry ?? -1e5)) > 72) { ptr.rx = p.x; ptr.ry = p.y; ptr.lastMove = time; }
  };
  const onLeave = () => { ptr.x = ptr.y = -1e5; };
  const onDown = (e) => {
    if (e.target.closest && e.target.closest("a, button, input, textarea, [data-sky-ignore]")) return;
    if (String(getSelection && getSelection())) return;
    const p = at(e);
    if (p.x < 0 || p.y < 0 || p.x > W || p.y > H) return; // a click outside the canvas
    ripples.push({ x: p.x, y: p.y, t0: time });
    for (const g of ghosts) {
      const dx = g.x - p.x, dy = g.y - p.y, d = Math.hypot(dx, dy) || 1;
      if (d < S * 1.1) { g.listen = 1.4; g.lsx = p.x; g.lsy = p.y; } // every one in earshot turns to it
      const reach = S * (0.3 + 0.45 * g.shy); // the timid take fright from further off
      if (d > reach) {
        if (g.cur > 0.5 && g.K.face && !g.K.passer && CALM.has(g.mood) && d < S * 1.1) { // the curious come to see
          g.mood = "investigate"; g.moodT = 6; g.invX = p.x + (dx / d) * radius(g) * 2; g.invY = p.y - radius(g);
        }
        continue;
      }
      const k = 1 - d / reach;
      g.startle = Math.max(g.startle, 0.5 + 0.5 * k);
      g.scatter = Math.max(g.scatter || 0, k); // they all but vanish, then drift back
      g.vx += (dx / d) * 260 * k; g.vy += (dy / d) * 200 * k;
      g.hd = Math.atan2(dy, dx);
      g.flick = 0.5;
    }
  };
  addEventListener("pointermove", onMove, { passive: true });
  document.addEventListener("pointerleave", onLeave);
  addEventListener("pointerdown", onDown);

  let lastNow = performance.now();
  const frameTimes = [];
  function advance(dt, draw = true) {
    if (!dens) return; // not laid out yet (the canvas has no size)
    time += dt;
    step(dt);
    rollFog(time, dt);
    updateGhosts(time, dt);
    if (draw) drawScene(time);
  }
  function frame(now) {
    // rAF timestamps can land just before the last one; never step backwards
    const dt = clamp((now - lastNow) / 1000, 0, 0.05) * (reducedMotion.matches ? 0.2 : 1);
    lastNow = now;
    const t0 = performance.now();
    advance(dt);
    frameTimes.push(performance.now() - t0);
    if (frameTimes.length > 120) frameTimes.shift();
  }
  // opts.fps caps the frames drawn a second: one that comes too soon after the last drawn is
  // skipped, its time carried into the next step. 2 ms of slack keeps a 60 Hz display at an even 30.
  let drawnAt = 0;
  let raf = 0;
  function tick(now) {
    raf = requestAnimationFrame(tick);
    if (!inView) { lastNow = now; return; } // and no catching up on return
    if (opts.fps > 0 && now - drawnAt < 1000 / opts.fps - 2) return;
    drawnAt = now;
    lookForFont(now);
    frame(now);
  }
  // Loading is split in three, so none of it holds the page for long: the layout above, the static
  // layers, and the first frame.
  setTimeout(() => { if (dead) return; if (dens) cache(P); raf = requestAnimationFrame(tick); });

  return {
    /** Testing: run the live simulation for `sec` seconds at once (also when the tab is hidden). */
    simulate(sec, dt = 1 / 60) { for (let t = 0; t < sec; t += dt) advance(dt, false); drawScene(time); },
    debug() { return ghosts.map((g) => ({ k: g.kind, x: g.x | 0, y: g.y | 0, mood: g.mood || "wander", vis: +g.vis.toFixed(2), scared: g.startle > 0.3,
      eyes: g.eyes || null, // where the two are, in canvas pixels
      bend: g.spine ? Math.atan2(g.spine[0][0] - g.spine[3][0], g.spine[3][1] - g.spine[0][1]) - g.tilt : undefined })); }, // how far the shoulders swing from the head's axis
    measure,
    /** Draw right now, so a view transition captures the new theme. */
    redraw() { drawScene(time); },
    /** setTheme(light, { duration }) → Promise: with a duration (ms) the scene itself blends to the new
     *  palette (ease-in-out sine; CSS cubic-bezier(.37, 0, .63, 1)) while the ghosts keep moving. */
    setTheme: changeTheme,
    /** Paint a theme's static layers now (if the idle prewarm has not yet), so switching never stalls. */
    warm(light) { if (dens && !dead) cache(THEMES[light ? "light" : "dark"]); },
    /** Stop for good: the loop, a theme switch under way, the observers and every listener; and give
     *  back the memory of the kept layers. */
    destroy() {
      if (dead) return;
      dead = true;
      if (fade) { const f = fade; fade = null; f.done(); }
      for (const c of Object.values(caches)) c.bg.width = c.bg.height = 0;
      if (outline) outline.width = outline.height = 0;
      caches = {}; dropBacks();
      if (layer) layer.free();
      layer = false;
      if (document.fonts) document.fonts.removeEventListener("loadingdone", onFont);
      canvas.removeEventListener("contextrestored", onRestored);
      cancelAnimationFrame(raf);
      clearTimeout(resizeTimer);
      boxObserver?.disconnect();
      sight?.disconnect();
      removeEventListener("resize", onResize);
      removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
      removeEventListener("pointerdown", onDown);
    },
    /** Our own time per frame in ms over the last 120, and what draws the characters. */
    stats() { const a = [...frameTimes].sort((x, y) => x - y); return { median: a[a.length >> 1], p95: a[Math.floor(a.length * 0.95)], renderer: layer && layerFor && layer.ready ? "webgl" : "2d" }; },
  };
}
