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
 *  goes on. Returns { deed, urgent, here, many, count, doing, fits }: how many there are, how many of them
 *  do it, and how few and how many there may be for what is said they do to go with it. */
export function tell(ghosts, width, height, last, keep = false) {
  // One that has just been scared away is not here, though it may still be seen going.
  const here = ghosts.filter((g) => !g.scared && g.vis > 0.3 && g.x > 0 && g.x < width && g.y > 0 && g.y < height), n = here.length;
  const count = n ? `现在有${some(n)}在。` : "现在一只也看不见。";
  const says = (deed, urgent, many, fits, doing) => ({ deed, urgent, here: n, many, count, doing, fits });
  const none = [0, 0], one = [1, 1], all = [2, Infinity], from = (k) => [k, Infinity];
  const scared = ghosts.filter((g) => g.scared).length;
  if (scared > 1 && scared === ghosts.length) return says("scared", true, scared, none, "都被你吓跑了。");
  if (scared) return says("scared", true, scared, from(0), `有${some(scared)}被你吓跑了。`);
  if (!n) return says("none", false, 0, none, "等一会儿。");
  const going = DEEDS.map(([deed, who, what], i) => ({ deed, urgent: i < ABOUT_YOU, what, n: here.filter(who).length })).filter((d) => d.n && (d.deed !== "follow" || n > 1)); // whom it follows is to be seen, too
  const pick = going.find((d) => d.urgent) || going.find((d) => (d.deed === last) === keep) || going[0];
  if (!pick) return says("drift", false, n, n > 1 ? all : one, n > 1 ? "各飘各的。" : "它自己在飘。");
  if (pick.n < n) return says(pick.deed, pick.urgent, pick.n, from(pick.deed === "follow" ? Math.max(2, pick.n) : pick.n), `有${some(pick.n)}${pick.what}`);
  return says(pick.deed, pick.urgent, n, n > 1 ? all : one, (n > 1 ? "都" : "它") + pick.what);
}

const READ = 2000; // ms: what it takes to read a line

/** What to say as time goes on. Hand the function this returns the ghosts a few times a second, with the
 *  canvas's size and the time in ms: it answers with tell()'s words when they are to change, else null.
 *  A line stays long enough to be read, unless something about the visitor comes up: that is told soon, and
 *  a fright at once. Only the count is put right before its time, once it has been wrong for a moment. */
export function teller() {
  let told = null, since = 0, worded = 0, wrong = 0; // told since when, in these very words since when; looks at a wrong count
  return (ghosts, width, height, time) => {
    const last = told ? told.deed : "";
    let now = tell(ghosts, width, height, last);
    if (last === "scared" && now.deed !== last) told = { ...told, many: 0 }; // that fright is over: the next is news, however few it takes
    const other = now.deed !== last, fright = now.deed === "scared" && (other || now.many > told.many);
    if (!since) since = worded = time; // the opening words have their moment too, once the scene is there
    const wait = !told ? 600 : !other || !now.urgent ? 4200 : told.urgent ? READ : 700;
    const due = now.doing !== told?.doing && time - since > wait && time - worded > Math.min(wait, READ);
    wrong = told && now.count === told.count ? 0 : wrong + 1;
    if (!fright && !due) {
      if (!told || wrong < 3) return null;
      now = tell(ghosts, width, height, last, true); // the same deed, if it still goes on
      if (now.deed !== last || last === "scared") { // it is over, but the words can stand a little longer, unless they are at odds with the count
        if (now.here >= told.fits[0] && now.here <= told.fits[1]) now = { ...told, count: now.count };
        else if (time - worded < READ) return null;
      }
    }
    if (fright || now.deed !== last) since = time;
    if (fright || now.doing !== told?.doing) worded = time;
    told = now; wrong = 0;
    return now;
  };
}
