// Scaffolds prototypes/<name> from templates/prototype: pnpm new <name> ["one-line description"]
import { cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [name, description = "TODO: one sentence on what this prototype explores."] = process.argv.slice(2);
if (!name || !/^[a-z][a-z0-9-]*$/.test(name)) {
  console.error('Usage: pnpm new <kebab-case-name> ["one-line description"]');
  process.exit(1);
}

const root = fileURLToPath(new URL("..", import.meta.url));
const dest = join(root, "prototypes", name);
if (existsSync(dest)) {
  console.error(`prototypes/${name} already exists.`);
  process.exit(1);
}

cpSync(join(root, "templates", "prototype"), dest, { recursive: true });
const fill = (dir) => {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) fill(p);
    else writeFileSync(p, readFileSync(p, "utf8").replaceAll("__NAME__", name).replaceAll("__DESCRIPTION__", description));
  }
};
fill(dest);

console.log(`Created prototypes/${name}. Next: pnpm install, then add a row to the table in README.md.`);
