import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = join(root, "dist");

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

for (const file of ["index.html", "manifest.webmanifest", "sw.js"]) {
  await cp(join(root, file), join(output, file));
}

for (const directory of ["assets", "vendor"]) {
  await cp(join(root, directory), join(output, directory), {
    recursive: true,
  });
}

console.log("Static website prepared in dist/.");
