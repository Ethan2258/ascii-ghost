// Quick check without a browser: node tools/check.mjs
// Every script parses, every relative import names a file and an export that exist, and
// every local file index.html links to is in the repository. Runs in well under a second;
// tools/smoke.mjs is the full check in a real browser.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const scripts = ["src", "tools"].flatMap((dir) =>
  readdirSync(join(root, dir)).filter((f) => /\.m?js$/.test(f)).map((f) => join(root, dir, f)));
const failures = [];
const fail = (file, what) => failures.push(`${relative(root, file).replaceAll("\\", "/")}: ${what}`);

for (const file of scripts) {
  const r = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (r.status !== 0) fail(file, r.stderr.trim().split("\n").slice(0, 5).join("\n"));
}

const exportsOf = (src) => {
  const names = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([\w$]+)/g)) names.add(m[1]);
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g))
    for (const part of m[1].split(",")) if (part.trim()) names.add(part.trim().split(/\s+as\s+/).pop());
  return names;
};
for (const file of scripts) {
  const src = readFileSync(file, "utf8");
  for (const m of src.matchAll(/import\s*(?:\{([^}]*)\}\s*from\s*)?["'](\.{1,2}\/[^"']+)["']/g)) {
    const target = join(dirname(file), m[2]);
    if (!existsSync(target)) { fail(file, `imports ${m[2]}, which does not exist`); continue; }
    const have = exportsOf(readFileSync(target, "utf8"));
    for (const part of (m[1] || "").split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0];
      if (name && !have.has(name)) fail(file, `imports ${name} from ${m[2]}, which does not export it`);
    }
  }
}

const html = join(root, "index.html");
for (const m of readFileSync(html, "utf8").matchAll(/\b(?:src|href)="(\.?\/?[^"#:?]+)(?:\?[^"]*)?"/g)) {
  if (!existsSync(join(root, m[1]))) fail(html, `links to ${m[1]}, which does not exist`);
}

for (const f of failures) console.log(`FAIL ${f}`);
console.log(failures.length ? `\n${failures.length} problem(s)` : `ok: ${scripts.length} scripts, imports and index.html links`);
process.exitCode = failures.length ? 1 : 0;
