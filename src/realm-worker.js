// The scene on its own thread. scene.js runs here unchanged, drawing to the page's canvas through an
// OffscreenCanvas, so the page never waits for a frame: clicks, scrolling and the theme switch stay
// quick however slow the machine is.
//
// scene.js expects a page. The little it uses of one is stood in for below, from what realm.js sends.
// If scene.js starts using something new of the page, add it here too.
import { mount } from "./scene.js?v=cf9cf497";
import "./util.js?v=cf9cf497"; // scene.js's own imports, named here so that all four are fetched at once
import "./wraith.js?v=cf9cf497";
import "./glyphs.js?v=cf9cf497";

const page = { width: 0, height: 0, dpr: 1, reduced: false, avoid: [], dim: [] };

// The page's @font-face does not reach in here.
const face = new FontFace("Geist Mono", `url(${new URL("../fonts/geist-mono-latin-400-normal.woff2", import.meta.url)})`, { weight: "400" });
self.fonts.add(face);
const fontReady = face.load().catch(() => {}); // without it, the scene's fallback fonts

// A block of text is an element holding one text node, whose rects are the lines realm.js measured.
const block = (rects) => ({ rects, nodeValue: "text", closest: () => null });
self.window = self;
self.NodeFilter = { SHOW_TEXT: 4 };
self.getSelection = () => "";
self.matchMedia = () => ({ get matches() { return page.reduced; } }); // only asked about reduced motion
Object.defineProperty(self, "devicePixelRatio", { get: () => page.dpr });
let sight = () => {};
self.IntersectionObserver = class {
  constructor(callback) { sight = callback; }
  observe() {}
  disconnect() { sight = () => {}; }
};
self.document = {
  fonts: self.fonts,
  addEventListener: self.addEventListener.bind(self),
  removeEventListener: self.removeEventListener.bind(self),
  createElement: () => new OffscreenCanvas(1, 1), // only ever a canvas
  querySelectorAll: (selector) => (selector === "[data-sky-avoid]" ? page.avoid : page.dim).map(block),
  createTreeWalker: (el) => { let node = el; return { nextNode() { const n = node; node = null; return n; } }; },
  createRange: () => { let rects = []; return { selectNodeContents(n) { rects = n.rects; }, getClientRects: () => rects }; },
};

let sky = null;
const fire = (type, at) => self.dispatchEvent(Object.assign(new Event(type), at));
const pointer = ({ type, x, y }) => fire(type, { clientX: x, clientY: y });
const on = {
  mount({ canvas, light }) {
    Object.defineProperties(canvas, { clientWidth: { get: () => page.width }, clientHeight: { get: () => page.height } });
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0 }); // positions arrive relative to the canvas
    sky = mount(canvas, { theme: light ? "light" : "dark" });
  },
  page() {},
  resize() { fire("resize"); },
  sight({ seen }) { sight([{ isIntersecting: seen }]); },
  pointermove: pointer,
  pointerleave: pointer,
  pointerdown: pointer,
  async call({ id, name, args }) { self.postMessage({ id, value: await sky[name](...args) }); },
};
self.addEventListener("message", ({ data }) => { Object.assign(page, data.page); on[data.type](data); });

// Checked before asking for the canvas, which cannot be given back: an error up to here (no FontFace
// in workers, say) makes realm.js run the scene on the page instead. And not before the font is in:
// in a worker, Chrome keeps drawing with the fallback font for good if it was once used in its place.
if (typeof requestAnimationFrame !== "function" || !new OffscreenCanvas(1, 1).getContext("2d")) throw new Error("cannot draw in a worker");
Promise.race([fontReady, new Promise((late) => setTimeout(late, 3000))]).then(() => self.postMessage("ready"));
