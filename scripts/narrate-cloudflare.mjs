import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const model = "@cf/deepgram/aura-2-en";
const speaker = "luna";
const duration = 67;
const api = "https://api.cloudflare.com/client/v4";
const token = process.env.CLOUDFLARE_API_TOKEN;
const defaultOutput = fileURLToPath(new URL("../../openui-obsidian-videos/.narration-cloudflare.wav", import.meta.url));
const output = resolve(process.argv[2] ?? defaultOutput);
const script = await readFile(new URL("../docs/video/script.md", import.meta.url), "utf8");

const cue = /^\| (\d+):(\d+\.\d+) \| (\d+):(\d+\.\d+) \| [^|]+ \| ([^|]+) \|$/gm;
const cues = Array.from(script.matchAll(cue), ([, startMinute, startSecond, endMinute, endSecond, text]) => ({
  start: Number(startMinute) * 60 + Number(startSecond),
  end: Number(endMinute) * 60 + Number(endSecond),
  text,
}));
if (!cues.length || cues.some(({ start, end }, i) => end <= start || end > (cues[i + 1]?.start ?? duration))) {
  throw new Error("Check the narration cue times in docs/video/script.md.");
}

async function cloudflare(path, body) {
  const request = {
    method: body ? "POST" : "GET",
    body: body && JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(45_000),
  };
  const headers = body ? { "Content-Type": "application/json" } : {};
  let response = await fetch(api + path, {
    ...request,
    headers: { ...headers, Authorization: "Bearer " + (token ?? "placeholder") },
  });
  if (response.status === 401 && !token) {
    await response.body?.cancel();
    response = await fetch(api + path, { ...request, headers });
  }
  if (!response.ok) {
    const details = await response.json().catch(() => null);
    const message = details?.errors?.[0]?.message;
    throw new Error(`Cloudflare ${request.method} returned HTTP ${response.status}${message ? ": " + message : "."}`);
  }
  return response;
}

let account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!account) {
  const accounts = await (await cloudflare("/accounts")).json();
  if (accounts.result?.length !== 1) throw new Error("Set CLOUDFLARE_ACCOUNT_ID to select a Cloudflare account.");
  account = accounts.result[0].id;
}
if (!/^[\da-f]{32}$/.test(account ?? "")) throw new Error("Invalid Cloudflare account ID.");

await mkdir(dirname(output), { recursive: true });
const temp = await mkdtemp(join(dirname(output), ".cloudflare-tts-"));
try {
  const inputs = [];
  const filters = [];
  for (const [index, { start, end, text }] of cues.entries()) {
    const response = await cloudflare(`/accounts/${account}/ai/run/${model}`, {
      text, speaker, encoding: "linear16", container: "wav", sample_rate: 48000,
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") {
      throw new Error(`Cloudflare returned unexpected audio for cue ${index + 1}.`);
    }
    const clip = join(temp, `${index}.wav`);
    await writeFile(clip, bytes);
    const { stdout } = await run("ffprobe", [
      "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", clip,
    ]);
    const length = Number(stdout);
    const tempo = Math.max(1, length / (end - start));
    if (!Number.isFinite(length) || length <= 0 || tempo > 1.25) {
      throw new Error(`Cue ${index + 1} produced ${length}s of speech for a ${(end - start).toFixed(2)}s slot.`);
    }
    console.log(`Cue ${index + 1} at ${start.toFixed(2)}s: ${length.toFixed(2)}s of speech at ${tempo.toFixed(2)}×`);
    const segment = (cues[index + 1]?.start ?? duration) - start;
    inputs.push("-i", clip);
    filters.push(`[${index}:a]aformat=sample_rates=48000:channel_layouts=mono,` +
      `atempo=${tempo},apad,atrim=duration=${segment.toFixed(3)}[cue${index}]`);
  }
  const clips = cues.map((_, index) => `[cue${index}]`).join("");
  filters.push(`${clips}concat=n=${cues.length}:v=0:a=1,adelay=${Math.round(cues[0].start * 1000)}:all=1[narration]`);
  const narration = join(temp, "narration.wav");
  await run("ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "error", ...inputs,
    "-filter_complex_threads", "1", "-filter_complex", filters.join(";"), "-map", "[narration]", narration,
  ]);
  await rename(narration, output);
  console.log(`Cloudflare ${model}, ${speaker}: ${output}`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
