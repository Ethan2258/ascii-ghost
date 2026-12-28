// Quick check without a browser: node tools/check.mjs
// Every script in src/ and tools/ must parse as an ES module. Each module in src/ is then
// linked the way a browser links it, without running it: every import must name a file
// that exists and an export that file provides, and bare specifiers fail, since the page
// has no import map. Every local file index.html links to must exist, it must ask ahead for all
// the worker needs, and the ?v= the scripts are asked for under must be up to date. Runs in about a second; tools/smoke.mjs is
// the full check in a real browser.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { outdated } from "./version.mjs";

const self = fileURLToPath(import.meta.url);
// Linking without running needs vm.SourceTextModule, which Node keeps behind a flag.
if (!vm.SourceTextModule) {
  const r = spawnSync(process.execPath, ["--experimental-vm-modules", "--disable-warning=ExperimentalWarning", self], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}

const root = dirname(dirname(self));
const rel = (file) => relative(root, file).replaceAll("\\", "/");
const failures = [];
const fail = (file, what) => failures.push(`${rel(file)}: ${what}`);
const list = (dir) => readdirSync(join(root, dir)).filter((f) => /\.m?js$/.test(f)).map((f) => join(root, dir, f));
const src = list("src");
const tools = list("tools");
const target = (from, spec) => resolve(dirname(from), spec.split("?")[0]); // ./file.js?v=… is ./file.js
const isRelative = (spec) => /^\.{1,2}\//.test(spec);

// 1. Syntax. --input-type=module because a .js file here has no package.json saying it is
// a module, and Node before 24.21 then checks only the part before the first import.
const syntax = new Map();
const syntaxError = (file) => {
  if (!syntax.has(file)) {
    const r = spawnSync(process.execPath, ["--check", "--input-type=module"], { input: readFileSync(file), encoding: "utf8" });
    syntax.set(file, r.status === 0 ? null : r.stderr.trim().replace(/^\[stdin\]:/, "line ").split("\n").slice(0, 5).join("\n"));
  }
  return syntax.get(file);
};
for (const file of [...src, ...tools]) {
  if (syntaxError(file)) fail(file, syntaxError(file));
}

// 2. Imports. A module's export names, found by linking it with everything it imports;
// null if that fails (the failing module reports its own problem below).
const exported = new Map();
async function exportsOf(file) {
  if (!exported.has(file)) {
    const made = new Map();
    const make = (f) => {
      if (!made.has(f)) made.set(f, new vm.SourceTextModule(readFileSync(f, "utf8"), { identifier: f }));
      return made.get(f);
    };
    try {
      const mod = make(file);
      await mod.link((spec, referrer) => {
        const f = target(referrer.identifier, spec);
        if (!isRelative(spec) || !existsSync(f) || syntaxError(f)) throw new Error("unresolved");
        return make(f);
      });
      exported.set(file, Reflect.ownKeys(mod.namespace).filter((k) => typeof k === "string"));
    } catch {
      exported.set(file, null);
    }
  }
  return exported.get(file);
}

// Each module is linked against stand-ins that export exactly what its imports export, so
// an error found here is about this file's own import statements.
class Reported extends Error {}
for (const file of src.filter((f) => !syntaxError(f))) {
  const mod = new vm.SourceTextModule(readFileSync(file, "utf8"), { identifier: file });
  try {
    await mod.link(async (spec) => {
      const f = target(file, spec);
      if (!isRelative(spec)) throw new Error(`imports "${spec}", which a browser cannot resolve without an import map`);
      if (!existsSync(f)) throw new Error(`imports ${spec}, which does not exist`);
      if (syntaxError(f)) throw src.includes(f) ? new Reported() : new Error(`imports ${spec}, which does not parse`);
      const names = await exportsOf(f);
      if (!names) throw src.includes(f) ? new Reported() : new Error(`imports ${spec}, whose own imports do not link`);
      return new vm.SyntheticModule(names, function () { for (const n of names) this.setExport(n, undefined); }, { identifier: f });
    });
  } catch (e) {
    if (!(e instanceof Reported)) fail(file, e.message);
  }
}

// Dynamic imports and new URL("./file", import.meta.url) in src/, and static imports in tools/
// (whose packages are not installed here): the files they name must exist. A dynamic import in
// tools/ runs inside the page, relative to the page's URL, so it is not checked.
const named = (file, pattern) => {
  for (const m of readFileSync(file, "utf8").matchAll(pattern)) {
    const spec = m[1] || m[2];
    if (!existsSync(target(file, spec))) fail(file, `names ${spec}, which does not exist`);
  }
};
for (const file of src) named(file, /\bimport\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g);
for (const file of src) named(file, /\bnew\s+URL\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*,\s*import\.meta\.url\s*\)/g);
for (const file of tools) named(file, /^\s*(?:import\s*["'](\.{1,2}\/[^"']+)["']|(?:import|export)\b[^"'()]*?\bfrom\s*["'](\.{1,2}\/[^"']+)["'])/gm);

// 3. Local files index.html links to, and the scripts it names.
const html = join(root, "index.html"), page = readFileSync(html, "utf8");
for (const m of page.matchAll(/\b(?:src|href)="([^"]*)"|"(\.\/src\/[^"]*)"/g)) {
  const path = (m[1] ?? m[2]).split(/[?#]/)[0];
  if (!path || path.startsWith("//") || /^[a-z][\w+.-]*:/i.test(path)) continue;
  if (!existsSync(join(root, path))) fail(html, `links to ${path}, which does not exist`);
}

// What the worker needs, directly or not, the page asks for all at once: a file that its list leaves out
// would hold the scene up for one more round trip.
const needed = new Set();
const need = (file) => {
  if (needed.has(file) || !existsSync(file)) return;
  needed.add(file);
  if (!page.includes(`"./${rel(file)}`)) fail(html, `does not ask for ./${rel(file)} ahead, which the worker needs`);
  for (const m of readFileSync(file, "utf8").matchAll(/\b(?:import|from)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) need(target(file, m[1]));
};
need(join(root, "src", "realm-worker.js"));

// 4. Scripts are asked for under the version of what is in src/ now (see tools/version.mjs).
for (const [file] of outdated()) fail(file, "asks for scripts under an old ?v=, so visitors would get old and new files mixed: run node tools/version.mjs");

for (const f of failures) console.log(`FAIL ${f}`);
console.log(failures.length ? `\n${failures.length} problem(s)` : `ok: ${src.length + tools.length} scripts parse, src/ links, index.html links resolve`);
process.exitCode = failures.length ? 1 : 0;
