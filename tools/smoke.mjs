// Smoke test in a real browser: node tools/smoke.mjs [url]
// Serve the repository first (python -m http.server 8899). Needs playwright-core and a
// Chromium; CHROME=/path/to/chrome picks the binary (CI uses the runner's Google Chrome).
//
// Checks the live page (draws from its worker, no console errors, theme switch, the ground below, the
// lines that tell what the ghosts are doing; and on the page's own thread when the worker cannot
// start), the embedding API that other pages vendor (mount with fps / maxDpr / leftTree, destroy), that
// the graves stand in front of the ghosts, faces sit in their heads and stay readable, every line of
// text can be read against the scene, and that the record mode stays a deterministic loop.
import { availableParallelism } from "node:os";
import { chromium } from "playwright-core";

const url = process.argv[2] || "http://127.0.0.1:8899/";
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
// The tests import the same addresses as the page. Without its ?v= a cache in front of the live site
// may hand out a file from the day before.
const version = /src\/main\.js(\?v=\w+)?/.exec(await (await fetch(url)).text())?.[1] ?? "";
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };
// The parts do not depend on one another. Those that watch the clock run one after another. The others run
// side by side: nearly all step the scene by hand, with the same random numbers every time, and so come out
// the same however busy the machine is; the one about contrast looks at the live page, which it does not hurry.
const timed = [], stepped = [];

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
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) timed.push(async () => {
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
  });

  // The worker stops waiting for the font after 3 s. When it does arrive, the scene must take it on.
  timed.push(async () => {
    const { page } = await open("./", { width: 1280, height: 800 }, 1, "**/*.woff2", 4000);
    await page.waitForFunction(() => window.ghostRealm?.thread === "worker" && document.fonts.status === "loaded");
    await page.waitForTimeout(1500);
    const [late] = await Promise.all([usesFont(page.workers()[0]), page.setViewportSize({ width: 1270, height: 800 })]); // draws the kept layers again, in the same font size
    check(late, "the worker: a font that comes after 4 s is still used");
    await page.close();
  });

  // The worker cannot start: the page draws the same scene itself. (The blocked request is the one
  // console error expected here.)
  timed.push(async () => {
    const { page, errors } = await open("./", { width: 1280, height: 800 }, 1, "**/realm-worker.js*");
    await page.waitForFunction(() => window.ghostRealm?.thread === "page", null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(1200);
    const { thread, median } = await page.evaluate(async () => ({ thread: window.ghostRealm.thread, median: (await window.ghostRealm.stats()).median }));
    check(thread === "page" && Number.isFinite(median) && (await inked(page, "#sky")) > 0.02, `no worker: the scene is drawn on the page (${thread})`);
    const others = errors.filter((e) => !/Failed to load resource/.test(e));
    check(others.length === 0, `no worker: no other console errors${others.length ? ": " + others.join(" | ") : ""}`);
    await page.close();
  });

  // The embedding API, as a page that vendors src/ uses it: a canvas of its own size on a 2x
  // screen, capped at 30 fps and 1x, without the left tree; destroy() must stop it. (The page is
  // opened in record mode only so that its own scene stays out of the way.)
  timed.push(async () => {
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
  });

  // fps: at 2x every drawn frame sets the 2x transform exactly once, so counting those calls
  // counts frames.
  timed.push(async () => {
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
  });

  // Changing size clears a canvas. With a low fps cap the next drawn frame can be far off, so the
  // scene must repaint at once: no display frame may show the canvas empty.
  timed.push(async () => {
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
  });

  // destroy() in the middle of a theme switch: the switch settles and nothing is drawn afterwards.
  timed.push(async () => {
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
  });

  // The first lines tell what the ghosts are doing: in the right words, and as it happens. When the
  // words change, the scene must read again where they are.
  timed.push(async () => {
    const { page, errors } = await open("./", { width: 1280, height: 800 });
    const words = await page.evaluate(async () => {
      const { tell } = await import("./src/tell.js" + window.version);
      const g = (mood, more) => ({ k: "wraith", x: 100, y: 100, vis: 1, mood, ...more });
      const say = (list, last) => { const t = tell(list, 1280, 800, last); return t.count + t.doing; };
      return [say([]), say([g("wander")]), say([g("wander"), g("linger"), g("wail")]), say([g("linger"), g("linger")]), say([g("wail"), g("hover")], "wail"),
        say([g("wander"), g("wander", { x: -50 }), g("wander", { vis: 0.1 }), g("wander")]), say([g("linger", { scared: true }), g("wander")])];
    });
    const wanted = ["现在一只也看不见。等一会儿。", "现在有一只在。它自己在飘。", "现在有三只在。有一只在看你。", "现在有两只在。都在看你。", "现在有两只在。有一只停在半空，四处看。",
      "现在有两只在。各飘各的。", "现在有一只在。有一只被你吓跑了。"]; // scared away: no longer here, though still to be seen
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
  });

  // Choosing by hand what the system prefers goes back to following the system.
  timed.push(async () => {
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
  });

  // The page's colours blend along with the scene, so in every frame of a theme switch each element that
  // inherits them is styled anew. Nothing changes in the ground: restyling it as well was four fifths of
  // the work, and left so much garbage that collecting it held a later switch up for 50 ms.
  timed.push(async () => {
    const { page } = await open("./", { width: 1280, height: 800 });
    await page.waitForFunction(() => window.ghostRealm?.thread === "worker" && document.querySelector(".soil .roots").textContent);
    await browser.startTracing(page, { categories: ["devtools.timeline", "disabled-by-default-devtools.timeline"] });
    await page.click("header button[role=switch]");
    await page.waitForTimeout(700);
    const { traceEvents } = JSON.parse((await browser.stopTracing()).toString());
    const restyled = traceEvents.map((e) => (e.name === "UpdateLayoutTree" && e.args?.elementCount) || 0).filter(Boolean);
    const whole = restyled.filter((n) => n > 60).length; // the click itself does: the root's attribute has changed
    check(restyled.length > 5 && whole <= 2, `a theme switch restyles only what is above ground (all of the page in ${whole} of ${restyled.length} frames)`);
    await page.close();
  });

  // With a GPU the glyphs are drawn by WebGL in one call; without one, by fillText. Same picture.
  stepped.push(async () => {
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
  });

  // A page so busy that the browser never calls it idle must still get its WebGL layer: that is where
  // it is needed most.
  timed.push(async () => {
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
  });

  // The layers drawn with the page's font are drawn again when it arrives after the scene was mounted,
  // and when the GPU has lost them.
  timed.push(async () => {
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
  });

  // A GPU reset empties every canvas, the graves' outline with them: they must come back.
  timed.push(async () => {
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
  });

  // Mounted while hidden, the canvas has no size yet: every method must bear it.
  timed.push(async () => {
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
  });

  // The graveyard stands in front of the ghosts: through a whole loop, with one sweeping past behind
  // the big tree, nothing of a ghost shows on its trunk. And its outline is drawn as it is, at any
  // height, in the dark theme too, not in blocks a character high.
  stepped.push(async () => {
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
  });

  // On a phone a ghost's head is some eight characters wide: its two eyes must still read as two.
  for (const theme of ["dark", "light"]) stepped.push(async () => {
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
            if (Math.min(ax, bx) < 32 || Math.max(ax, bx) > 358 || ay < 30 || ay > 600) continue;
            const eyes = [mean(ax, ay, r), mean(bx, by, r)], between = mean((ax + bx) / 2, (ay + by) / 2, r);
            const beside = [mean(ax + (ax - bx) * 0.45, ay + (ay - by) * 0.45, 2 * r), mean(bx + (bx - ax) * 0.45, by + (by - ay) * 0.45, 2 * r)]; // just past either
            const least = (...skin) => Math.min(...skin.map((v, n) => (theme === "dark" ? v - eyes[n] : eyes[n] - v)));
            seen.push({ two: least(between, between) >= 12, beside: least(...beside) });
          }
        }
        sky.destroy();
      }
      return { faces: seen.length, two: seen.filter((o) => o.two).length / seen.length, beside: seen.map((o) => o.beside).sort((a, b) => a - b)[seen.length >> 1] };
    }, theme);
    check(clear.faces > 40 && clear.two > 0.9, `phone, ${theme}: the eyes read as two (in ${Math.round(clear.two * 100)}% of ${clear.faces} faces)`);
    if (theme === "dark") check(clear.beside >= 15, `phone, ${theme}: and have the head around them (lighter by ${clear.beside.toFixed(0)}/255)`); // by day what is past a head is as light as an eye
    check(errors.length === 0, `phone, ${theme}: no console errors${errors.length ? ": " + errors.join(" | ") : ""}`);
    await page.close();
  });

  // The face sits in the head: whichever way it looks, however wide the head or the mouth, there are two
  // eyes and a mouth, apart from one another, and no eye reaches past the head's own outline.
  stepped.push(async () => {
    const { page } = await open("./?record=1,1,1,1", { width: 400, height: 300 });
    const face = await page.evaluate(async () => {
      const { poseWraith, wraithAt } = await import("./src/wraith.js" + window.version);
      const N = 56, x = (i) => (i - N / 2) * 0.04, y = (j) => (j - 23) * 0.04;
      let poses = 0, merged = 0, thin = 1;
      // and with the larger features of the README recording, where nobody turns far aside or screams
      for (const [bold, aside, mouths] of [[1, 0.9, [0, 0.4, 1.3]], [1.25, 0.4, [0, 0.4]]]) for (const face of [0, 1, 2]) for (const slim of [0.75, 0.88, 1, 1.25]) for (const lookX of [-aside, 0, aside]) for (const lookY of [-0.6, 0.6]) for (const gape of mouths) for (const asym of [-0.8, 0.8]) for (const stretch of [-0.35, 0, 0.45]) {
        const pose = poseWraith({ wave: 1, gape, eye: 1, lookX, lookY, reach: 0, face, slim, asym, stretch, bold });
        const cut = new Uint8Array(N * N);
        for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
          wraithAt(pose, x(i), y(j));
          if (wraithAt.full < 0.02 || wraithAt.keep >= 0.5) continue;
          cut[j * N + i] = 1;
          if (y(j) < 0.12) thin = Math.min(thin, wraithAt.full);
        }
        let parts = 0;
        for (let k = 0; k < cut.length; k++) {
          if (cut[k] !== 1) continue;
          parts++;
          for (const todo = [k]; todo.length;) { const q = todo.pop(); if (cut[q] === 1) { cut[q] = 2; todo.push(q - 1, q + 1, q - N, q + N); } }
        }
        poses++;
        if (parts !== 3) merged++;
      }
      return { poses, merged, thin };
    });
    check(face.merged === 0, `the face: two eyes and a mouth, never run together (${face.merged} of ${face.poses} poses)`);
    check(face.thin >= 0.5, `the face: the eyes stay inside the head (it is ${Math.round(face.thin * 100)}% solid at their outermost)`);
    await page.close();
  });

  // What only a run of the scene shows, stepped by hand with the same random numbers every time. `unseen`:
  // only where the ghosts are is looked at, never the picture, so that nothing needs to be painted.
  const play = async (viewport, theme, runs, body, { more = null, module = null, words = false, unseen = false, calm = false } = {}) => {
    const { page, errors } = await open("./?record=1,1,1,1", viewport);
    await page.waitForFunction(() => window.__sky && document.fonts.status === "loaded");
    if (calm) await page.emulateMedia({ reducedMotion: "reduce" });
    const result = await page.evaluate(async ({ w, h, theme, runs, body, more, module, words, unseen }) => {
      window.requestAnimationFrame = () => 0;
      if (module) Object.assign(window, await import(`./src/${module}${window.version}`)); // what it exports, at hand
      if (words) delete document.documentElement.dataset.record; // the page's own text, not there while recording
      const { mount } = await import("./src/scene.js" + window.version);
      const look = (0, eval)(`(${body})`), seen = [];
      for (let run = 1; run <= runs; run++) {
        let s = run * 131;
        Math.random = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
        const canvas = document.createElement("canvas");
        canvas.style.cssText = `position:fixed;left:0;top:0;width:${w}px;height:${h}px`;
        document.body.append(canvas);
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        const sky = mount(canvas, { theme, gpu: false });
        await new Promise((r) => setTimeout(r, 100));
        const light = (x, y, w, h) => { const d = ctx.getImageData(x, y, w, h).data, out = new Float32Array(d.length / 4); for (let k = 0; k < out.length; k++) out[k] = 0.3 * d[4 * k] + 0.6 * d[4 * k + 1] + 0.1 * d[4 * k + 2]; return out; };
        // steps it on without painting, which is most of the work; sky.redraw() then shows how it stands
        const brush = unseen ? CanvasRenderingContext2D.prototype : ctx, { fillText, drawImage } = brush;
        const pass = (seconds, dt) => { brush.fillText = brush.drawImage = () => {}; sky.simulate(seconds, dt); Object.assign(brush, { fillText, drawImage }); };
        const size = async (w, h) => { // the scene follows a little later
          Object.assign(canvas.style, { width: `${w}px`, height: `${h}px` });
          for (let i = 0; i < 250 && (canvas.width !== w || canvas.height !== h); i++) await new Promise((r) => setTimeout(r, 20));
        };
        await look({ sky, ctx, pass, light, size, w, h, seen, more });
        sky.destroy(); canvas.remove();
      }
      return seen;
    }, { w: viewport.width, h: viewport.height, theme, runs, body: String(body), more, module, words, unseen });
    check(errors.length === 0, `${viewport.width}px, ${theme}: no console errors${errors.length ? ": " + errors.join(" | ") : ""}`);
    await page.close();
    return result;
  };
  const middle = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

  // The same ghosts at 60 and at 165 steps a second: how far the shoulders swing from the head's axis must
  // not depend on the display's refresh rate. They soon go different ways: only many runs together tell.
  stepped.push(async () => {
    const bend = await Promise.all([60, 165].map(async (hz) => {
      const seen = await play({ width: 480, height: 320 }, "dark", 20, ({ sky, pass, seen, more }) => {
        for (let i = 0; i < 80; i++) {
          pass(0.5, 1 / more);
          for (const g of sky.debug()) if (Number.isFinite(g.bend)) seen.push(Math.abs(g.bend));
        }
      }, { more: hz, unseen: true });
      return seen.reduce((a, b) => a + b, 0) / seen.length;
    }));
    const ratio = bend[0] / bend[1];
    check(ratio > 0.8 && ratio < 1.25, `the body moves alike at 60 and 165 Hz (mean bend ${bend[0].toFixed(4)} and ${bend[1].toFixed(4)} rad)`);
  });

  // A phone is turned, or a window made smaller: whoever is in the picture stays in it, and in one piece.
  for (const [from, to] of [[[844, 390], [390, 844]], [[390, 844], [844, 390]], [[1280, 800], [640, 800]]]) stepped.push(async () => {
    const seen = await play({ width: from[0], height: from[1] }, "dark", 12, async ({ sky, pass, size, w, h, seen, more: [w1, h1] }) => {
      const there = (w, h) => sky.debug().filter((g) => g.vis > 0.3 && g.x > 0 && g.x < w && g.y > 0 && g.y < h).length;
      const bends = () => sky.debug().map((g) => g.bend); // of the body, from the head's axis
      pass(15, 1 / 20);
      const before = there(w, h), bent = bends();
      await size(w1, h1);
      seen.push([before, there(w1, h1), Math.max(...bends().map((b, i) => Math.abs(b - bent[i])))]);
    }, { more: to, unseen: true });
    const [before, after] = [0, 1].map((i) => seen.reduce((sum, o) => sum + o[i], 0)), torn = Math.max(...seen.map((o) => o[2]));
    check(before > 15 && after >= before * 0.9, `${from.join("x")} to ${to.join("x")}: the ghosts stay in the picture (${after} of ${before})`);
    check(torn < 0.2, `${from.join("x")} to ${to.join("x")}: and their bodies as they were (bent by ${torn.toFixed(2)} rad at most)`);
  });

  // The words that surface in the fog now and then: whole on a phone too, and when it is turned meanwhile.
  for (const turned of [false, true]) stepped.push(async () => {
    const seen = await play(turned ? { width: 844, height: 390 } : { width: 390, height: 844 }, "dark", 24, async ({ sky, ctx, pass, size, h, seen, more: turned }) => {
      const letters = () => { // how far to the right they are
        const at = [];
        ctx.drawImage = () => {}; ctx.fillText = (ch, x) => { if (/[a-z]/.test(ch)) at.push(x); };
        sky.redraw();
        delete ctx.drawImage; delete ctx.fillText;
        return at;
      };
      for (let t = 0; t < 30 && !letters().length; t += 0.5) pass(0.5, 0.25);
      pass(2.5, 0.25);
      const all = letters();
      if (turned) await size(h, 844);
      const now = letters();
      seen.push([all.length, now.length, Math.max(...now)]);
    }, { more: turned, unseen: true });
    const shown = seen.filter(([all]) => all > 2), broken = shown.filter(([, now, right]) => !now || right > 387);
    check(shown.length > 15 && !broken.length, `phone${turned ? ", turned" : ""}: the words in the fog are not cut off (${broken.length} of ${shown.length} are)`);
  });

  // The dark graveyard: the stones stand out against the sky on a phone as on a desktop, and the mist
  // ends at the crest, not as a grey slab over the earth. A stone is a dark stretch between the two trees,
  // wider than a picket of the fence, held against the lighter part of what is round it.
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) stepped.push(async () => {
    const seen = await play(viewport, "dark", 4, ({ sky, light, w, h, seen }) => {
      const S = Math.min(w, h), crest = h * (h > w ? 0.92 : 0.9), row = (y0, y1) => light(0, Math.round(y0), w, Math.round(y1 - y0)).sort((a, b) => a - b);
      for (let i = 0; i < 6; i++) {
        sky.simulate(3, 1 / 30);
        const air = row(crest - S * 0.1, crest - S * 0.05), earth = row(crest + S * 0.035, crest + S * 0.06), half = (a) => a[a.length >> 1];
        const deep = Math.round(S * 0.025), at = light(0, Math.round(crest - S * 0.055), w, deep), near = Math.round(S * 0.12);
        const across = Array.from({ length: w }, (_, x) => { let sum = 0; for (let y = 0; y < deep; y++) sum += at[y * w + x]; return sum / deep; });
        const sky_ = across.map((_, x) => { const a = across.slice(Math.max(0, x - near), x + near).sort((p, q) => p - q); return a[Math.floor(a.length * 0.75)]; });
        const stones = [];
        for (let x = Math.round(w * 0.1), from = -1; x <= w * 0.84; x++) {
          const dark = x + 1 <= w * 0.84 && sky_[x] - across[x] > 6;
          if (dark && from < 0) from = x;
          if (!dark && from >= 0) { if (x - from >= S * 0.02) stones.push(sky_[(from + x) >> 1] - half(across.slice(from, x).sort((p, q) => p - q))); from = -1; }
        }
        seen.push({ stones: stones.length, step: stones.length ? half(stones.sort((p, q) => p - q)) : 0, slab: half(earth) / half(air) });
      }
    });
    const step = middle(seen.map((o) => o.step)), stones = middle(seen.map((o) => o.stones)), slab = Math.max(...seen.map((o) => o.slab));
    check(stones >= 2 && step >= 15, `${viewport.width}px, dark: the graves stand out against the sky (${stones} stones, by ${step.toFixed(1)}/255)`);
    check(slab <= 0.45, `${viewport.width}px, dark: the earth stays darker than the sky (at most ${Math.round(slab * 100)}% of it)`);
  });

  // A ghost that is all but gone leaves no smudge where its eyes were: each spot is held against what it
  // is like through the run (there are branches and graves), and beside it, as the mist drifts; the mist
  // alone makes up to 6 of a difference. And no head is ever so crooked that it looks wrenched round.
  for (const theme of ["dark", "light"]) stepped.push(async () => {
    const seen = await play({ width: 1280, height: 800 }, theme, 5, ({ sky, pass, light, w, h, seen, more }) => {
      const usual = [], spots = [], half = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
      const mean = (at, x, y, r) => { let sum = 0; for (let j = -r; j < r; j++) for (let i = -r; i < r; i++) sum += at[(Math.round(y) + j) * w + Math.round(x) + i]; return sum / (4 * r * r); };
      for (let i = 0; i < 260; i++) {
        pass(0.4, 1 / 30);
        const ghosts = sky.debug(), fading = [];
        for (const g of ghosts) {
          if (!g.eyes) continue;
          if (g.vis <= 0.01) seen.push({ gone: true });
          const [[ax, ay], [bx, by]] = g.eyes, x = (ax + bx) / 2, y = (ay + by) / 2;
          seen.push({ tilt: Math.abs(Math.atan2(by - ay, bx - ax)) });
          if (g.vis > 0.08 && g.vis < 0.45 && Math.min(ax, bx) > 150 && Math.max(ax, bx) < w - 150 && ay > 10 && ay < h - 100 && !ghosts.some((o) => o !== g && Math.hypot(o.x - g.x, o.y - g.y) < 200)) fading.push([[ax, ay, 3], [bx, by, 3], ...[-120, -95, 95, 120].map((d) => [x + d, y, 4])]);
        }
        if (!fading.length && i % 11) continue;
        sky.redraw();
        const at = new Uint8Array(light(0, 0, w, h));
        if (i % 11 === 0) usual.push(at);
        for (const places of fading) spots.push(places.map((q) => [q, mean(at, ...q)]));
      }
      for (const places of spots) {
        const off = places.map(([q, v]) => (v - half(usual.map((at) => mean(at, ...q)))) * more), beside = off.slice(2).sort((x, y) => x - y);
        seen.push({ mark: Math.max(off[0], off[1]) - (beside[1] + beside[2]) / 2 });
      }
    }, { more: theme === "dark" ? -1 : 1 });
    const marks = seen.filter((o) => "mark" in o).map((o) => o.mark), tilt = Math.max(...seen.map((o) => o.tilt ?? 0));
    check(marks.length > 40 && Math.max(...marks) < 8, `${theme}: a fading ghost leaves no smudge for eyes (at most ${Math.max(...marks).toFixed(1)}/255, ${marks.length} looked at)`);
    check(!seen.some((o) => o.gone), `${theme}: debug() tells of no eyes where there is nobody to see`);
    check(tilt < 0.36, `${theme}: no head is tilted past what the body follows (at most ${tilt.toFixed(2)} rad)`);
  });

  // They come up out of the ground and out of the air each in a place of its own, not behind another.
  stepped.push(async () => {
    const seen = await play({ width: 1280, height: 800 }, "dark", 6, ({ sky, pass, seen }) => {
      const coming = new Set();
      for (let i = 0; i < 400; i++) {
        pass(0.35, 1 / 20);
        const ghosts = sky.debug(), name = (g) => g.k + g.mood;
        for (const g of ghosts) {
          if (!/emerge|materialize/.test(g.mood) || g.vis > 0.6 || coming.has(name(g))) continue;
          coming.add(name(g));
          seen.push(Math.min(2000, ...ghosts.filter((o) => o !== g && o.vis > 0.3).map((o) => Math.hypot(o.x - g.x, o.y - g.y))));
        }
        for (const n of coming) if (!ghosts.some((g) => name(g) === n)) coming.delete(n);
      }
    }, { unseen: true });
    check(seen.length > 40 && Math.min(...seen) > 125, `each arrives in a place of its own (${seen.length} came, the nearest ${Math.round(Math.min(...seen))} px from another)`);
  });

  // The first ones are there before anything has moved: they too start clear of the words. (The text the
  // page has is the text they keep clear of; 22 px is the least a head measures, and the body hangs below.)
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) stepped.push(async () => {
    const seen = await play(viewport, "dark", 40, ({ sky, w, seen }) => {
      const range = document.createRange(), words = [...document.querySelectorAll("[data-sky-avoid]")].map((el) => {
        range.selectNodeContents(el);
        const lines = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
        return [Math.min(...lines.map((r) => r.left)), Math.min(...lines.map((r) => r.top)), Math.max(...lines.map((r) => r.right)), Math.max(...lines.map((r) => r.bottom))];
      });
      const there = sky.debug().filter((g) => g.x > 0 && g.x < w);
      seen.push({ there: there.length, over: there.filter((g) => words.some(([l, t, r, b]) => g.x > l - 22 && g.x < r + 22 && g.y > t - 66 && g.y < b + 22)).length });
    }, { words: true });
    const over = seen.filter((o) => o.over).length;
    check(middle(seen.map((o) => o.there)) >= 3 && over === 0, `${viewport.width}px: the first ghosts start clear of the words (${over} of ${seen.length} times not)`);
  });

  // Nothing hangs in the air round the branches: the kept picture has no dots and colons above ground.
  stepped.push(async () => {
    const { page } = await open("./?record=1,1,1,1", { width: 1280, height: 800 });
    const specks = await page.evaluate(async () => {
      const canvas = document.createElement("canvas"), P = CanvasRenderingContext2D.prototype, { fillText } = P;
      canvas.style.cssText = "position:fixed;left:0;top:0;width:1280px;height:800px";
      document.body.append(canvas);
      const n = { air: 0, earth: 0 };
      P.fillText = function (s, x, y) { if (this.canvas !== canvas && /[.:]/.test(s)) n[y < 690 ? "air" : "earth"]++; return fillText.call(this, s, x, y); };
      const { mount } = await import("./src/scene.js" + window.version), sky = mount(canvas, { gpu: false });
      sky.warm(false); // paints it now
      sky.destroy(); P.fillText = fillText;
      return n;
    });
    check(specks.air === 0 && specks.earth > 50, `no specks in the air round the branches (${specks.air}, and ${specks.earth} in the earth)`);
    await page.close();
  });

  // Every line above ground can be read by day and by night, whatever drifts behind it: at least 4.5 : 1
  // against each spot of the scene it stands on. And the roots keep below ground.
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 2560, height: 1440 }]) for (const theme of ["dark", "light"]) stepped.push(async () => {
    const page = await browser.newPage({ viewport, colorScheme: theme });
    await page.goto(url);
    await page.waitForFunction(() => window.ghostRealm?.thread !== "starting" && document.fonts.status === "loaded" && document.querySelector(".roots").textContent);
    let worst = [99, ""];
    for (let shot = 0; shot < 4; shot++) {
      await page.evaluate(() => window.ghostRealm.simulate(7));
      await page.waitForTimeout(900);
      const lines = await page.evaluate(() => ["header h1 a", "header .light", ".many", ".doing", ".how", ".down"].map((name) => {
        const el = document.querySelector(name), range = document.createRange();
        range.selectNodeContents(el);
        let alpha = 1; // of the element itself; words just changing are not looked at
        for (let e = el; e; e = e.parentElement) alpha *= el.getAnimations().length && e === el ? 1 : +getComputedStyle(e).opacity;
        return { name, alpha, color: getComputedStyle(el).color, rects: [...range.getClientRects()].filter((r) => r.width > 2).map((r) => [r.left, r.top, r.width, r.height]) };
      }));
      await page.evaluate(() => { const s = document.createElement("style"); s.id = "unwritten"; s.textContent = "header *, .now *, .down { color: transparent !important; text-shadow: none !important; }"; document.head.append(s); });
      await page.waitForTimeout(100);
      const png = (await page.screenshot()).toString("base64");
      await page.evaluate(() => document.getElementById("unwritten").remove());
      const found = await page.evaluate(async ({ png, lines }) => {
        const image = new Image(); image.src = "data:image/png;base64," + png; await image.decode();
        const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d", { willReadFrequently: true }); ctx.drawImage(image, 0, 0);
        const probe = new OffscreenCanvas(1, 1).getContext("2d");
        const lum = (c) => { const [r, g, b] = c.map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        let worst = [99, ""];
        for (const { name, alpha, color, rects } of lines) {
          probe.fillStyle = color; probe.fillRect(0, 0, 1, 1);
          const ink = [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3);
          for (const [x0, y0, w, h] of rects) for (let y = y0; y + 12 <= y0 + h; y += 12) for (let x = x0; x + 12 <= x0 + w; x += 12) {
            const d = ctx.getImageData(x, y, 12, 12).data, behind = [0, 1, 2].map((n) => { let sum = 0; for (let k = n; k < d.length; k += 4) sum += d[k]; return sum / 144; });
            const a = lum(ink.map((v, n) => v * alpha + behind[n] * (1 - alpha))), b = lum(behind), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
            if (ratio < worst[0]) worst = [ratio, name];
          }
        }
        return worst;
      }, { png, lines });
      if (found[0] < worst[0]) worst = found;
    }
    check(worst[0] >= 4.5, `${viewport.width}px, ${theme}: every line above ground can be read (at least ${worst[0].toFixed(1)} : 1, ${worst[1]})`);
    if (theme === "dark") {
      const above = await page.evaluate(() => document.querySelector(".soil").getBoundingClientRect().top - document.querySelector(".roots").getBoundingClientRect().top);
      check(above <= 0, `${viewport.width}px: the roots keep below ground (${Math.max(0, Math.round(above))} px of them above)`);
    }
    await page.close();
  });

  // The first line counts the ghosts there are, not those there were. They may come and go faster than it
  // is said: what counts is how long ago the number that stands there was last the right one.
  timed.push(async () => {
    const { page } = await open("./", { width: 1280, height: 800 });
    await page.waitForFunction(() => window.ghostRealm?.thread === "worker");
    const latest = await page.evaluate(async () => {
      const { tell } = await import("./src/tell.js" + window.version), t0 = performance.now(), right = {};
      let latest = 0;
      while (performance.now() - t0 < 9000) {
        const { count } = tell(await window.ghostRealm.debug(), innerWidth, innerHeight), now = performance.now();
        right[count] = now;
        latest = Math.max(latest, now - (right[document.querySelector(".many").textContent] ?? t0));
        await new Promise((r) => setTimeout(r, 50));
      }
      return latest;
    });
    check(latest < 3000, `the first line keeps count (at most ${Math.round(latest)} ms late)`);
    await page.close();
  });

  // The two lines over many minutes, half of them with a visitor who scares a ghost now and then: with a
  // mouse on a desktop, with a finger on a phone, and with a finger where less motion is asked for, so that
  // the scene goes at a fifth of its speed. Whatever they say stays long enough to be read, unless something
  // about the visitor comes up, but not long after it is over; they never contradict each other; the count
  // is never far behind; and who is to be seen is counted.
  for (const [viewport, calm] of [[{ width: 1280, height: 800 }], [{ width: 390, height: 844 }], [{ width: 390, height: 844 }, true]]) stepped.push(async () => {
    const seen = await play(viewport, "dark", 12, ({ sky, pass, w, h, seen, more: pace }) => {
      const say = window.teller(), right = {}, cut = [], visited = seen.length % 2, mouse = visited && w > 640, away = -1e5;
      const about = (words) => /吓跑|在看你|朝你|回头看你/.test(words), some = (words) => { const m = /有(.)只/.exec(words); return m ? "零一两三四五六七八九十".indexOf(m[1]) : 0; };
      const at = (type, x, y) => document.body.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, bubbles: true }));
      let shown = null, told = 0, frights = 0, first = 0, reworded = 0, late = 0, few = 0, enough = 0, odds = 0, stale = 0, goes = 0, tapped = 0, moved = 0, look = 0.3;
      at("pointermove", away, away);
      for (let t = 0; t < 60; ) {
        t += look; pass(look * pace, 1 / 30); look = 0.3;
        const ghosts = sky.debug(), there = ghosts.filter((g) => g.vis > 0.3 && g.x > 0 && g.x < w && g.y > 0 && g.y < h);
        const target = visited && t > tapped + 9 && there.find((g) => g.vis > 0.6 && !g.scared && g.x > 20 && g.x < w - 20 && g.y > 20 && g.y < h - 60);
        if (!mouse) at("pointermove", away, away); // the finger is gone again
        else if (t > moved + 5) { moved = t; at("pointermove", w * (0.3 + 0.5 * Math.random()), h * (0.2 + 0.5 * Math.random())); }
        right[window.tell(ghosts, w, h, "").count] = t;
        const now = say(ghosts, w, h, t * 1000 + 1);
        if (now) {
          if (!shown || now.deed !== shown.deed || now.deed === "scared" && now.many > shown.many) { // another line, not the same with its number put right
            const sooner = shown && about(now.doing) && !about(shown.doing);
            if (shown && now.deed !== "scared" && (t - first < (sooner ? 0.65 : 1.95) || t - reworded < (sooner ? 0.65 : 1.95))) cut.push(`${shown.doing} ${(t - reworded).toFixed(1)} s`);
            first = t; told++;
            if (now.deed === "scared") frights++;
          }
          if (now.doing !== shown?.doing) reworded = t;
          shown = now; goes = t;
        }
        if (target) { at("pointermove", target.x + 6, target.y + 4); at("pointerdown", target.x + 6, target.y + 4); tapped = moved = t; look = 0.12; }
        if (!shown) { enough = t; continue; }
        late = Math.max(late, t - (right[shown.count] ?? 0));
        const n = some(shown.count), words = shown.doing, deed = shown.deed, fright = ghosts.some((g) => g.scared);
        if (n >= there.length) enough = t;
        few = Math.max(few, t - enough);
        if (/^都被/.test(words) ? n > 0 : deed === "scared" ? false : fright || (n === 0) !== /等一会儿/.test(words) || some(words) > n || words[0] === "它" && n !== 1 || /^[都各]|另一只/.test(words) && n < 2) odds++;
        if (deed === "scared" ? fright : window.tell(ghosts.filter((g) => !g.scared && (g.mood === deed || !/linger|approach|retreat/.test(g.mood))), w, h, deed, true).deed === deed) goes = t;
        stale = Math.max(stale, t - goes);
      }
      seen.push({ told, frights, cut, odds, late, few, stale });
    }, { more: calm ? 0.2 : 1, module: "tell.js", unseen: true, calm });
    const all = (key) => seen.reduce((sum, o) => sum + o[key], 0), most = (key) => Math.max(...seen.map((o) => o[key])), cut = seen.flatMap((o) => o.cut), where = `${viewport.width}px${calm ? ", less motion" : ""}`;
    check(all("told") > 60 && all("frights") > 10 && !cut.length, `${where}: every line stays long enough to be read (${cut.length} of ${all("told")} do not, ${all("frights")} about a fright${cut.length ? `; ${cut[0]}` : ""})`);
    check(most("stale") < 5, `${where}: none stays long after it is over (at most ${most("stale").toFixed(1)} s)`);
    check(all("odds") === 0, `${where}: the two lines never contradict each other or a fright (${all("odds")} times)`);
    check(most("late") < 2.7, `${where}: the count is never far behind (at most ${most("late").toFixed(1)} s)`);
    check(most("few") < 3, `${where}: nobody in sight goes uncounted for long (at most ${most("few").toFixed(1)} s)`);
  });

  // What those minutes meet too rarely, by hand: who is there at t seconds, looked at every 0.3 s.
  stepped.push(async () => {
    const { page } = await open("./?record=1,1,1,1", { width: 400, height: 300 });
    const told = await page.evaluate(async () => {
      const { teller } = await import("./src/tell.js" + window.version);
      const ghost = (mood, scared = false) => ({ k: "wraith", x: 9, y: 9, vis: 1, mood, scared });
      const lines = (who, what = "doing") => { const say = teller(), out = []; for (let t = 0.3; t < 30; t += 0.3) { const now = say(who(t), 99, 99, t * 1000); if (now) out.push([t, now[what]]); } return out; };
      return {
        risen: lines((t) => [ghost(t > 4.5 && t < 7 ? "emerge" : "wander"), ghost("wander"), ...(t > 6 && Math.floor(t / 1.2) % 2 ? [ghost("wander")] : [])]),
        more: lines((t) => [ghost("wander", t > 6 && t < 7.2), ghost("wander", t > 6.6 && t < 7.8), ghost("wander"), ghost("wander")]),
        fewer: lines((t) => [ghost("wander", t > 6 && t < 7.2 || t > 8.1 && t < 9.3), ghost("wander", t > 6 && t < 7.2), ghost("wander", t > 6 && t < 7.2), ghost("wander")]),
        gone: lines((t) => [ghost("wander"), ghost("wander"), ...(t < 6 ? [ghost("wander")] : [])], "count"),
      };
    });
    const after = (lines, from, words) => lines.find(([t, now]) => t > from && words.test(now))?.[0] - from;
    const over = after(told.risen, 7, /^(?!.*土里)/), two = after(told.more, 6.6, /有两只被你吓跑了/), one = after(told.fewer, 8.1, /有一只被你吓跑了/), left = after(told.gone, 6, /有两只在/);
    check(over < 5, `a line goes soon after it is over, however often the count changes (${over.toFixed(1)} s)`);
    check(two < 0.5, `another one scared away is told at once (${two.toFixed(1)} s)`);
    check(one < 0.5, `so is one scared away after three others (${one.toFixed(1)} s)`);
    check(left < 1, `the count is put right within a second (${left.toFixed(1)} s)`);
    await page.close();
  });

  // Words that turn out to be the right ones after all, while they fade out: they stay. (The scene is a
  // stand-in: a ghost is scared again 40 ms after the line about the last fright began to make way, which
  // takes 140. The clock runs fast. If the line has changed three times, the two did not overlap: once more.)
  const saidLast = async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.addInitScript(() => {
      const now = performance.now.bind(performance), later = window.setTimeout;
      performance.now = () => now() * 6;
      window.setTimeout = (f, ms, ...more) => later(f, ms === 120 ? 40 : ms, ...more);
    });
    await page.route("**/src/realm.js*", (route) => route.fulfill({ contentType: "text/javascript", body: `
      let calm = 0;
      const ghost = (scared) => ({ k: "wraith", mood: "wander", vis: 1, x: 100, y: 100, scared });
      window.said = [];
      new MutationObserver(() => window.said.push(document.querySelector(".doing").textContent)).observe(document.querySelector(".doing"), { childList: true, characterData: true, subtree: true });
      export const mountRealm = () => ({ thread: "stand-in", setTheme: async () => {}, measure: async () => {}, stats: async () => ({}), debug: async () => {
        const scared = window.said.length === 0 || calm === 2;
        if (!scared && performance.now() - window.since > 4300 && !calm) { calm = 1; dispatchEvent(new Event("pointerdown")); return [ghost(false), ghost(false)]; }
        if (calm === 1) { calm = 2; return [ghost(true), ghost(false)]; }
        window.since ??= performance.now();
        return [ghost(scared), ghost(false)];
      } });` }));
    await page.goto(url);
    await page.waitForFunction(() => window.said?.length > 1, null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(400);
    const said = await page.evaluate(() => window.said);
    await page.close();
    return said;
  };
  timed.push(async () => {
    let said = [];
    for (let i = 0; i < 3 && said.length !== 2; i++) said = await saidLast();
    check(said.length === 2 && said[1] === "有一只被你吓跑了。", `what is said last is what stays (${said.join(" ")})`);
  });

  // The recording loops without a jump: the last frame leads into the first as any frame into the next.
  stepped.push(async () => {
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
  });

  // In the README the picture is shown at two thirds of its size: the bare trees have to survive that. How
  // much their branches differ from the sky between them, where the taller one stands and nothing drifts.
  for (const theme of ["dark", "light"]) stepped.push(async () => {
    const { page } = await open(`./?record=1320,450,240,24&theme=${theme}&embed`, { width: 1320, height: 450 });
    await page.waitForFunction(() => window.__sky && document.fonts.status === "loaded");
    const seen = await page.evaluate(async () => {
      const ctx = new OffscreenCanvas(858, 292).getContext("2d", { willReadFrequently: true }), out = [];
      ctx.imageSmoothingQuality = "high";
      for (const i of [0, 60, 120, 180]) {
        ctx.drawImage(await createImageBitmap(await (await fetch(window.__sky.frame(i))).blob()), 0, 0, 858, 292);
        const w = 90, h = 130, d = ctx.getImageData(700, 30, w, h).data, v = Array.from({ length: w * h }, (_, k) => 0.3 * d[4 * k] + 0.6 * d[4 * k + 1] + 0.1 * d[4 * k + 2]);
        let sum = 0, dark = 0, n = 0;
        for (let y = 6; y < h - 6; y += 2) for (let x = 6; x < w - 6; x += 2) { // each spot against the middle of what is round it
          const near = [];
          for (let b = -6; b <= 6; b += 2) for (let a = -6; a <= 6; a += 2) near.push(v[(y + b) * w + x + a]);
          const off = near.sort((p, q) => p - q)[near.length >> 1] - v[y * w + x];
          sum += off * off; if (off > 3) dark++; n++;
        }
        out.push({ off: Math.sqrt(sum / n), dark: (100 * dark) / n });
      }
      return out;
    });
    const off = middle(seen.map((o) => o.off)), dark = middle(seen.map((o) => o.dark)); // the light along the limbs, and how much of the sky they take up
    check(theme === "dark" ? off >= 3.6 && dark >= 10 : off >= 35, `record, ${theme}: the tree can be seen at the size of a README (${off.toFixed(1)}/255 off the sky, ${dark.toFixed(1)}% of it dark)`);
    await page.close();
  });

  // A recording can be drawn at more pixels than it is laid out in.
  stepped.push(async () => {
    const { page } = await open("./?record=320,120,8,24,1.5&theme=dark&embed", { width: 320, height: 120 });
    await page.waitForFunction(() => window.__sky);
    const size = await page.evaluate(async () => { const b = await createImageBitmap(await (await fetch(window.__sky.frame(0))).blob()); return [b.width, b.height].join("x"); });
    check(size === "480x180", `record: scale 1.5 draws 320x120 at ${size}`);
    await page.close();
  });

  // The same frame recorded twice is the same picture.
  stepped.push(async () => {
    const shots = [];
    for (let i = 0; i < 2; i++) {
      const { page } = await open("./?record=320,120,8,24&theme=dark", { width: 320, height: 120 });
      await page.waitForFunction(() => window.__sky);
      shots.push(await page.evaluate(async () => { await document.fonts.ready; return window.__sky.frame(3); }));
      await page.close();
    }
    check(shots[0] === shots[1], "record: the same frame comes out the same each time");
  });

  // Record mode: tools/record.mjs takes frames 0..n-1 in order. They must differ from one another,
  // and the loop must close: frame 0 rendered again after the last frame stays far closer to the
  // first frame 0 than two neighbouring frames are to each other (afterimages make it not exact).
  stepped.push(async () => {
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
  });

  // Whatever they do is told in one line: a second one would push the words below it down, and up again.
  stepped.push(async () => {
    const { page } = await open("./", { width: 430, height: 844 });
    const broken = [];
    for (const [width, height] of [[430, 800], [390, 800], [375, 800], [360, 800], [320, 800], [375, 550], [320, 480]]) {
      await page.setViewportSize({ width, height });
      broken.push(...await page.evaluate(async (width) => {
        const { tell } = await import(`./src/tell.js${window.version}`), told = document.querySelector(".doing"), line = told.cloneNode();
        const at = { vis: 1, x: 10, y: 10 }, moods = ["linger", "approach", "retreat", "investigate", "wail", "emerge", "materialize", "circle", "follow", "sink", "hover", "wander"];
        const texts = [...moods.map((mood) => tell([{ ...at, mood }, at], 100, 100, "").doing), tell([{ ...at, k: "passer" }, at], 100, 100, "").doing, tell([{ ...at, scared: true }, at], 100, 100, "").doing];
        told.after(line);
        line.textContent = "它";
        const one = line.getBoundingClientRect().height;
        const wrapped = texts.filter((text) => { line.textContent = text; return line.getBoundingClientRect().height > one * 1.2; });
        line.remove();
        return [...new Set(texts)].length < 12 ? ["too few to tell"] : wrapped.map((text) => `${width}x${innerHeight} ${text}`);
      }, width));
    }
    check(!broken.length, `phone: whatever they do is told in one line${broken.length ? ": not " + broken.join(" ") : ""}`);
    await page.close();
  });

  for (const part of timed) await part();
  await Promise.all(Array.from({ length: Math.min(6, availableParallelism()) }, async () => { while (stepped.length) await stepped.shift()(); }));
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
