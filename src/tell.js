// What the ghosts are up to right now, in words: scene.js's debug() in, two sentences out; and when to
// say something new.
// The moods are the scene's own (see pickMood and step there); nothing here is made up.
const COUNT = "零一两三四五六七八九十";
const some = (n) => (n > 10 ? "十几只" : `${COUNT[n]}只`);

// [name, who counts, what they are doing]. The first three are about the visitor and come first.
const DEEDS = [
  ["linger", (g) => g.mood === "linger", "在看你。"],
  ["approach", (g) => g.mood === "approach", "朝你飘过来了。"],
  ["retreat", (g) => g.mood === "retreat", "走开了，还回头看你。"],
  ["investigate", (g) => g.mood === "investigate", "听见动静，过来看看。"],
  ["wail", (g) => g.mood === "wail", "仰起头在喊，没有声音。"],
  ["passer", (g) => g.k === "passer", "从你面前掠过。"],
  ["emerge", (g) => g.mood === "emerge", "正从土里出来。"],
  ["materialize", (g) => g.mood === "materialize", "刚在雾里成形。"],
  ["circle", (g) => g.mood === "circle", "绕着一座墓打转。"],
  ["follow", (g) => g.mood === "follow", "跟在另一只后面。"],
  ["sink", (g) => g.mood === "sink", "沉到墓碑中间去了。"],
  ["hover", (g) => g.mood === "hover", "停在半空，四处看。"],
];
const ABOUT_YOU = 3;

/** Tell about the ghosts on a canvas of width x height CSS pixels. `last` is the deed told before:
 *  another one is preferred, unless it concerns the visitor; or, with `keep`, the same one as long as it
 *  goes on. Returns { deed, urgent, here, count, doing, fits }: how many there are, and how few and how
 *  many there may be for what is said they do to go with it. */
export function tell(ghosts, width, height, last, keep = false) {
  const here = ghosts.filter((g) => g.vis > 0.3 && g.x > 0 && g.x < width && g.y > 0 && g.y < height), n = here.length;
  const count = n ? `现在有${some(n)}在。` : "现在一只也看不见。";
  const scared = ghosts.filter((g) => g.scared).length; // seen or not: they all but vanish
  const all = [2, Infinity], one = [1, 1];
  if (scared) return { deed: "scared", urgent: true, here: n, count, fits: [0, Infinity], doing: scared > 1 && scared === ghosts.length ? "都被你吓跑了。" : `有${some(scared)}被你吓跑了。` };
  if (!n) return { deed: "none", urgent: false, here: n, count, fits: [0, 0], doing: "等一会儿。" };
  const going = DEEDS.map(([deed, who, what], i) => ({ deed, urgent: i < ABOUT_YOU, what, n: here.filter(who).length })).filter((d) => d.n);
  const pick = going.find((d) => d.urgent) || going.find((d) => (d.deed === last) === keep) || going[0];
  if (!pick) return { deed: "drift", urgent: false, here: n, count, fits: n > 1 ? all : one, doing: n > 1 ? "各飘各的。" : "它自己在飘。" };
  const [fits, who] = pick.n < n ? [[pick.n, Infinity], `有${some(pick.n)}`] : n > 1 ? [all, "都"] : [one, "它"];
  return { deed: pick.deed, urgent: pick.urgent, here: n, count, fits, doing: who + pick.what };
}

/** What to say as time goes on. Hand the function this returns the ghosts a few times a second, with the
 *  canvas's size and the time in ms: it answers with tell()'s words when they are to change, else null.
 *  What concerns the visitor is told at once; the rest stays long enough to be read. Only the count is put
 *  right before that, once it has been wrong for a moment. */
export function teller() {
  let told = null, since = 0, wrong = 0;
  return (ghosts, width, height, time) => {
    const last = told ? told.deed : "";
    let now = tell(ghosts, width, height, last);
    const other = now.deed !== last;
    since ||= time; // the opening words have their moment too, once the scene is there
    const due = (other && now.deed === "scared") || time - since > (!told ? 600 : other && now.urgent ? 700 : 4200);
    wrong = told && now.count === told.count ? 0 : wrong + 1;
    if (!due) {
      if (!told || wrong < 3) return null;
      now = tell(ghosts, width, height, last, true); // the same deed, if it still goes on
      if (now.deed !== last) { // it is over, but was told just now: that stays, unless it is at odds with the count
        if (now.here >= told.fits[0] && now.here <= told.fits[1]) now = { ...told, count: now.count };
        else if (time - since < 2000) return null;
      }
    }
    since = due || now.deed !== last ? time : Math.max(since, time - 2400); // and nothing else changes right after it
    told = now; wrong = 0;
    return now;
  };
}
