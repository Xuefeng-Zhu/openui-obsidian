import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { createDemoVault } from "../scripts/create-demo-vault.mjs";

const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
function example(heading) {
  const section = readme.split(heading)[1]?.split("\n##")[0];
  const fence = section?.match(/^```openui(?:-stream)?\n[\s\S]*?^```$/m);
  assert.ok(fence, "Missing example in " + heading);
  return fence[0];
}

test("a blank vault contains only the release assets", async (t) => {
  const vault = await createDemoVault();
  t.after(() => rm(vault, { recursive: true, force: true }));
  const files = await readdir(vault, { recursive: true, withFileTypes: true });
  const assets = ["main.js", "manifest.json", "styles.css"];
  assert.deepEqual(files.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort(),
    assets.map(name => join(vault, ".obsidian", "plugins", "openui", name)));
  for (const name of assets) {
    assert.deepEqual(await readFile(join(vault, ".obsidian", "plugins", "openui", name)),
      await readFile(new URL("../" + name, import.meta.url)));
  }
});

// Use a separate Linux profile for the temporary vault.
async function withWindow(profile, run) {
  const child = spawn(process.env.OBSIDIAN_BIN, ["--user-data-dir=" + profile, "--remote-debugging-port=0"], {
    env: { ...process.env, XDG_CONFIG_HOME: join(profile, "..") },
    stdio: ["ignore", "inherit", "pipe"],
  });
  const exited = new Promise(resolve => {
    child.once("error", resolve);
    child.once("exit", resolve);
  });
  let browser;
  try {
    const endpoint = new Promise(resolve => {
      createInterface({ input: child.stderr }).on("line", line => {
        const match = line.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) resolve(match[1]);
        else console.error(line);
      });
    });
    const url = await Promise.race([endpoint, exited, delay(20000, undefined, { ref: false })]);
    if (url instanceof Error) throw url;
    assert.equal(typeof url, "string", "Obsidian did not start its debugging endpoint");
    browser = await chromium.connectOverCDP(url);
    const context = browser.contexts()[0];
    const matches = page => page.url().endsWith("/index.html");
    let page;
    for (let i = 0; i < 200 && !page; i++) {
      page = context.pages().find(matches);
      if (!page) await delay(100);
    }
    assert.ok(page, "Missing Obsidian vault window");
    page.setDefaultTimeout(15000);
    await run(page);
    await page.evaluate(() => window.electron.remote.app.quit()).catch(() => {});
    await Promise.race([exited, delay(5000, undefined, { ref: false })]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    if (browser?.isConnected()) await browser.close();
  }
}

