import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const readJSON = async (name) => JSON.parse(await readFile(new URL(name, root), "utf8"));
const [manifest, packageInfo, lock, versions] = await Promise.all(
  ["manifest.json", "package.json", "package-lock.json", "versions.json"].map(readJSON),
);
const tag = process.argv[2];

assert.equal(manifest.id, "openui");
assert.equal(manifest.isDesktopOnly, false);
assert.equal(packageInfo.version, manifest.version);
assert.equal(lock.packages[""].version, manifest.version);
assert.equal(versions[manifest.version], manifest.minAppVersion);
if (tag !== undefined) assert.equal(tag, manifest.version, "The release tag must match the manifest version.");

for (const asset of ["main.js", "manifest.json", "styles.css"]) {
  const file = await stat(new URL(asset, root));
  assert.ok(file.isFile() && file.size > 0, `${asset} must be a non-empty release asset.`);
}
