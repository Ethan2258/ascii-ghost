// A ghost's head and face, as a density field: shape space is in head radii, origin at the
// centre of the head, y down. 1 is solid, 0 empty. The head is a hooded wisp of smoke, narrower
// at the crown, flowing seamlessly into the shroud spine. The face is cut out as deep hollows.
import { clamp, smoothstep } from "./util.js?v=e3b83442";

// [eye angle, eye y, eye half-width, eye half-height, eye slant, mouth y, mouth half-width, mouth half-height]
// The face lies on the round front of the head: an eye sits at an angle (radians) to either side of the
// nose, and all of it goes round with the head as it turns, narrowing toward the side.
// slant > 0 droops the outer corner (sorrow), < 0 lifts it (anger)
const FACES = [
  [0.48, -0.18, 0.16, 0.26, 0.14, 0.48, 0.145, 0.21], // terror: tall hollow eyes, wide wailing mouth
  [0.52, -0.12, 0.2, 0.15, -0.5, 0.42, 0.13, 0.13], // anger: sharp slanted eyes, tense hollow mouth
  [0.46, -0.15, 0.17, 0.18, 0.5, 0.46, 0.115, 0.2], // sorrow: drooping eyes, long hollow moan
];
const ROUND = 0.6, TURN = 0.36; // the radius the face lies on, and how far the head turns to look aside (radians)

/** Work out once what a pose needs for every point: { wave, gape, eye, lookX, lookY, reach, face
 *  (false, or 0..2), slim, asym, hood, stretch, bold (larger eyes and mouth, for a face seen small) }. `radius` bounds everything wraithAt can draw. */
export function poseWraith(p) {
  const hood = p.hood ?? 0.06, st = p.stretch || 0; // st > 0 draws the head out tall, < 0 squashes it
  p.hood = hood;
  p.wide = 0.84 * p.slim;
  p.tall = 1.08 * (1 + 0.2 * st); p.tallUp = p.tall + hood * 0.15;
  p.radius = Math.max(1.06 * p.wide * 1.18, 1.06 * p.tallUp + 0.08) + 0.02;
  p.arms = null;
  if (p.reach > 0.12) { // curved spectral sleeves lifting from the cloak when reaching toward a nearby cursor
    const rch = Math.min(1, p.reach * 1.35);
    p.arms = [-1, 1].map((s) => {
      const ax0 = s * 0.52 * p.slim, ay0 = 0.58;
      const ax1 = s * (1.12 + 0.3 * rch), ay1 = 0.5 - 0.6 * rch + 0.12 * Math.sin(p.wave * 0.85 + s); // a short, soft sleeve, not a stick
      const vx = ax1 - ax0, vy = ay1 - ay0;
      return { rch, ax0, ay0, vx, vy, ll: vx * vx + vy * vy || 1 };
    });
    p.radius = Math.max(p.radius, 2.4 + 0.6 * p.slim);
  }
  if (p.face === false) return p;
  const F = FACES[p.face | 0], A = p.asym || 0, bold = p.bold || 1;
  const turn = p.lookX * TURN, across = ROUND * p.slim * (1 + 0.15 * (bold - 1)), nod = p.lookY * 0.07; // a narrow head has a narrow face
  p.eyes = [-1, 1].map((s) => {
    const big = bold * (1 + 0.14 * A * s), a = s * F[4], at = s * F[0] + turn;
    return {
      s, cx: across * Math.sin(at), cy: F[1] + nod + 0.015 * A * s, ca: Math.cos(a), sa: Math.sin(a),
      w: F[2] * big * p.slim * Math.cos(at), h: F[3] * big * p.eye * (1 + 0.3 * Math.max(0, st)) + 0.035, // eyes go long in a wail
      len: 0.32 + 0.14 * A * s,
    };
  });
  p.mw = F[6] * bold * p.slim * Math.cos(turn) * (1 + 0.34 * p.gape); p.mh = F[7] * (1 + 0.6 * p.gape);
  p.mx = across * Math.sin(turn); p.my = F[5] + nod + 0.55 * (p.mh - F[7]); // the jaw drops: it opens downward
  return p;
}

/** The density at a point, for a pose from poseWraith. `wraithAt.hole` is how much eye or mouth was
 *  cut out there, `wraithAt.keep` what the same hollows leave of the shroud where it overlaps, and
 *  `wraithAt.full` the density without them. */
export function wraithAt(p, x, y) {
  // Hooded cranium: slightly peaked at the crown, widening gently into the upper shroud
  const crown = y < 0 ? 1 - p.hood * smoothstep(0, -1.05, y) : 1 + 0.18 * smoothstep(0, 0.85, y);
  const hx = x / (p.wide * crown);
  const hy = (y + 0.08) / (y < 0 ? p.tallUp : p.tall);
  const r2 = hx * hx + hy * hy;
  let d = smoothstep(1.06, 0.48, Math.sqrt(r2));

  if (p.arms) for (const { rch, ax0, ay0, vx, vy, ll } of p.arms) {
    const t = clamp(((x - ax0) * vx + (y - ay0) * vy) / ll, 0, 1);
    const bow = -Math.sin(t * Math.PI) * (0.18 + 0.1 * rch);
    const qx = ax0 + vx * t - x;
    const qy = ay0 + vy * t + bow - y;
    const th = (0.24 * (1 - t * 0.65) + 0.05) * p.slim;
    const arm = smoothstep(th * 1.75, th * 0.42, Math.hypot(qx, qy)) * (0.8 - 0.55 * t * t) * smoothstep(1, 0.7, t) * rch; // thins away to nothing at the tip
    if (arm > d) d = arm;
  }

  wraithAt.hole = 0; wraithAt.keep = 1; wraithAt.full = d;
  if (d < 0.02 || p.face === false) return d;
  const before = d;
  let keep = 1;

  for (const { s, cx, cy, ca, sa, w: ew, h: eh, len } of p.eyes) {
    const ex = x - cx, ey = y - cy;
    const u = (ex * ca + ey * sa) / ew, v = (-ex * sa + ey * ca) / eh;
    const e = u * u + v * v;
    if (e < 1.55) keep *= smoothstep(0.42, 1.55, e);
    // the hollow runs a little way down the face, as if it were melting
    const t = ey / len;
    if (t > 0 && t < 1) {
      const w = 0.055 * (1 - 0.65 * t), off = Math.abs(ex + 0.025 * Math.sin(ey * 9 + s));
      keep *= 1 - 0.45 * (1 - t) * smoothstep(w, w * 0.4, off);
    }
  }

  // Hollow mouth: always present, gaping wider in fright or when haunting the cursor
  const mw = p.mw, mh = p.mh;
  const mx = (x - p.mx) / mw, my = (y - p.my) / mh;
  const m = mx * mx + my * my;
  if (m < 1.55) keep *= smoothstep(0.42, 1.55, m);
  // and the mouth sags, dripping downward into the shroud
  const mt = (y - p.my - mh * 0.6) / 0.42;
  if (mt > 0 && mt < 1) {
    const w = mw * 0.42 * (1 - mt);
    keep *= 1 - 0.55 * (1 - mt) * smoothstep(w, w * 0.45, Math.abs(x - p.mx));
  }

  d *= keep;
  wraithAt.keep = keep; // the scene cuts the same hollows out of the shroud where it overlaps the face
  wraithAt.hole = before > 0.24 ? (1 - keep) * before : 0;
  return d;
}