test("Obsidian renders Hello, handles cancelled and confirmed writes, and explores tags", async (t) => {
  assert.ok(process.env.OBSIDIAN_BIN, "Set OBSIDIAN_BIN to the desktop executable");
  const root = await mkdtemp(join(tmpdir(), "openui-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = join(root, "obsidian");
  await mkdir(profile);
  const vault = await createDemoVault(root);
  await writeFile(join(profile, "obsidian.json"), JSON.stringify({
    vaults: { openuidemo: { path: vault, ts: Date.now(), open: true } },
  }));
  await writeFile(join(vault, ".obsidian/community-plugins.json"), '["openui"]');
  await withWindow(profile, async page => {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error" && /openui/i.test(message.text() + message.location().url)) {
        errors.push(message.text());
      }
    });
    // Trust only this disposable vault. Reload in the same process so the
    // setting is available at startup without waiting for a disk flush.
    await page.evaluate(() => localStorage.setItem("enable-plugin-openuidemo", "true"));
    await page.reload();
    await page.waitForFunction(() => window.app?.workspace?.layoutReady && window.app.plugins.plugins.openui);
    assert.equal(await page.evaluate(() => window.app.vault.adapter.getBasePath()), vault);
    const block = page.locator(".markdown-preview-view:visible .openui-block");
    async function openNote(path, source) {
      await page.evaluate(async ({ path, source }) => {
        const { workspace, vault } = window.app;
        const file = await vault.create(path, source);
        await workspace.getLeaf(false).openFile(file, { active: true, state: { mode: "preview" } });
      }, { path, source });
    }
    async function checkErrors() {
      assert.equal(await block.locator(".openui-diagnostics:visible, .openui-failures:visible").count(), 0);
      assert.deepEqual(errors, []);
    }
    await openNote("Hello.md", example("## Hello in a blank vault"));
    await block.locator('[data-component="TextContent"]').filter({ hasText: /^\s*Hello\s*$/ }).waitFor();
    await checkErrors();

    await openNote("Tracker.md", example("### Try the project tracker offline"));
    await block.filter({ hasText: "Streaming…" }).locator('.openui-content[aria-busy="true"]')
      .getByText("Project tracker", { exact: true }).waitFor();
    await block.locator(".openui-status").filter({ hasText: /^Done$/ }).waitFor({ state: "attached" });
    assert.equal(await block.locator("tbody tr").count(), 0);
    await block.locator("input").fill("Launch plan.md");
    await block.locator("textarea").fill("Plan the release");
    const createProject = block.getByRole("button", { name: "Create project" });
    await createProject.click();
    await page.locator(".modal").getByText("Launch plan.md", { exact: true }).waitFor();
    await page.locator(".modal").getByRole("button", { name: "Cancel" }).click();
    await block.getByRole("status").filter({ hasText: "Vault write cancelled." }).waitFor();
    assert.equal((await readdir(vault)).includes("Launch plan.md"), false);
    assert.equal(await block.locator("input").inputValue(), "Launch plan.md");
    assert.equal(await block.locator("textarea").inputValue(), "Plan the release");
    await checkErrors();

    await block.locator("textarea").focus();
    await createProject.click();
    await page.getByRole("button", { name: "Confirm write" }).click();
    await block.locator("tbody td").filter({ hasText: /^Launch plan\.md$/ }).waitFor();
    assert.deepEqual(await block.locator("tbody td").allInnerTexts(), ["Launch plan", "Launch plan.md"]);
    assert.match(await readFile(join(vault, "Launch plan.md"), "utf8"), /#project\s+Plan the release\s*$/);
    await block.locator("input").focus();
    assert.equal(await block.locator("textarea").inputValue(), "");
    assert.equal(await block.locator(".openui-field-error:visible").count(), 0);
    await checkErrors();

    await openNote("Tags.md", "```openui-stream\ntag-explorer\n```");
    await block.getByText("1 distinct tag", { exact: true }).waitFor();
    await block.getByRole("combobox").selectOption("#project");
    await block.getByText("1 matching note", { exact: true }).waitFor();
    await block.getByText("Launch plan.md", { exact: true }).waitFor();
    await checkErrors();

    await page.route("https://example.org/*.svg", route => route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="7"/></svg>',
    }));
    await openNote("Widgets.md", [
      "```openui",
      'root = Stack([tags, gallery, scores, TextContent("OK")])',
      'tags = TagBlock(["A", null, "B"])',
      'gallery = ImageGallery([{src:"https://example.org/a.svg",alt:"A"}, null, {src:"https://example.org/b.svg",alt:"B"}])',
      'scores = Slider("score", "discrete", 0, 10, 1, [1, null, 3], "Scores")',
      "```",
    ].join("\n"));
    await block.getByText("OK", { exact: true }).waitFor();
    assert.deepEqual(await block.locator(".openui-tag").allTextContents(), ["A", "B"]);
    const thumbnails = block.locator(".openui-gallery-thumbnail");
    assert.deepEqual(await thumbnails.evaluateAll(buttons => buttons.map(button => button.querySelector("img")?.alt)), ["A", "B"]);
    const sliders = block.locator('input[type="range"]');
    const values = () => sliders.evaluateAll(inputs => inputs.map(input => input.valueAsNumber));
    assert.deepEqual(await values(), [1, 3]);
    await sliders.nth(1).press("ArrowRight");
    assert.deepEqual(await values(), [1, 4]);
    assert.deepEqual(await block.locator(".openui-ranges output").allTextContents(), ["1", "4"]);
    await checkErrors();
  });
});
