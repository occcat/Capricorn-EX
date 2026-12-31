import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { bytesPerMs, pcmWav, speechBounds } from "./audio-metrics.js";
import { voiceScenes } from "./voice-scenes.js";

const agentName = "magpie-capricorn-audio-l3";
export const magpie = "http://127.0.0.1:3425";

export function audioInvocation(args: string[]) {
  if (process.env.CAPRICORN_LIVE_SMOKE !== "1" || !args.includes("--live") || !args.includes("--magpie")) {
    throw new Error("Paid audio evaluation requires CAPRICORN_LIVE_SMOKE=1, --live and --magpie");
  }
  const selected = args.find(arg => arg.startsWith("--ids="))?.slice(6).split(",");
  const dir = args.find(arg => arg.startsWith("--dir="))?.slice(6);
  const run = args.find(arg => arg.startsWith("--run="))?.slice(6);
  const concurrency = args.find(arg => arg.startsWith("--concurrency="))?.slice(14);
  const paced = args.includes("--pace-check");
  if ((paced && concurrency !== "1") || !dir || (concurrency !== undefined && (!run || !/^[1-3]$/.test(concurrency))) || (run !== undefined && !/^[a-z0-9][a-z0-9-]{0,60}$/.test(run)) ||
      args.some(arg => !/^(--live|--magpie|--prepare|--pace-check|--(dir|ids|run|concurrency)=.+)$/.test(arg)) ||
      args.some((arg, index) => args.findIndex(other => other.split("=")[0] === arg.split("=")[0]) !== index) ||
      selected?.some((id, index) => selected.indexOf(id) !== index || !voiceScenes.some(scene => scene.id === id)) ||
      (args.includes("--prepare") === (run !== undefined))) {
    throw new Error("Specify --dir=path and either --prepare or --run=name, optionally --ids=S01,H01 and --concurrency=1..3 for a run. --pace-check requires --concurrency=1");
  }
  return { dir: path.resolve(dir), run, paced, concurrency: Number(concurrency ?? 3), scenes: voiceScenes.filter(scene => !selected || selected.includes(scene.id)) };
}

const fixtureInfo = z.object({
  id: z.string(), model: z.literal("gpt-4o-mini-tts"), voice: z.literal("alloy"),
  reference: z.string().min(1), sha256: z.string().length(64), durationMs: z.number().positive().max(60000)
});

export async function loadFixture(directory: string, id: string) {
  const file = path.join(directory, id);
  const info = fixtureInfo.parse(JSON.parse(await readFile(file + ".json", "utf8")));
  const pcm = await readFile(file + ".pcm");
  if (info.id !== id || pcm.length / bytesPerMs !== info.durationMs || pcm.length % 2 ||
      info.sha256 !== createHash("sha256").update(pcm).digest("hex")) {
    throw new Error("Invalid PCM fixture " + id);
  }
  return { info, pcm };
}

export async function prepareFixtures(directory: string, scenes: typeof voiceScenes) {
  await mkdir(directory, { recursive: true });
  const files = new Set(await readdir(directory));
  if (scenes.some(scene => [".json", ".pcm", ".wav"].some(ext => files.has(scene.id + ext)))) {
    throw new Error("Audio already exists. Use --ids for missing scenes or choose a new directory");
  }
  for (const scene of scenes) {
    const model = "gpt-4o-mini-tts";
    const voice = "alloy";
    const file = path.join(directory, scene.id);
    const response = await fetch(magpie + "/v1/magpie/native/openai/v1/audio/speech", {
      method: "POST", signal: AbortSignal.timeout(60000),
      headers: { Authorization: "Bearer " + agentName, "Content-Type": "application/json" },
      body: JSON.stringify({
        model, voice, response_format: "pcm", input: scene.playerUtterance,
        instructions: "请用自然标准的普通话，以正常语速逐字读出玩家的话。数字按上下文念，不要改写、解释、应答或增加前后缀。"
      })
    });
    if (!response.ok || !response.headers.get("content-type")?.startsWith("audio/pcm")) {
      throw new Error(`${scene.id} speech API returned ${response.status}`);
    }
    const pcm = Buffer.from(await response.arrayBuffer());
    if (pcm.length < 4800 || pcm.length % 2 || pcm.length > 48_000 * 60) throw new Error("Invalid speech audio " + scene.id);
    speechBounds(pcm);
    const info = { id: scene.id, model, voice, reference: scene.playerUtterance,
      sha256: createHash("sha256").update(pcm).digest("hex"), durationMs: pcm.length / bytesPerMs };
    await writeFile(file + ".pcm", pcm, { flag: "wx" });
    await writeFile(file + ".wav", pcmWav(pcm), { flag: "wx" });
    await writeFile(file + ".json", JSON.stringify(info), { flag: "wx" });
    console.error(scene.id, info.durationMs);
  }
}
