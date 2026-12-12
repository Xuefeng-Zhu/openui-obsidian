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

// Use a separate Linux profile for both the starter window and the vault window.
async function withWindow(profile, suffix, run) {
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
    const matches = page => page.url().endsWith(suffix);
    let page;
    for (let i = 0; i < 200 && !page; i++) {
      page = context.pages().find(matches);
      if (!page) await delay(100);
    }
    assert.ok(page, "Missing Obsidian window " + suffix);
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

test("Obsidian renders Hello and streams, writes and refreshes Project tracker", async (t) => {
  assert.ok(process.env.OBSIDIAN_BIN, "Set OBSIDIAN_BIN to the desktop executable");
  const root = await mkdtemp(join(tmpdir(), "openui-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = join(root, "obsidian");
  await mkdir(profile);
  const vault = await createDemoVault(root);
  await withWindow(profile, "/starter.html", async page => {
    // Trust only this test vault in the disposable profile.
    await page.evaluate(() => localStorage.setItem("enable-plugin-openuidemo", "true"));
  });
  await writeFile(join(profile, "obsidian.json"), JSON.stringify({
    vaults: { openuidemo: { path: vault, ts: Date.now(), open: true } },
  }));
  await writeFile(join(vault, ".obsidian/community-plugins.json"), '["openui"]');
  await withWindow(profile, "/index.html", async page => {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error" && /openui/i.test(message.text() + message.location().url)) {
        errors.push(message.text());
      }
    });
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
    await block.getByRole("button", { name: "Create project" }).click();
    await page.locator(".modal").getByText("Launch plan.md", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Confirm write" }).click();
    await block.locator("tbody td").filter({ hasText: /^Launch plan\.md$/ }).waitFor();
    assert.deepEqual(await block.locator("tbody td").allInnerTexts(), ["Launch plan", "Launch plan.md"]);
    assert.match(await readFile(join(vault, "Launch plan.md"), "utf8"), /#project\s+Plan the release\s*$/);
    await checkErrors();
  });
});
