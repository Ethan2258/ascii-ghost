// Browsers and Cloudflare keep scripts for hours, whatever the server says, and a visitor must not
// get a new scene.js with an old wraith.js. So the page and the scripts ask for each other as
// "./file.js?v=…", where v is a hash of everything in src/: all the old files, or all the new ones.
// After changing src/: node tools/version.mjs. tools/check.mjs fails until that is done.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const root = dirname(dirname(self));

/** The files whose references are out of date, as [path, what they should contain]. */
export function outdated() {
  const files = readdirSync(join(root, "src")).filter((f) => f.endsWith(".js")).sort().map((f) => join(root, "src", f));
  const reference = /(["']\.\/(?:src\/)?[\w-]+\.js)(?:\?v=\w*)?(?=["'])/g;
  const hash = createHash("sha256");
  for (const f of files) hash.update(readFileSync(f, "utf8").replace(reference, "$1").replaceAll("\r\n", "\n")).update("\0");
  const v = hash.digest("hex").slice(0, 8);
  return [join(root, "index.html"), ...files]
    .map((f) => { const now = readFileSync(f, "utf8"); return [f, now.replace(reference, `$1?v=${v}`), now]; })
    .filter(([, wanted, now]) => wanted !== now);
}

if (resolve(process.argv[1] ?? "") === self) for (const [file, text] of outdated()) { writeFileSync(file, text); console.log(file); }
