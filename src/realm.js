// The page's side of the scene when it runs in a worker: hands the canvas to realm-worker.js and
// sends it what the scene would otherwise read off the page (the canvas's box, where the text is,
// the pointer, whether anyone can see it). Where a worker cannot draw, the same scene runs on this
// thread instead.
//
// Safari always takes the second way: WebKit's Linux build sometimes crashed when a page drawing
// from a worker was reloaded. The fault was in the Linux graphics driver, but until it has been
// tried on a real iPhone, Safari stays as it was.

/** mount()'s setTheme, measure, stats, debug and simulate, each returning a Promise. */
export function mountRealm(canvas, { theme } = {}) {
  let light = theme === "light";
  let thread = "starting";

  /** The lines of text on screen in each element marked `attr`, relative to the canvas: what
   *  scene.js's measure() reads, by the same rules. */
  function lines(attr, skip) {
    const o = canvas.getBoundingClientRect(), range = document.createRange(), blocks = [];
    for (const el of document.querySelectorAll(`[${attr}]`)) {
      if (skip && el.closest(skip)) continue;
      const rects = [], walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let t; (t = walk.nextNode());) {
        if (!t.nodeValue.trim()) continue;
        range.selectNodeContents(t);
        for (const r of range.getClientRects()) {
          if (r.width > 1 && r.height > 1) rects.push({ left: r.left - o.left, right: r.right - o.left, top: r.top - o.top, bottom: r.bottom - o.top, width: r.width, height: r.height });
        }
      }
      if (rects.length) blocks.push(rects);
    }
    return blocks;
  }
  const text = () => ({ dim: lines("data-sky-dim"), avoid: lines("data-sky-avoid", ".view:not([data-active])") });
  const box = () => ({ width: canvas.clientWidth, height: canvas.clientHeight, dpr: devicePixelRatio || 1 });

  async function inWorker() {
    if (navigator.vendor.startsWith("Apple") || !canvas.transferControlToOffscreen) throw new Error("not in this browser");
    const worker = new Worker(new URL("./realm-worker.js?v=e87db7be", import.meta.url), { type: "module" });
    try {
      await new Promise((ready, failed) => { worker.onmessage = ready; worker.onerror = failed; });
    } catch (e) {
      worker.terminate();
      throw e;
    }
    worker.onerror = null;

    // Every message may carry `page`: what has changed about the page since the last one.
    const send = (type, data, transfer) => worker.postMessage({ type, ...data }, transfer);
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const surface = canvas.transferControlToOffscreen(); // there is no taking it back
    send("mount", { canvas: surface, light, page: { ...box(), ...text(), reduced: reduced.matches } }, [surface]);
    thread = "worker";
    reduced.addEventListener("change", () => send("page", { page: { reduced: reduced.matches } }));

    const resized = () => send("resize", { page: { ...box(), ...text() } });
    new ResizeObserver(resized).observe(canvas);
    addEventListener("resize", resized); // devicePixelRatio changes (zoom) do not resize the box

    // Out of sight -- scrolled away, display:none, or a hidden tab -- it neither steps nor draws.
    let inView = true;
    const sight = () => send("sight", { seen: inView && !document.hidden, page: text() });
    new IntersectionObserver((entries) => { inView = entries[entries.length - 1].isIntersecting; sight(); }).observe(canvas);
    document.addEventListener("visibilitychange", sight);
    if (document.hidden) sight();

    const at = (e) => { const o = canvas.getBoundingClientRect(); return { x: e.clientX - o.left, y: e.clientY - o.top }; };
    addEventListener("pointermove", (e) => send("pointermove", at(e)), { passive: true });
    document.addEventListener("pointerleave", () => send("pointerleave"));
    addEventListener("pointerdown", (e) => { // scene.js's own rule for what is a click on the realm
      if (e.target.closest?.("a, button, input, textarea, [data-sky-ignore]") || String(getSelection() ?? "")) return;
      send("pointerdown", at(e));
    });

    const calls = new Map();
    let id = 0;
    worker.onmessage = ({ data }) => { calls.get(data.id)(data.value); calls.delete(data.id); };
    return (name, ...args) => new Promise((done) => {
      calls.set(++id, done);
      send("call", { id, name, args, page: name === "measure" ? text() : null });
    });
  }

  async function onPage() {
    const { mount } = await import("./scene.js?v=e87db7be");
    const sky = mount(canvas, { theme: light ? "light" : "dark" });
    thread = "page";
    return (name, ...args) => sky[name](...args);
  }

  const scene = inWorker().catch(onPage);
  const call = (name, ...args) => scene.then((run) => run(name, ...args));
  return {
    setTheme(isLight, options) { light = isLight; return call("setTheme", isLight, options); },
    measure: () => call("measure"),
    stats: () => call("stats"),
    debug: () => call("debug"),
    simulate: (...args) => call("simulate", ...args),
    /** Where the scene runs: "worker" or "page" ("starting" until that is settled). */
    get thread() { return thread; },
  };
}
