// The page around the scene: the theme switch (in-scene palette blend synced with CSS), the lines
// that tell what the ghosts are doing, the ground below, and record mode. The scene itself runs in a
// worker (realm.js), except in record mode, whose frame(i) hands back each picture at once.
import { mountRealm } from "./realm.js?v=e87db7be";
import { tell } from "./tell.js?v=e87db7be";

const canvas = document.getElementById("sky");
const params = new URLSearchParams(location.search);
const root = document.documentElement;

if (params.has("record")) {
  // ?record=1320,450,240,24[,scale][&embed]  →  window.__sky.frame(i) returns frame i as a PNG data URL;
  // with &embed it is drawn on GitHub's README background colour, with no backdrop of its own.
  const [width, height, frames, fps, scale] = (params.get("record") || "").split(",").map(Number);
  import("./scene.js?v=e87db7be").then(({ mount }) => {
    const sky = mount(canvas, { record: { width: width || 1320, height: height || 450, frames: frames || 240, fps: fps || 24, scale: scale || 1, embed: params.has("embed") } });
    sky.setTheme(params.get("theme") === "light");
    window.__sky = sky;
  });
} else {
  const THEME_KEY = "theme";
  const themeButton = document.querySelector(".light");
  const prefersLight = matchMedia("(prefers-color-scheme: light)");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const storedTheme = () => { try { return localStorage.getItem(THEME_KEY); } catch (e) { return null; } };

  const initialLight = storedTheme() ? storedTheme() === "light" : prefersLight.matches;
  const sky = mountRealm(canvas, { theme: initialLight ? "light" : "dark" });
  window.ghostRealm = sky;

  const THEME_FADE = 560; // ms; index.html's --theme-fade matches it
  function applyTheme(isLight, animate = false) {
    root.dataset.theme = isLight ? "light" : "dark"; // the page colours blend over --theme-fade (CSS)
    themeButton.setAttribute("aria-checked", String(isLight));
    document.querySelector('meta[name="theme-color"]').setAttribute("content", isLight ? "#c3cac7" : "#060808");
    return sky.setTheme(isLight, { duration: animate ? THEME_FADE : 0 }); // and the scene blends with them
  }

  /** The scene blends its own palette from one theme to the other while the ghosts drift on, and
   *  the page colours follow by CSS in the same time and ease: no snapshots, no masks. Switching
   *  again mid-way simply turns round from where it has got to. */
  function switchTheme() {
    const isLight = root.dataset.theme !== "light";
    try { // choosing what the system uses anyway means following it again
      if (isLight === prefersLight.matches) localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, isLight ? "light" : "dark");
    } catch (e) {}
    applyTheme(isLight, true);
  }

  themeButton.addEventListener("click", () => switchTheme());
  prefersLight.addEventListener("change", () => { if (!storedTheme()) applyTheme(prefersLight.matches, true); });

  let measuring = 0; // once a frame at most
  const remeasure = () => { measuring ||= requestAnimationFrame(() => { measuring = 0; sky.measure(); }); };
  addEventListener("resize", remeasure);
  document.fonts.addEventListener("loadingdone", remeasure);
  applyTheme(initialLight);
  watch(sky, remeasure);

  // Below ground nothing moves: it is laid out once the page above is up and running.
  const below = () => import("./soil.js?v=e87db7be").then(({ dig }) => dig(document.querySelector(".soil")));
  document.fonts.ready.then(() => (window.requestIdleCallback ? requestIdleCallback(below, { timeout: 600 }) : setTimeout(below, 200)));
}

/** Keep the first lines telling what the ghosts are doing. What concerns the visitor is told at
 *  once; the rest stays long enough to be read. */
function watch(sky, changed) {
  const many = document.querySelector(".many"), doing = document.querySelector(".doing");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let told = "", since = -1e9, inView = true;
  new IntersectionObserver((e) => { inView = e.at(-1).isIntersecting; }).observe(canvas);

  /** The old words fade out, the new ones in; `el` holds nothing but text. */
  async function say(el, words) {
    if (el.textContent === words) return;
    if (!still.matches) await el.animate({ opacity: [1, 0] }, { duration: 140, easing: "ease-in" }).finished;
    el.textContent = words;
    if (!still.matches) el.animate({ opacity: [0, 1] }, { duration: 320, easing: "ease-out" });
    changed();
  }
  async function look() {
    if (!inView || document.hidden) return;
    const now = tell(await sky.debug(), canvas.clientWidth, canvas.clientHeight, told), age = performance.now() - since;
    if (age < (now.urgent && now.deed !== told ? 700 : 4200) && !(now.deed === "scared" && told !== "scared")) return;
    told = now.deed; since = performance.now();
    say(many, now.count); say(doing, now.doing);
  }
  setInterval(look, 450);
  addEventListener("pointerdown", () => setTimeout(look, 120)); // it shows on them at once
}
