import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const mode = process.argv[2];
if (!["bootstrap", "screenshots", "polish-screenshots", "video"].includes(mode)) {
  throw new Error("Use bootstrap, screenshots, polish-screenshots, or video.");
}
const repo = fileURLToPath(new URL("..", import.meta.url));
const screenshotDir = join(repo, "docs/screenshots");
const videoDir = join(dirname(repo.replace(/\/$/, "")), "openui-obsidian-videos");
const endpoint = process.env.OBSIDIAN_CDP ?? "http://127.0.0.1:9294";
const browser = await chromium.connectOverCDP(endpoint);
const page = browser.contexts()[0].pages().find((candidate) => candidate.url().startsWith("app://obsidian.md/"));
assert(page, "The Obsidian window is missing.");
page.setDefaultTimeout(8000);

const prompt = 'Create a Stack with an InlineHeader titled "Ridge survey briefing" and six TextContent items. Give one practical instruction each for route, equipment, battery, weather, safety, and handoff. No tools or code fences.';
const title = /^Ridge survey briefing$/i;
const battery = "Check the ridge relay battery";
const survey = "Field Notes/Relay Survey.md";
const brief = "# Survey Brief\n\nDraft the field team's next briefing here.\n";
const reading = page.locator(".markdown-preview-view:visible .openui-block");
const preview = page.locator(".markdown-source-view:visible .openui-block");
const answer = page.locator(".openui-chat-assistant").last();
const button = (name) => page.getByRole("button", { name, exact: true });

async function openNote(path, source = false) {
  await page.evaluate(async ({ path, source }) => {
    const { workspace, vault } = window.app;
    const file = vault.getFileByPath(path);
    if (!file) throw new Error("Missing demo note " + path);
    const leaf = workspace.getMostRecentLeaf(workspace.rootSplit) ?? workspace.getLeaf(false);
    await leaf.openFile(file, { active: true, state: { mode: source ? "source" : "preview", source: false } });
    workspace.setActiveLeaf(leaf, { focus: true });
    if (source) {
      const editor = leaf.view.editor;
      editor.setCursor({ line: editor.lastLine(), ch: editor.getLine(editor.lastLine()).length });
    }
  }, { path, source });
}

async function dismissTooltip() {
  // Keep the pointer in the empty lower part of the demo vault's file explorer.
  const y = await page.evaluate(() => window.innerHeight - 85);
  await page.mouse.move(100, y);
  await page.locator(".tooltip:visible").first().waitFor({ state: "hidden" });
}

async function theme(dark) {
  await dismissTooltip();
  await page.evaluate((dark) => {
    if (document.body.classList.contains("theme-dark") !== dark) {
      window.app.commands.executeCommandById("theme:toggle-light-dark");
    }
  }, dark);
  await page.locator(dark ? "body.theme-dark" : "body.theme-light").waitFor();
}

async function prepare(width, height, zoom) {
  await page.waitForFunction(() => window.app?.workspace?.layoutReady);
  assert(await page.evaluate(() => window.app.vault.getName() === "openui-obsidian-vault" &&
    !!window.app.plugins.plugins.openui), "The demo vault and OpenUI must be loaded.");
  await page.bringToFront();
  await page.evaluate(({ width, height, zoom }) => {
    const win = window.electron.remote.getCurrentWindow();
    win.setBounds({ x: 0, y: 0, width, height });
    win.focus();
    window.electron.webFrame.setZoomFactor(zoom);
    window.app.workspace.detachLeavesOfType("openui-chat");
    window.app.workspace.rightSplit.collapse();
    window.app.workspace.leftSplit.expand();
    window.app.workspace.leftSplit.setSize(215 * zoom);
  }, { width, height, zoom });
  await theme(false);
  await page.locator(".workspace").waitFor();
  await delay(350);
}

async function openChat(width) {
  await page.evaluate(async (width) => {
    await window.app.plugins.plugins.openui.openChat();
    window.app.workspace.rightSplit.setSize(width);
  }, width);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).waitFor();
}

async function ask(capture) {
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
  const delivery = page.waitForResponse((response) =>
    response.url().startsWith("http://127.0.0.1:") && response.url().endsWith("/v1/chat/completions") &&
    response.request().method() === "POST", { timeout: 15000 });
  await button("Send").click();
  const response = await delivery;
  assert.equal(response.status(), 200, "Nebius relay response");
  assert.match(response.headers()["content-type"], /text\/event-stream/);

  const changes = new Set();
  let captured = false;
  const deadline = performance.now() + 18000;
  for (;;) {
    const { status, text } = await answer.evaluate((el) => ({
      status: el.querySelector(".openui-status").textContent,
      text: el.querySelector(".openui-content").textContent.trim(),
    }));
    if (status !== "Streaming…") {
      assert.equal(status, "Done");
      break;
    }
    if (text) changes.add(text);
    if (capture && !captured && text.length > 140) {
      await capture();
      captured = true;
    }
    if (performance.now() > deadline) throw new Error("The live stream did not finish.");
    await delay(65);
  }
  assert(changes.size >= 2, "Expected multiple visible updates during the live stream.");
  assert(!capture || captured, "Missed the mid-stream screenshot.");
  await answer.getByText(title).waitFor();
  assert.equal(await answer.locator(".openui-diagnostics:visible").count(), 0);
  console.log("Live Nebius stream rendered", changes.size, "distinct partial updates.");
}

