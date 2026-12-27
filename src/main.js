// The page around the scene: the theme switch (in-scene palette blend synced with CSS), the lines
// that tell what the ghosts are doing, the ground below, and record mode. The scene itself runs in a
// worker (realm.js), except in record mode, whose frame(i) hands back each picture at once.
import { mountRealm } from "./realm.js?v=7797ef2d";
import { tell } from "./tell.js?v=7797ef2d";

const canvas = document.getElementById("sky");
const params = new URLSearchParams(location.search);
const root = document.documentElement;

if (params.has("record")) {
  // ?record=1320,450,240,24[,scale][&embed]  →  window.__sky.frame(i) returns frame i as a PNG data URL;
  // with &embed it is drawn on GitHub's README background colour, with no backdrop of its own.
  const [width, height, frames, fps, scale] = (params.get("record") || "").split(",").map(Number);
  import("./scene.js?v=7797ef2d").then(({ mount }) => {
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
    document.querySelector('meta[name="theme-color"]').setAttribute("content", isLight ? "#88908e" : "#060808");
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
  const below = () => import("./soil.js?v=7797ef2d").then(({ dig }) => dig(document.querySelector(".soil")));
  document.fonts.ready.then(() => (window.requestIdleCallback ? requestIdleCallback(below, { timeout: 600 }) : setTimeout(below, 200)));
}

/** Keep the first lines telling what the ghosts are doing. What concerns the visitor is told at
 *  once; the rest stays long enough to be read. Only the count is put right before that, once it has
 *  been wrong for a moment. */
function watch(sky, changed) {
  const many = document.querySelector(".many"), doing = document.querySelector(".doing");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let told = "", counted = "", since = 0, wrong = 0, inView = true;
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
    const about = [await sky.debug(), canvas.clientWidth, canvas.clientHeight, told], time = performance.now();
    let now = tell(...about);
    const other = now.deed !== told;
    since ||= time; // the opening words have their moment too, once the scene is there
    const due = (other && now.deed === "scared") || time - since > (!told ? 600 : other && now.urgent ? 700 : 4200);
    wrong = now.count === counted ? 0 : wrong + 1;
    if (!due) {
      if (!told || wrong < 3) return;
      now = tell(...about, true); // the same deed, if it still goes on
    }
    since = due || now.deed !== told ? time : Math.max(since, time - 2400); // and nothing else changes right after it
    told = now.deed; counted = now.count; wrong = 0;
    say(many, now.count); say(doing, now.doing);
  }
  setInterval(look, 300);
  addEventListener("pointerdown", () => setTimeout(look, 120)); // it shows on them at once
}
