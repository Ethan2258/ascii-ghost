// Smoke test in a real browser: node tools/smoke.mjs [url]
// Serve the repository first (python -m http.server 8899). Needs playwright-core and a
// Chromium; CHROME=/path/to/chrome picks the binary (CI uses the runner's Google Chrome).
//
// Checks the live page (draws from its worker, no console errors, theme switch, the ground below, the
// lines that tell what the ghosts are doing; and on the page's own thread when the worker cannot
// start), the embedding API that other pages vendor (mount with fps / maxDpr / leftTree, destroy), that
// the graves stand in front of the ghosts and small faces stay readable, and that the record mode
// stays a deterministic loop.
import { chromium } from "playwright-core";

const url = process.argv[2] || "http://127.0.0.1:8899/";
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
// The tests import the same addresses as the page. Without its ?v= a cache in front of the live site
// may hand out a file from the day before.
const version = /src\/main\.js(\?v=\w+)?/.exec(await (await fetch(url)).text())?.[1] ?? "";
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

/** `files`: requests to hold back for `delay` ms, or to refuse when there is no delay. */
async function open(path, viewport, deviceScaleFactor = 1, files = null, delay = 0) {
  const page = await browser.newPage({ viewport, deviceScaleFactor });
  if (files) await page.route(files, (route) => (delay ? setTimeout(() => route.continue().catch(() => {}), delay) : route.abort()));
  await page.addInitScript((v) => { window.version = v; }, version);
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(new URL(path, url).href);
  return { page, errors };
}

/** Share of canvas pixels that differ from the top-left one: 0 means nothing was drawn. Read from
 *  a copy, since a canvas handed to a worker has no context here. */
const inked = (page, selector) => page.evaluate((sel) => {
  const c = document.querySelector(sel);
  const copy = new OffscreenCanvas(c.width, c.height).getContext("2d");
  copy.drawImage(c, 0, 0);
  const d = copy.getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2]) n++;
  return n / (d.length / 4);
}, selector);

/** Whether the scene in the worker draws with Geist Mono: its own font string must give the same
 *  glyphs as one the worker has never used. (The font counting as loaded does not prove it.) */
const usesFont = (worker) => worker.evaluate(async () => {
  const P = OffscreenCanvasRenderingContext2D.prototype, fillText = P.fillText;
  let used = "";
  P.fillText = function (...a) { used = this.font; return fillText.apply(this, a); };
  await new Promise((r) => setTimeout(r, 300));
  P.fillText = fillText;
  const draw = (font) => {
    const ctx = new OffscreenCanvas(300, 30).getContext("2d");
    ctx.font = font;
    [..."%#=:.@$&*+abcXYZ"].forEach((g, i) => ctx.fillText(g, i * 12 + 4, 20));
    return ctx.getImageData(0, 0, 300, 30).data.join();
  };
  return used !== "" && draw(used) === draw(used.replace(/ui-monospace.*/, "serif"));
});

/** Count in the worker the frames whose glyphs came from WebGL, and those that took over 3 ms to take
 *  over. The scene gives WebGL up for good after thirty such in a row (drawLayer), which a machine
 *  without a GPU can reach at any moment: so count from the start, rather than look at the right time. */
const countGlFrames = (worker) => worker.evaluate(() => {
  const P = OffscreenCanvasRenderingContext2D.prototype, { drawImage } = P;
  self.gl = { frames: 0, slow: 0 };
  P.drawImage = function (source, ...at) {
    const t0 = performance.now();
    drawImage.call(this, source, ...at);
    const ms = performance.now() - t0;
    if (at.length === 2 && source instanceof OffscreenCanvas && source.getContext("webgl2")) { self.gl.frames++; if (ms > 3) self.gl.slow++; }
  };
});

