import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const model = "voxtral-mini-tts-3-0";
const voice = "voice_485"; // Rob, US English
const duration = 67;
const videos = fileURLToPath(new URL("../../openui-obsidian-videos/", import.meta.url));
const output = join(videos, ".narration-mistral.wav");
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

let failedRequests = 0;

async function synthesize(text, cueNumber) {
  while (true) {
    try {
      const response = await fetch("https://api.mistral.ai/v1/audio/speech", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer placeholder", // The proxy adds authentication on the wire.
        },
        body: JSON.stringify({ model, voice_id: voice, input: text, response_format: "wav" }),
        redirect: "error",
        signal: AbortSignal.timeout(45_000),
      });
      const result = await response.json().catch(error => {
        if (response.ok) throw error;
        return null;
      });
      if (!response.ok) {
        const message = result?.message ?? result?.error?.message;
        throw new Error(`HTTP ${response.status}${message ? ` (${message})` : ""}`);
      }
      const bytes = Buffer.from(result.audio_data ?? "", "base64");
      if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") {
        throw new Error("The response did not contain WAV audio.");
      }
      return bytes;
    } catch (error) {
      failedRequests += 1;
      const failure = `Mistral speech request failed for cue ${cueNumber} (${error.message}).`;
      if (failedRequests === 2) throw new Error(failure, { cause: error });
      console.warn(`${failure} Retrying once.`);
    }
  }
}

await mkdir(videos, { recursive: true });
const temp = await mkdtemp(join(videos, ".mistral-tts-"));
try {
  const inputs = [];
  const filters = [];
  for (const [index, { start, end, text }] of cues.entries()) {
    const clip = join(temp, `${index}.wav`);
    await writeFile(clip, await synthesize(text, index + 1));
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
  console.log(`Mistral ${model}, ${voice}: ${output}`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