async function invalidForm() {
  await reading.getByRole("cell", { name: "Relay Survey", exact: true }).waitFor();
  const path = reading.getByPlaceholder("Launch plan.md");
  await path.fill("");
  await reading.getByPlaceholder("What does this project aim to deliver?").fill("");
  await reading.getByRole("button", { name: "Create project", exact: true }).click();
  await reading.getByText("This field is required").filter({ visible: true }).first().waitFor();
  assert.equal(await reading.locator(".openui-field-error:visible").count(), 2);
  assert.equal(await reading.locator('[aria-invalid="true"]').count(), 2);
  assert.equal(await path.evaluate((el) => el === document.activeElement), true);
}

async function screenshot(name) {
  await dismissTooltip();
  await page.screenshot({ path: join(screenshotDir, name + ".png") });
}

async function formScreenshot() {
  await openNote("Project Tracker.md");
  await invalidForm();
  await screenshot("form-validation");
}

async function darkScreenshot() {
  await openNote("Task Dashboard.md");
  await theme(true);
  await reading.getByText("Task dashboard", { exact: true }).waitFor();
  await reading.getByRole("button", { name: "Complete", exact: true }).first().waitFor();
  await screenshot("dark-theme");
}

async function screenshots() {
  await mkdir(screenshotDir, { recursive: true });
  await prepare(1440, 840, 1);
  await openNote("Task Dashboard.md");
  await reading.getByText("Task dashboard", { exact: true }).waitFor();
  await reading.getByRole("button", { name: "Complete", exact: true }).first().waitFor();
  await screenshot("reading-view");

  await openNote("Reading List.md", true);
  await preview.getByText("Braiding Sweetgrass", { exact: true }).waitFor();
  await screenshot("live-preview");

  await formScreenshot();

  await openNote("Query Error.md");
  const retry = reading.getByRole("button", { name: "Retry query report" });
  await retry.waitFor();
  await screenshot("query-retry");
  await retry.click();
  await retry.waitFor();
  await reading.getByRole("alert").getByText(/Note not found/).waitFor();

  await openNote("Tag Explorer.md");
  await reading.getByRole("combobox").selectOption("#field");
  await reading.getByRole("cell", { name: "Field Notes/Relay Survey.md" }).waitFor();

  await darkScreenshot();

  await theme(false);
  await openChat(470);
  await ask(() => screenshot("live-chat"));
}

async function polishScreenshots() {
  await mkdir(screenshotDir, { recursive: true });
  await prepare(1440, 840, 1);
  await formScreenshot();
  await darkScreenshot();
}

async function caption(text) {
  await page.evaluate((text) => {
    let el = document.querySelector("#demo-caption");
    if (!el) {
      el = document.createElement("div");
      el.id = "demo-caption";
      el.setAttribute("aria-hidden", "true");
      el.style.cssText = "position:fixed;z-index:99999;left:50%;bottom:22px;transform:translateX(-50%);" +
        "max-width:90vw;padding:10px 19px;border-radius:8px;background:#1c1926;color:#fff;" +
        "border:1px solid #524768;border-left:4px solid #b79bff;font:600 18px/1.3 system-ui;" +
        "box-shadow:0 2px 10px #0005;pointer-events:none;white-space:nowrap";
      document.body.append(el);
    }
    el.textContent = text;
  }, text);
}