try {
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const at = `${viewport.width}px`;
    const { page, errors } = await open("./", viewport, 1, "**/*.woff2", 400); // the font comes late
    await page.waitForFunction(() => window.ghostRealm?.thread !== "starting" && document.fonts.status === "loaded");
    const [worker] = page.workers();
    if (worker) await countGlFrames(worker);
    await page.waitForTimeout(1200);
    check((await inked(page, "#sky")) > 0.02, `${at}: the scene is drawn`);
    const thread = await page.evaluate(() => window.ghostRealm.thread);
    check(thread === "worker", `${at}: it runs in the worker (${thread})`);
    check(thread === "worker" && (await usesFont(worker)), `${at}: its glyphs are Geist Mono`);

    const before = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.click(".light");
    await page.waitForTimeout(700);
    const after = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      checked: document.querySelector(".light").getAttribute("aria-checked"),
    }));
    check(after.theme !== before && after.checked === String(after.theme === "light"), `${at}: theme switch ${before} -> ${after.theme}`);

    // The worker must have the glyph layer wherever a page of its own would (with a GPU, in Chromium).
    const gpu = await page.evaluate(async () => !!(await import("./src/glyphs.js" + window.version)).glyphLayer());
    for (let i = 0; gpu && worker && i < 80 && !(await worker.evaluate(() => self.gl.frames)); i++) await page.waitForTimeout(100);

    // #/projects is the ground below: everything in it drawn, and nothing in the way of the words.
    await page.click('a[href="#/projects"]');
    await page.waitForFunction(() => document.querySelector(".dirt").textContent.length > 1000, null, { timeout: 5000 }).catch(() => {});
    await page.waitForFunction(() => Math.abs(document.querySelector(".soil").getBoundingClientRect().top) < 4, null, { timeout: 5000 }).catch(() => {}); // it scrolls there smoothly
    const below = await page.evaluate(() => ({
      top: document.querySelector(".soil").getBoundingClientRect().top,
      blank: [...document.querySelectorAll("[data-find]")].filter((el) => !el.textContent.trim()).map((el) => el.dataset.find),
      wide: document.documentElement.scrollWidth > innerWidth,
    }));
    check(Math.abs(below.top) < 4 && !below.blank.length && !below.wide, `${at}: #/projects goes below ground (${JSON.stringify(below)})`);
    await page.click('.deep a[href="#/"]');
    await page.waitForFunction(() => scrollY === 0, null, { timeout: 5000 }).catch(() => {});
    check((await page.evaluate(() => scrollY)) === 0, `${at}: and back up`);

    const stats = await page.evaluate(() => window.ghostRealm.stats());
    const gl = worker ? await worker.evaluate(() => self.gl) : { frames: 0, slow: 0 };
    check(gpu === gl.frames > 0, `${at}: the worker draws glyphs with ${gpu ? "webgl" : "2d"} (${gl.frames} frames by webgl)`);
    check(stats.renderer === (gpu ? "webgl" : "2d") || gl.slow >= 20, `${at}: and keeps to that, unless it is slow (${stats.renderer}, ${gl.slow} slow frames)`);
    check(Number.isFinite(stats.median), `${at}: frames are being stepped (median ${stats.median?.toFixed(2)} ms)`);
    check(errors.length === 0, `${at}: no console errors${errors.length ? ": " + errors.join(" | ") : ""}`);
    await page.close();
  }

  // The worker stops waiting for the font after 3 s. When it does arrive, the scene must take it on.
  {
    const { page } = await open("./", { width: 1280, height: 800 }, 1, "**/*.woff2", 4000);
    await page.waitForFunction(() => window.ghostRealm?.thread === "worker" && document.fonts.status === "loaded");
    await page.waitForTimeout(1500);
    const [late] = await Promise.all([usesFont(page.workers()[0]), page.setViewportSize({ width: 1270, height: 800 })]); // draws the kept layers again, in the same font size
    check(late, "the worker: a font that comes after 4 s is still used");
    await page.close();
  }

  // The worker cannot start: the page draws the same scene itself. (The blocked request is the one
  // console error expected here.)
  {
    const { page, errors } = await open("./", { width: 1280, height: 800 }, 1, "**/realm-worker.js*");
    await page.waitForFunction(() => window.ghostRealm?.thread === "page", null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(1200);
    const { thread, median } = await page.evaluate(async () => ({ thread: window.ghostRealm.thread, median: (await window.ghostRealm.stats()).median }));
    check(thread === "page" && Number.isFinite(median) && (await inked(page, "#sky")) > 0.02, `no worker: the scene is drawn on the page (${thread})`);
    const others = errors.filter((e) => !/Failed to load resource/.test(e));
    check(others.length === 0, `no worker: no other console errors${others.length ? ": " + others.join(" | ") : ""}`);
    await page.close();
  }

  // The embedding API, as a page that vendors src/ uses it: a canvas of its own size on a 2x
  // screen, capped at 30 fps and 1x, without the left tree; destroy() must stop it. (The page is
  // opened in record mode only so that its own scene stays out of the way.)
  {
    const { page, errors } = await open("./?record=1,1,1,1", { width: 800, height: 600 }, 2);
    const result = await page.evaluate(async () => {
      const { mount } = await import("./src/scene.js" + window.version);
      const canvas = Object.assign(document.createElement("canvas"), { id: "embed" });
      canvas.style.cssText = "position:fixed;left:40px;top:40px;width:480px;height:270px;display:block";
      document.body.append(canvas);
      const sky = mount(canvas, { theme: "light", leftTree: false, fps: 30, maxDpr: () => 1 });
      await new Promise((r) => setTimeout(r, 1500));
      const size = [canvas.width, canvas.height];
      const stepped = sky.stats().median !== undefined;
      sky.destroy();
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#123456";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await new Promise((r) => setTimeout(r, 300));
      const px = ctx.getImageData(10, 10, 1, 1).data;
      return { size, stepped, stillAfterDestroy: px[0] === 0x12 && px[1] === 0x34 && px[2] === 0x56 };
    });
    check(result.size[0] === 480 && result.size[1] === 270, `embed: maxDpr 1 lays out at 1x (${result.size.join("x")})`);
    check(result.stepped, "embed: the mounted scene runs");
    check(result.stillAfterDestroy, "embed: nothing is drawn after destroy()");
    check(errors.length === 0, `embed: no console errors${errors.length ? ": " + errors.join(" | ") : ""}`);
    await page.close();
  }

  // fps: at 2x every drawn frame sets the 2x transform exactly once, so counting those calls
  // counts frames.
  {
    const { page, errors } = await open("./?record=1,1,1,1", { width: 800, height: 600 }, 2);
    const fps = await page.evaluate(async () => {
      const { mount } = await import("./src/scene.js" + window.version);
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "position:fixed;left:0;top:0;width:320px;height:180px;display:block";
      document.body.append(canvas);
      const ctx = canvas.getContext("2d");
      let draws = 0;
      const setTransform = ctx.setTransform;
      ctx.setTransform = function (...a) { if (a[0] === 2) draws++; return setTransform.apply(this, a); };
      const sky = mount(canvas, { fps: 20 });
      await new Promise((r) => setTimeout(r, 300));
      draws = 0;
      await new Promise((r) => setTimeout(r, 1000));
      sky.destroy();
      return draws;
    });
    check(fps > 0 && fps <= 24, `embed: fps 20 draws at most ~20 frames a second (${fps})`);
    check(errors.length === 0, `embed: no console errors${errors.length ? ": " + errors.join(" | ") : ""}`);
    await page.close();
  }

  // Changing size clears a canvas. With a low fps cap the next drawn frame can be far off, so the
  // scene must repaint at once: no display frame may show the canvas empty.
  {
    const { page, errors } = await open("./?record=1,1,1,1", { width: 800, height: 600 });
    const blank = await page.evaluate(async () => {
      const { mount } = await import("./src/scene.js" + window.version);
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "position:fixed;left:0;top:0;width:320px;height:180px;display:block";
      document.body.append(canvas);
      const sky = mount(canvas, { fps: 2 });
      await new Promise((r) => setTimeout(r, 700));
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      let empty = 0, until = performance.now() + 450;
      canvas.style.width = "400px";
      while (performance.now() < until) {
        await new Promise(requestAnimationFrame);
        await new Promise((r) => setTimeout(r)); // after this frame's own drawing
        if (ctx.getImageData(5, 5, 1, 1).data[3] === 0) empty++;
      }
      const width = canvas.width;
      sky.destroy();
      return { empty, width };
    });
    check(blank.width === 400 && blank.empty === 0, `embed: resizing under an fps cap never shows an empty canvas (${blank.empty} empty frames)`);
    check(errors.length === 0, `embed: no console errors${errors.length ? ": " + errors.join(" | ") : ""}`);
    await page.close();
  }

  // destroy() in the middle of a theme switch: the switch settles and nothing is drawn afterwards.
  {
    const { page, errors } = await open("./?record=1,1,1,1", { width: 800, height: 600 });
    const r = await page.evaluate(async () => {
      const { mount } = await import("./src/scene.js" + window.version);
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "position:fixed;left:0;top:0;width:320px;height:180px;display:block";
      document.body.append(canvas);
      const sky = mount(canvas, { theme: "dark" });
      await new Promise((r) => setTimeout(r, 400));
      let settled = false;
      sky.setTheme(true, { duration: 200 }).then(() => { settled = true; });
      await new Promise((r) => setTimeout(r, 60));
      sky.destroy();
      const ctx = canvas.getContext("2d");
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = "#123456"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await new Promise((r) => setTimeout(r, 600));
      const px = ctx.getImageData(10, 10, 1, 1).data;
      return { settled, still: px[0] === 0x12 && px[1] === 0x34 && px[2] === 0x56 };
    });
    check(r.settled, "embed: destroy() during a theme switch settles its promise");
    check(r.still, "embed: destroy() during a theme switch stops the drawing");
    check(errors.length === 0, `embed: no console errors${errors.length ? ": " + errors.join(" | ") : ""}`);
    await page.close();
  }

  // The first lines tell what the ghosts are doing: in the right words, and as it happens. When the
  // words change, the scene must read again where they are.
  {
    const { page, errors } = await open("./", { width: 1280, height: 800 });
    const words = await page.evaluate(async () => {
      const { tell } = await import("./src/tell.js" + window.version);
      const g = (mood, more) => ({ k: "wraith", x: 100, y: 100, vis: 1, mood, ...more });
      const say = (list, last) => { const t = tell(list, 1280, 800, last); return t.count + t.doing; };
      return [say([]), say([g("wander")]), say([g("wander"), g("linger"), g("wail")]), say([g("linger"), g("linger")]), say([g("wail"), g("hover")], "wail"),
        say([g("wander"), g("wander", { x: -50 }), g("wander", { vis: 0.1 }), g("wander")]), say([g("linger", { scared: true }), g("wander")])];
    });
    const wanted = ["现在一只也看不见。等一会儿。", "现在有一只在。它自己在飘。", "现在有三只在。有一只在看你。", "现在有两只在。都在看你。", "现在有两只在。有一只停在半空，四处看。",
      "现在有两只在。各飘各的。", "现在有两只在。有一只被你吓跑了。"];
    check(words.join() === wanted.join(), `the lines say what is going on${words.join() === wanted.join() ? "" : ": " + words.join(" ")}`);
    await page.waitForFunction(() => window.ghostRealm?.thread === "worker");
    await page.evaluate(() => window.ghostRealm.simulate(6));
    const spot = await page.evaluate(async () => {
      const rect = Range.prototype.getClientRects;
      window.reads = 0;
      Range.prototype.getClientRects = function () { window.reads++; return rect.call(this); };
      const free = (g) => g.vis > 0.5 && document.elementFromPoint(g.x, g.y)?.id === "sky";
      const g = (await window.ghostRealm.debug()).find(free);
      return g && [g.x, g.y];
    });
    if (spot) await page.mouse.click(...spot);
    const told = await page.waitForFunction(() => /吓跑/.test(document.querySelector(".doing").textContent), null, { timeout: 3000 }).then(() => true, () => false);
    await page.waitForTimeout(200);
    const reads = await page.evaluate(() => window.reads);
    check(!!spot && told, `a click on a ghost is told at once (${spot})`);
    check(reads > 0, `the scene reads the new words' place (${reads})`);
    check(errors.length === 0, `the lines: no console errors${errors.length ? ": " + errors.join(" | ") : ""}`);
    await page.close();
  }

  // Choosing by hand what the system prefers goes back to following the system.
  {
    const { page } = await open("./", { width: 800, height: 600 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.waitForFunction(() => window.ghostRealm);
    const r = await page.evaluate(() => {
      const button = document.querySelector(".light"), seen = [];
      for (let i = 0; i < 2; i++) { button.click(); seen.push(`${document.documentElement.dataset.theme}/${localStorage.getItem("theme")}`); }
      return seen.join(" ");
    });
    check(r === "light/light dark/null", `the theme button can return to following the system (${r})`);
    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForTimeout(700);
    check((await page.evaluate(() => document.documentElement.dataset.theme)) === "light", "and then follows it when it changes");
    await page.close();
  }

  // The same ghosts at 60 and at 165 steps a second: how far the shoulders swing from the head's
  // axis must not depend on the display's refresh rate.
  {
    const { page } = await open("./?record=1,1,1,1", { width: 900, height: 600 });
    const bend = await page.evaluate(async () => {
      const { mount } = await import("./src/scene.js" + window.version);
      const measure = (hz) => {
        let s = 11;
        const random = Math.random;
        Math.random = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
        const canvas = document.createElement("canvas");
        canvas.style.cssText = "position:fixed;left:0;top:0;width:900px;height:600px;display:block";
        document.body.append(canvas);
        const sky = mount(canvas, {});
        let sum = 0, n = 0;
        for (let i = 0; i < 160; i++) {
          sky.simulate(0.25, 1 / hz);
          for (const g of sky.debug()) if (Number.isFinite(g.bend)) { sum += Math.abs(g.bend); n++; }
        }
        sky.destroy(); canvas.remove(); Math.random = random;
        return n ? sum / n : NaN;
      };
      return { a: measure(60), b: measure(165) };
    });
    const ratio = bend.a / bend.b;
    check(ratio > 0.8 && ratio < 1.25, `the body moves alike at 60 and 165 Hz (mean bend ${bend.a.toFixed(3)} and ${bend.b.toFixed(3)} rad)`);
    await page.close();
  }

  // With a GPU the glyphs are drawn by WebGL in one call; without one, by fillText. Same picture.
  {
    const { page, errors } = await open("./?record=1,1,1,1", { width: 900, height: 600 }, 1.25);
    await page.waitForFunction(() => window.__sky); // the page's own scene, before it can draw from the seeded Math.random below
    const r = await page.evaluate(async () => {
      const { mount } = await import("./src/scene.js" + window.version);
      await document.fonts.load('600 11px "Geist Mono"');
      const shot = async (gpu, light) => {
        let s = 5;
        const random = Math.random;
        Math.random = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
        const raf = window.requestAnimationFrame;
        window.requestAnimationFrame = () => 0; // only simulate() moves it
        const canvas = document.createElement("canvas");
        canvas.style.cssText = "position:fixed;left:0;top:0;width:900px;height:600px;display:block";
        document.body.append(canvas);
        const sky = mount(canvas, { gpu, theme: light ? "light" : "dark" });
        sky.warm(light);
        for (let i = 0; gpu && i < 40 && sky.stats().renderer !== "webgl"; i++) await new Promise((r) => setTimeout(r, 100)); // made once the page has settled
        sky.simulate(6);
        const by = sky.stats().renderer;
        const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
        sky.destroy(); canvas.remove();
        window.requestAnimationFrame = raf; Math.random = random;
        return { by, data };
      };
      const out = [];
      for (const light of [false, true]) {
        const a = await shot(true, light), b = await shot(false, light);
        let sum = 0, big = 0;
        for (let i = 0; i < a.data.length; i++) { const d = Math.abs(a.data[i] - b.data[i]); sum += d; if (d > 24) big++; }
        out.push({ by: [a.by, b.by], mean: sum / a.data.length, big: big / a.data.length });
      }
      return out;
    });
    for (const [i, name] of ["dark", "light"].entries()) {
      const { by, mean, big } = r[i];
      check(by[1] === "2d" && (by[0] === "webgl" || by[0] === "2d"), `glyphs, ${name}: gpu: false draws with fillText (${by})`);
      check(mean < 0.6 && big < 0.002, `glyphs, ${name}: ${by[0]} and 2d agree (mean ${mean.toFixed(3)}/255, ${(big * 100).toFixed(3)}% off by more than 24)`);
    }
    check(errors.length === 0, `glyphs: no console errors${errors.length ? ": " + errors.join(" | ") : ""}`);
    await page.close();
  }

  // A page so busy that the browser never calls it idle must still get its WebGL layer: that is where
  // it is needed most.
  {
    const { page } = await open("./?record=1,1,1,1", { width: 800, height: 600 });
    const r = await page.evaluate(async () => {
      const { mount } = await import("./src/scene.js" + window.version);
      const idle = window.requestIdleCallback, getContext = HTMLCanvasElement.prototype.getContext;
      window.requestIdleCallback = (f, o) => (o && o.timeout ? setTimeout(f, o.timeout) : 0);
      let asked = false;
      HTMLCanvasElement.prototype.getContext = function (kind, ...a) { if (kind === "webgl2") asked = true; return getContext.call(this, kind, ...a); };
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "position:fixed;left:0;top:0;width:320px;height:180px;display:block";
      document.body.append(canvas);
      const sky = mount(canvas, {});
      for (let i = 0; i < 50 && !asked; i++) await new Promise((r) => setTimeout(r, 100));
      sky.destroy(); canvas.remove();
      window.requestIdleCallback = idle; HTMLCanvasElement.prototype.getContext = getContext;
      return { asked, chromium: !!navigator.userAgentData };
    });
    check(r.asked || !r.chromium, "a page that is never idle still sets up the WebGL layer");
    await page.close();
  }

  // The layers drawn with the page's font are drawn again when it arrives after the scene was mounted,
  // and when the GPU has lost them.
  {
    const { page, errors } = await open("./?record=1,1,1,1", { width: 800, height: 600 });
    const r = await page.evaluate(async () => {
      const { mount } = await import("./src/scene.js" + window.version);
      let paints = 0;
      const createPattern = CanvasRenderingContext2D.prototype.createPattern; // once for each static layer painted
      CanvasRenderingContext2D.prototype.createPattern = function (...a) { paints++; return createPattern.apply(this, a); };
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "position:fixed;left:0;top:0;width:320px;height:180px;display:block";
      document.body.append(canvas);
      const sky = mount(canvas, {});
      await new Promise((r) => setTimeout(r, 2500));
      const settled = paints;
      const face = new FontFace("Geist Mono", "url(./fonts/geist-mono-latin-400-normal.woff2)", { weight: "600" });
      document.fonts.add(face); await face.load();
      await new Promise((r) => setTimeout(r, 1500));
      const font = paints - settled;
      canvas.dispatchEvent(new Event("contextrestored"));
      await new Promise((r) => setTimeout(r, 1500));
      const lost = paints - settled - font;
      // a script may load the font first and add it to the page afterwards: no event tells of that
      const other = await new FontFace("Geist Mono", "url(./fonts/geist-mono-latin-400-normal.woff2)", { weight: "500" }).load();
      const before = paints;
      document.fonts.add(other);
      await new Promise((r) => setTimeout(r, 2500));
      const added = paints - before;
      sky.destroy(); canvas.remove(); CanvasRenderingContext2D.prototype.createPattern = createPattern;
      return { settled, font, lost, added };
    });
    check(r.settled > 0 && r.font > 0, `the page's font arriving late repaints the static layers (${r.font})`);
    check(r.added > 0, `so does the font added once it is loaded (${r.added})`);
    check(r.lost > 0, `a restored canvas repaints the static layers (${r.lost})`);
    check(errors.length === 0, `late font: no console errors${errors.length ? ": " + errors.join(" | ") : ""}`);
    await page.close();
  }

  // A GPU reset empties every canvas, the graves' outline with them: they must come back.
  {
    const { page, errors } = await open("./?record=1,1,1,1", { width: 800, height: 600 });
    const r = await page.evaluate(async () => {
      const made = [], create = document.createElement;
      document.createElement = function (...a) { const el = create.apply(this, a); if (a[0] === "canvas") made.push(el); return el; };
      const { mount } = await import("./src/scene.js" + window.version);
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "position:fixed;left:0;top:0;width:600px;height:400px;display:block";
      document.body.append(canvas);
      const sky = mount(canvas, { theme: "light", gpu: false });
      const earth = () => { sky.redraw(); const d = canvas.getContext("2d").getImageData(200, 385, 200, 10).data; let sum = 0; for (let i = 0; i < d.length; i += 4) sum += d[i]; return Math.round(sum / (d.length / 4)); };
      await new Promise((r) => setTimeout(r, 1000));
      const before = earth();
      for (const c of made) if (c !== canvas && c.width) c.width = c.width; // emptied
      canvas.dispatchEvent(new Event("contextrestored"));
      await new Promise((r) => setTimeout(r, 1500));
      const after = earth();
      sky.destroy(); canvas.remove(); document.createElement = create;
      return { before, after };
    });
    check(r.before < 90 && Math.abs(r.after - r.before) < 12, `the graveyard is back after a GPU reset (its earth ${r.before}/255 before, ${r.after} after)`);
    check(errors.length === 0, `GPU reset: no console errors${errors.length ? ": " + errors.join(" | ") : ""}`);
    await page.close();
  }

  // Mounted while hidden, the canvas has no size yet: every method must bear it.
  {
    const { page, errors } = await open("./?record=1,1,1,1", { width: 800, height: 600 });
    const r = await page.evaluate(async () => {
      const { mount } = await import("./src/scene.js" + window.version);
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "position:fixed;left:0;top:0;width:320px;height:180px;display:none";
      document.body.append(canvas);
      const sky = mount(canvas, {}), threw = [];
      for (const [name, f] of Object.entries({ redraw: () => sky.redraw(), simulate: () => sky.simulate(0.1), measure: () => sky.measure(), warm: () => sky.warm(true), setTheme: () => sky.setTheme(true, { duration: 100 }), debug: () => sky.debug(), stats: () => sky.stats() })) {
        try { f(); } catch (e) { threw.push(name); }
      }
      canvas.style.display = "block";
      await new Promise((r) => setTimeout(r, 600));
      const width = canvas.width;
      sky.destroy(); canvas.remove();
      return { threw, width };
    });
    check(r.threw.length === 0 && r.width === 320, `embed: mounted without a size, nothing throws (${r.threw.join(", ") || "ok"})`);
    check(errors.length === 0, `embed: no console errors${errors.length ? ": " + errors.join(" | ") : ""}`);
    await page.close();
  }

  // The graveyard stands in front of the ghosts: through a whole loop, with one sweeping past behind
  // the big tree, nothing of a ghost shows on its trunk. And its outline is drawn as it is, at any
  // height, in the dark theme too, not in blocks a character high.
  {
    const { page } = await open("./?record=1320,450,60,6&theme=light", { width: 1320, height: 450 });
    const grab = (x, y, w, h, n) => page.evaluate(async ([x, y, w, h, n]) => {
      const ctx = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
      const out = [];
      for (let i = 0; i < n; i++) {
        ctx.drawImage(await createImageBitmap(await (await fetch(window.__sky.frame(i))).blob()), -x, -y);
        const d = ctx.getImageData(0, 0, w, h).data;
        out.push(Array.from({ length: w * h }, (_, k) => 0.3 * d[4 * k] + 0.6 * d[4 * k + 1] + 0.1 * d[4 * k + 2]));
      }
      return out;
    }, [x, y, w, h, n]);
    const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
    const drawn = () => page.waitForFunction(() => window.__sky && document.fonts.status === "loaded");
    await drawn();
    const frames = await grab(1100, 180, 140, 120, 60);
    const usual = frames[0].map((_, k) => median(frames.map((f) => f[k])));
    const trunk = [...usual.keys()].filter((k) => usual[k] < 50);
    const stray = Math.max(...frames.map((f) => {
      const off = trunk.map((k) => f[k] - usual[k]), mist = median(off);
      return Math.max(...off.map((v) => Math.abs(v - mist)));
    }));
    check(trunk.length > 500 && stray < 25, `the ghosts pass behind the tree (at most ${stray.toFixed(0)}/255 off on ${trunk.length} px of its trunk)`);

    await page.goto(new URL("./?record=1320,450,60,6&theme=dark", url).href);
    await drawn();
    const [px] = await grab(1240, 380, 60, 50, 1);
    const crest = Array.from({ length: 60 }, (_, x) => { // where each column turns from sky to earth
      const step = (y) => px[(y - 2) * 60 + x] + px[(y - 1) * 60 + x] - px[(y + 1) * 60 + x] - px[(y + 2) * 60 + x];
      return Array.from({ length: 45 }, (_, i) => i + 2).reduce((a, y) => (step(y) > step(a) ? y : a), 2);
    });
    const heights = new Set([0, 1, 2, 3, 4, 5].map((i) => median(crest.slice(i * 10, i * 10 + 10)))).size;
    check(heights >= 4, `the ground is smooth in the dark theme too (${heights} heights along its slope)`);
    await page.close();
  }

  // On a phone a ghost's head is some eight characters wide: its two eyes must still read as two.
  for (const theme of ["dark", "light"]) {
    const { page, errors } = await open("./?record=1,1,1,1", { width: 390, height: 844 }, 2);
    await page.waitForFunction(() => window.__sky); // the page's own scene has taken its random numbers
    const clear = await page.evaluate(async (theme) => {
      let s = 0; // four runs, each with the same ghosts every time
      Math.random = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "position:fixed;left:0;top:0;width:390px;height:844px";
      document.body.append(canvas);
      await document.fonts.ready;
      window.requestAnimationFrame = () => 0; // stepped by hand
      const { mount } = await import("./src/scene.js" + window.version);
      const ctx = canvas.getContext("2d");
      const mean = (x, y, r) => {
        const d = ctx.getImageData((x - r) * 2, (y - r) * 2, r * 4, r * 4).data;
        let sum = 0;
        for (let i = 1; i < d.length; i += 4) sum += d[i];
        return sum / (d.length / 4);
      };
      const seen = [];
      for (let run = 1; run <= 4; run++) {
        s = run * 7919;
        const sky = mount(canvas, { theme, gpu: false });
        await new Promise((r) => setTimeout(r, 100));
        for (let i = 0; i < 25; i++) {
          sky.simulate(1.5, 1 / 30);
          for (const g of sky.debug()) {
            if (!g.eyes || g.vis < 0.7) continue;
            const [[ax, ay], [bx, by]] = g.eyes, r = Math.max(2, Math.hypot(ax - bx, ay - by) * 0.12);
            if (Math.min(ax, bx) < 12 || Math.max(ax, bx) > 378 || ay < 30 || ay > 600) continue;
            const eyes = [mean(ax, ay, r), mean(bx, by, r)], between = mean((ax + bx) / 2, (ay + by) / 2, r);
            seen.push(theme === "dark" ? between - Math.max(...eyes) : Math.min(...eyes) - between);
          }
        }
        sky.destroy();
      }
      return { faces: seen.length, share: seen.filter((v) => v >= 12).length / seen.length };
    }, theme);
    check(clear.faces > 40 && clear.share > 0.9, `phone, ${theme}: the eyes read as two (in ${Math.round(clear.share * 100)}% of ${clear.faces} faces)`);
    check(errors.length === 0, `phone, ${theme}: no console errors${errors.length ? ": " + errors.join(" | ") : ""}`);
    await page.close();
  }

  // The recording loops without a jump: the last frame leads into the first as any frame into the next.
  {
    const { page } = await open("./?record=440,150,240,24&theme=dark&embed", { width: 440, height: 150 });
    await page.waitForFunction(() => window.__sky && document.fonts.status === "loaded");
    const step = await page.evaluate(async () => {
      const ctx = new OffscreenCanvas(440, 150).getContext("2d", { willReadFrequently: true }), frames = [];
      for (let i = 0; i < 240; i++) {
        ctx.drawImage(await createImageBitmap(await (await fetch(window.__sky.frame(i))).blob()), 0, 0);
        frames.push(ctx.getImageData(0, 0, 440, 150).data);
      }
      return frames.map((a, i) => { const b = frames[(i + 1) % 240]; let sum = 0; for (let k = 1; k < a.length; k += 4) sum += Math.abs(a[k] - b[k]); return sum / (a.length / 4); });
    });
    const seam = step.pop(), near = Math.max(...step.slice(0, 5), ...step.slice(-5));
    check(seam < near * 1.5, `record: no jump where the loop closes (${seam.toFixed(2)} from the last frame to the first, at most ${near.toFixed(2)} in the frames around)`);
    await page.close();
  }

  // A recording can be drawn at more pixels than it is laid out in.
  {
    const { page } = await open("./?record=320,120,8,24,1.5&theme=dark&embed", { width: 320, height: 120 });
    await page.waitForFunction(() => window.__sky);
    const size = await page.evaluate(async () => { const b = await createImageBitmap(await (await fetch(window.__sky.frame(0))).blob()); return [b.width, b.height].join("x"); });
    check(size === "480x180", `record: scale 1.5 draws 320x120 at ${size}`);
    await page.close();
  }

  // The same frame recorded twice is the same picture.
  {
    const shots = [];
    for (let i = 0; i < 2; i++) {
      const { page } = await open("./?record=320,120,8,24&theme=dark", { width: 320, height: 120 });
      await page.waitForFunction(() => window.__sky);
      shots.push(await page.evaluate(async () => { await document.fonts.ready; return window.__sky.frame(3); }));
      await page.close();
    }
    check(shots[0] === shots[1], "record: the same frame comes out the same each time");
  }

  // Record mode: tools/record.mjs takes frames 0..n-1 in order. They must differ from one another,
  // and the loop must close: frame 0 rendered again after the last frame stays far closer to the
  // first frame 0 than two neighbouring frames are to each other (afterimages make it not exact).
  {
    const n = 24;
    const { page, errors } = await open(`./?record=320,120,${n},24&theme=dark`, { width: 320, height: 120 });
    await page.waitForFunction(() => window.__sky && document.fonts.status === "loaded");
    const r = await page.evaluate(async (n) => {
      const pixels = (src) => new Promise((done) => {
        const img = new Image();
        img.onload = () => {
          const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d");
          ctx.drawImage(img, 0, 0);
          done(ctx.getImageData(0, 0, img.width, img.height).data);
        };
        img.src = src;
      });
      const distance = (a, b) => { let sum = 0; for (let i = 0; i < a.length; i++) if (i % 4 !== 3) sum += Math.abs(a[i] - b[i]); return sum / (a.length * 0.75); };
      const frames = [];
      for (let i = 0; i < n; i++) frames.push(window.__sky.frame(i));
      const [first, second, again] = await Promise.all([pixels(frames[0]), pixels(frames[1]), pixels(window.__sky.frame(0))]);
      return {
        png: frames.every((f) => f.startsWith("data:image/png")),
        distinct: new Set(frames).size,
        loop: distance(first, again),
        step: distance(first, second),
      };
    }, n);
    check(page.workers().length === 0, "record: the scene stays on the page's thread");
    check(r.png, "record: frames are PNG data URLs");
    check(r.distinct === n, `record: the ${n} frames all differ (${r.distinct} distinct)`);
    check(r.loop < r.step * 0.25, `record: the loop closes (frame 0 again differs by ${r.loop.toFixed(2)}, neighbours by ${r.step.toFixed(2)})`);
    check(errors.length === 0, `record: no console errors${errors.length ? ": " + errors.join(" | ") : ""}`);
    await page.close();
  }
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
