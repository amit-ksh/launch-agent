// A vertical demo from a screen recording: the recording in the middle, a hook above it,
// and the checked claims as captions below. Text is drawn in an offline browser page.
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./browser.ts";
import { captions, run, type Scene, type Speak } from "./video.ts";

export const MAX_SECONDS = 60;

/** The two kinds of file accepted, told apart by their first bytes and never by their name */
export function containerOf(head: Buffer): "mov" | "matroska" | undefined {
  if (head.length > 12 && head.toString("latin1", 4, 8) === "ftyp") return "mov";
  if (head.length > 4 && head.readUInt32BE(0) === 0x1a45dfa3) return "matroska";
  return undefined;
}

export interface DemoOptions {
  source: string;
  container: "mov" | "matroska";
  outDir: string;
  hook: string;
  lines: string[];
  address: string;
  speak?: Speak;
  onStep?: (step: string) => void;
}

/** When each caption shows. A spoken line stays at least as long as it takes to say. */
export function demoScenes(hook: string, lines: string[], address: string, seconds: number, spoken: number[] = []): Scene[] {
  const texts = [hook, ...lines, `Try it: ${address}`];
  const total = Math.max(seconds, 3 + lines.length * 2.5 + 2.5);
  const middle = lines.length ? (total - 5.5) / lines.length : 0;
  return texts.map((text, i) => {
    const planned = i === 0 ? (lines.length ? 3 : total - 2.5) : i === texts.length - 1 ? 2.5 : middle;
    const needed = spoken[i] ? Math.ceil((spoken[i] + 0.3) * 10) / 10 : 0;
    return { kind: i === texts.length - 1 ? "end" : i === 0 ? "title" : "claim", heading: "", line: text, seconds: Math.max(planned, needed) } as Scene;
  });
}

const PAGE = `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: D; src: url(__FONT__); font-weight: 200 800; }
* { margin: 0; box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { width: 1080px; height: 1920px; background: transparent; font-family: D, sans-serif; color: #1d0b33; }
.top, .bottom { position: absolute; left: 60px; right: 60px; display: flex; align-items: center; justify-content: center; text-align: center; overflow-wrap: anywhere; }
.top { top: 30px; height: 200px; font-weight: 800; font-size: 62px; line-height: 1.05; letter-spacing: -0.03em; }
.bottom { top: 1700px; height: 200px; }
.bottom span { padding: 18px 34px; border-radius: 40px; background: #2a0f47; color: #fffdf8; font-weight: 700; font-size: 42px; line-height: 1.2; }
.bottom.end span { background: #ff6a2b; color: #1d0b33; }
</style><body><div class="top"></div><div class="bottom"><span></span></div></body>`;

export async function renderDemo({ source, container, outDir, hook, lines, address, speak, onStep }: DemoOptions): Promise<{ seconds: number }> {
  const temp: string[] = [];
  const file = (name: string) => {
    const full = path.join(outDir, name);
    temp.push(full);
    return full;
  };
  try {
    onStep?.("Reading your recording");
    // The upload is someone's file: read it only as the container it claims to be, from disk only,
    // and turn it into a plain video before anything else uses it.
    const plain = file("plain.mp4");
    await run("ffmpeg", ["-v", "error", "-y", "-nostdin", "-protocol_whitelist", "file", "-f", container, "-i", source, "-t", String(MAX_SECONDS), "-map", "0:v:0", "-an",
      "-vf", "scale=w=960:h=1440:force_original_aspect_ratio=decrease:force_divisible_by=2,fps=30", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p", plain]);
    const length = Number(await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", plain]));
    if (!(length >= 1)) throw new Error("That recording is shorter than a second");

    const texts = [hook, ...lines, `Try it at ${address}`];
    const voices: string[] = [];
    const spoken: number[] = [];
    if (speak) {
      onStep?.("Recording the voiceover");
      for (const [i, text] of texts.entries()) {
        const voice = file(`voice-${i}.mp3`);
        await writeFile(voice, await speak(text));
        voices.push(voice);
        spoken.push(Number(await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", voice])));
      }
    }
    const scenes = demoScenes(hook, lines, address, length, spoken);
    const total = scenes.reduce((sum, scene) => sum + scene.seconds, 0);
    await writeFile(path.join(outDir, "captions.srt"), captions(scenes));

    onStep?.("Drawing captions");
    const font = `data:font/woff2;base64,${(await readFile(fileURLToPath(new URL("../public/fonts/display.woff2", import.meta.url)))).toString("base64")}`;
    const cards: string[] = [];
    const browser = await launch();
    try {
      const context = await browser.newContext({ viewport: { width: 1080, height: 1920 } });
      await context.route("**/*", (route) => route.abort());
      const tab = await context.newPage();
      await tab.setContent(PAGE.replace("__FONT__", font), { waitUntil: "load" });
      await tab.evaluate("document.fonts.ready");
      for (const [i, scene] of scenes.entries()) {
        const data = JSON.stringify([hook, i === 0 ? "" : scene.line, scene.kind === "end"]);
        // textContent only, so nothing in the words is ever read as markup.
        await tab.evaluate(`(([top, bottom, end]) => {
          document.querySelector(".top").textContent = top;
          const box = document.querySelector(".bottom");
          box.hidden = !bottom;
          box.className = end ? "bottom end" : "bottom";
          box.querySelector("span").textContent = bottom;
        })(${data})`);
        const card = file(`card-${i}.png`);
        await writeFile(card, await tab.screenshot({ type: "png", omitBackground: true }));
        cards.push(card);
      }
    } finally {
      await browser.close();
    }

    onStep?.("Putting it together");
    let at = 0;
    const windows = scenes.map((scene) => [at, (at += scene.seconds)]);
    const hold = Math.max(0, total - length);
    const chain = [`[1:v]tpad=stop_mode=clone:stop_duration=${hold.toFixed(2)}[clip]`, `[0:v][clip]overlay=x=(W-w)/2:y=240+(1440-h)/2:eof_action=repeat[v0]`];
    windows.forEach(([from, to], i) => chain.push(`[v${i}][${i + 2}:v]overlay=0:0:enable='between(t,${from.toFixed(2)},${(to - 0.001).toFixed(3)})'[v${i + 1}]`));
    const audioAt = 2 + cards.length;
    if (voices.length) {
      voices.forEach((_, i) => chain.push(`[${audioAt + i}:a]adelay=${Math.round(windows[i][0] * 1000)}:all=1[a${i}]`));
      chain.push(`${voices.map((_, i) => `[a${i}]`).join("")}amix=inputs=${voices.length}:normalize=0[sound]`);
    }
    await run("ffmpeg", ["-v", "error", "-y", "-nostdin", "-f", "lavfi", "-i", `color=c=0xfaf5ec:s=1080x1920:r=30:d=${total.toFixed(2)}`, "-i", plain,
      ...cards.flatMap((card) => ["-i", card]), ...voices.flatMap((voice) => ["-i", voice]),
      "-filter_complex", chain.join(";"), "-map", `[v${cards.length}]`, ...(voices.length ? ["-map", "[sound]", "-c:a", "aac"] : []),
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-t", total.toFixed(2), path.join(outDir, "video.mp4")]);
    return { seconds: Math.round(total * 10) / 10 };
  } finally {
    await Promise.all(temp.map((name) => rm(name, { force: true })));
  }
}