async function video() {
  assert(process.env.DISPLAY, "Set DISPLAY to the 1920x1080 Xvfb display.");
  await mkdir(videoDir, { recursive: true });
  await prepare(1920, 1080, 1.2);
  const projectPath = await page.evaluate(async ({ brief, survey, battery }) => {
    const { vault } = window.app;
    await vault.modify(vault.getFileByPath("Survey Brief.md"), brief);
    await vault.process(vault.getFileByPath(survey), (source) =>
      source.replace("- [x] " + battery, "- [ ] " + battery));
    let name = "Ridge Handoff.md";
    for (let index = 2; vault.getFileByPath(name); index++) name = "Ridge Handoff " + index + ".md";
    return name;
  }, { brief, survey, battery });
  await openNote("Task Dashboard.md");
  await reading.getByRole("combobox").selectOption("open");
  const task = reading.getByRole("row", { name: new RegExp(battery) });
  await task.waitFor();
  await caption("OpenUI for Obsidian · A vault task dashboard");

  const raw = join(videoDir, "openui-obsidian-capture.mkv");
  const pending = join(videoDir, ".openui-obsidian-capture.mkv");
  const recorder = spawn("ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "warning", "-y",
    "-f", "x11grab", "-framerate", "30", "-video_size", "1920x1080", "-draw_mouse", "0",
    "-i", process.env.DISPLAY + "+0,0", "-t", "67",
    "-an", "-c:v", "libx264", "-threads", "2", "-preset", "ultrafast", "-crf", "17",
    "-pix_fmt", "yuv420p", "-r", "30", "-fps_mode", "cfr", pending,
  ], { stdio: ["ignore", "ignore", "inherit"] });
  const completed = new Promise((resolve) => {
    recorder.once("error", (error) => resolve(error));
    recorder.once("exit", (code, signal) => resolve(code === 0 ? undefined : new Error("FFmpeg stopped: " + (signal ?? code))));
  });
  const start = performance.now();
  const elapsed = () => ((performance.now() - start) / 1000).toFixed(2);
  const at = async (seconds) => {
    await delay(Math.max(0, start + seconds * 1000 - performance.now()));
    assert.equal(recorder.exitCode, null, "FFmpeg exited during the take.");
  };

  try {
    await at(4.5);
    await caption("Complete a task and write back to Markdown");
    await task.getByRole("button", { name: "Complete" }).click();
    await at(6);
    await button("Confirm write").click();
    await task.waitFor({ state: "hidden" });
    assert.match(await page.evaluate((survey) => window.app.vault.read(window.app.vault.getFileByPath(survey)), survey),
      /- \[x\] Check the ridge relay battery/);

    await at(8.2);
    await openNote(survey);
    await page.locator(".markdown-preview-view:visible li.is-checked").filter({ hasText: battery }).waitFor();

    await at(12);
    await openNote("Survey Brief.md", true);
    await openChat(620);
    await caption("Live · Nebius Qwen3-30B");
    await at(15);
    await ask();
    await at(27);
    await caption("Insert the rendered answer into the note");
    await answer.getByRole("button", { name: "Insert into note" }).click();
    await preview.getByText(title).waitFor();

    await at(34);
    await page.evaluate(() => window.app.workspace.rightSplit.collapse());
    await openNote("Project Tracker.md");
    await caption("Create a project note with a validated form");
    await at(38);
    await invalidForm();
    console.log(`Form errors visible at ${elapsed()}s.`);
    await dismissTooltip();
    await caption("Required fields keep the vault write from running");

    await at(41.65);
    await reading.getByPlaceholder("Launch plan.md").pressSequentially(projectPath, { delay: 48 });
    const summary = "Document the next relay handoff and confirm the inspection date.";
    await reading.getByPlaceholder("What does this project aim to deliver?").pressSequentially(summary, { delay: 34 });
    await at(49);
    await caption("Submit and confirm the vault write");
    await reading.getByRole("button", { name: "Create project", exact: true }).click();
    await at(51);
    await button("Confirm write").click();
    await reading.getByText("Created " + projectPath, { exact: true }).waitFor();
    assert.match(await page.evaluate((path) => window.app.vault.read(window.app.vault.getFileByPath(path)), projectPath),
      /Document the next relay handoff/);

    await at(55);
    await dismissTooltip();
    await openNote(projectPath);
    await caption("The new Markdown note is ready in the vault");
    await page.locator(".markdown-preview-view:visible").getByText(summary, { exact: true }).waitFor();

    await at(60);
    await openNote("Task Dashboard.md");
    await theme(true);
    await caption("Switch to Obsidian’s dark theme");
    await reading.getByRole("combobox").selectOption("all");
    await reading.getByRole("row", { name: new RegExp(battery) }).getByRole("button", { name: "Reopen" }).waitFor();
    console.log(`Dark dashboard visible at ${elapsed()}s.`);

    const error = await completed;
    if (error) throw error;
    await rename(pending, raw);
    console.log("Verified the Xvfb take at", raw);
  } finally {
    if (recorder.exitCode === null && recorder.signalCode === null) recorder.kill("SIGINT");
    await completed;
    if (!page.isClosed()) await page.evaluate(() => document.querySelector("#demo-caption")?.remove());
  }
}

try {
  if (mode === "bootstrap") {
    assert(page.url().endsWith("/starter.html"), "Start a blank demo profile before enabling plugin trust.");
    await page.evaluate(() => localStorage.setItem("enable-plugin-openuidemo", "true"));
    await page.evaluate(() => window.electron.remote.app.quit()).catch(() => {});
  } else if (mode === "screenshots") await screenshots();
  else if (mode === "polish-screenshots") await polishScreenshots();
  else await video();
} finally {
  await browser.close();
}
