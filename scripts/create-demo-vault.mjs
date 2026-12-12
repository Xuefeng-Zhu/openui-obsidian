import { copyFile, mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export async function createDemoVault(parent = tmpdir()) {
  const vault = await mkdtemp(join(parent, "openui-demo-"));
  const plugin = join(vault, ".obsidian", "plugins", "openui");
  await mkdir(plugin, { recursive: true });
  for (const asset of ["main.js", "manifest.json", "styles.css"]) {
    await copyFile(new URL("../" + asset, import.meta.url), join(plugin, asset));
  }
  return vault;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(await createDemoVault());
}
