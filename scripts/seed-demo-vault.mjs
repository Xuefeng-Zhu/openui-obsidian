import { copyFile, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repo = await realpath(fileURLToPath(new URL("../", import.meta.url)));
const vault = resolve(process.argv[2] ?? join(dirname(repo), "openui-obsidian-vault"));
if (vault === repo || vault.startsWith(repo + sep) || basename(vault) !== "openui-obsidian-vault") {
  throw new Error("Choose an openui-obsidian-vault directory outside the repository.");
}
const port = Number(process.env.RELAY_PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid RELAY_PORT.");

const config = join(vault, ".obsidian");
const plugin = join(config, "plugins", "openui");
await mkdir(plugin, { recursive: true });
for (const asset of ["manifest.json", "styles.css", "main.js"]) {
  await copyFile(join(repo, asset), join(plugin, asset));
}

async function seed(path, source) {
  try {
    await writeFile(join(vault, path), source, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}

await seed(".obsidian/community-plugins.json", '["openui"]\n');
await seed(".obsidian/app.json", '{"showInlineTitle":false,"livePreview":true,"promptDelete":false}\n');
await seed(".obsidian/appearance.json", '{"theme":"moonstone","nativeMenus":false}\n');
await seed(".obsidian/plugins/openui/data.json", JSON.stringify({
  version: 1,
  files: {},
  settings: {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: "Qwen/Qwen3-30B-A3B-Instruct-2507",
    temperature: 0,
    maxTokens: 2048,
  },
}, null, 2) + "\n");

const examples = {
  "Task Dashboard": "task-dashboard",
  "Reading List": "reading-list",
  "Project Tracker": "project-tracker",
  "Tag Explorer": "tag-explorer",
};
for (const [title, example] of Object.entries(examples)) {
  const source = await readFile(join(repo, "examples", example + ".openui"), "utf8");
  await seed(title + ".md", "# " + title + "\n\n```openui\n" + source.trimEnd() + "\n```\n");
}

await mkdir(join(vault, "Field Notes"), { recursive: true });
await mkdir(join(vault, "Books"), { recursive: true });
await seed("Field Notes/Relay Survey.md", [
  "---", "tags: [project, field/relays]", "---", "# Relay Survey", "",
  "- [ ] Check the ridge relay battery", "- [ ] Map the northern trail",
  "- [ ] Confirm the next field visit", "- [x] Log the basecamp coordinates", "",
].join("\n"));
await seed("Field Notes/Basecamp.md", [
  "---", "tags: [field, logistics]", "---", "# Basecamp", "",
  "- [ ] Refill the first aid kit", "- [ ] Update the supply ledger", "",
].join("\n"));
for (const [title, author, status] of [
  ["A Field Guide to Getting Lost", "Rebecca Solnit", "Reading"],
  ["Braiding Sweetgrass", "Robin Wall Kimmerer", "To read"],
  ["The Living Mountain", "Nan Shepherd", "Finished"],
]) {
  await seed("Books/" + title + ".md", [
    "---", "tags: [reading]", "title: " + title, "author: " + author,
    "status: " + status, "---", "# " + title, "",
  ].join("\n"));
}
await seed("Survey Brief.md", "# Survey Brief\n\nDraft the field team's next briefing here.\n");
await seed("Field Summary.md", "# Field Summary\n\n");
await seed("Query Error.md", [
  "# Query recovery", "",
  "```openui",
  'root = Stack([InlineHeader("Field report lookup", "Read a Markdown file using a vault-relative path."), TextContent(report.content ?? "Waiting for the field report.")])',
  'report = Query("read_note", {path: "Field Notes/Ridge Report.md"})',
  "```", "",
].join("\n"));

console.log(vault);
