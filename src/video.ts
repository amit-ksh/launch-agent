// Demo videos without a screen recorder: draw each frame in an offline browser page,
// screenshot it, and let ffmpeg join the frames (and the optional voice) into an MP4.
import { spawn } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./browser.ts";
import { keptClaims } from "./slides.ts";
import type { Run } from "./types.ts";

export interface Scene {
  kind: "title" | "screen" | "claim" | "end";
  heading: string;
  line: string;
  seconds: number;
}
export type Format = "wide" | "tall";
const SIZE: Record<Format, [number, number]> = { wide: [1280, 720], tall: [720, 1280] };
const FPS = 24;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : text);

export function buildScenes(run: Run): Scene[] {
  const profile = run.profile!;
  const claims = keptClaims(run).slice(0, 3);
  return [
    { kind: "title", heading: profile.name, line: clip(profile.oneLiner, 110), seconds: 3.5 },
    ...(run.screenshots.length ? [{ kind: "screen" as const, heading: "Here it is", line: clip(run.kit?.headline.text ?? profile.oneLiner, 90), seconds: 5 }] : []),
    ...claims.map((claim, i) => ({ kind: "claim" as const, heading: `0${i + 1}`, line: clip(claim.text, 120), seconds: 3.2 })),
    { kind: "end", heading: "Try it", line: run.appUrl.replace(/^https?:\/\//, "").replace(/\/$/, ""), seconds: 3.5 },
  ];
}

const stamp = (seconds: number) => {
  const ms = Math.round(seconds * 1000);
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};

export const narration = (scene: Scene) =>
  scene.kind === "claim" ? scene.line : scene.kind === "end" ? `Try it at ${scene.line}.` : scene.kind === "title" ? `${scene.heading}. ${scene.line}` : scene.line;

export function captions(scenes: Scene[]): string {
  let at = 0;
  return scenes
    .map((scene, i) => {
      const block = `${i + 1}\n${stamp(at)} --> ${stamp(at + scene.seconds)}\n${narration(scene)}\n`;
      at += scene.seconds;
      return block;
    })
    .join("\n");
}

export function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err = (err + chunk).slice(-2000)));
    child.on("error", () => reject(new Error(`${command} is not installed on this server`)));
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${command} failed: ${err.slice(-300)}`))));
  });
}

/** Turns finished slides into a video, three seconds each, for places that take video only. */
export async function slidesVideo(dir: string, count: number, out: string): Promise<void> {
  await run("ffmpeg", ["-v", "error", "-y", "-framerate", "1/3", "-start_number", "1", "-i", path.join(dir, "tall-%d.jpg"), "-frames:v", String(count * 72), "-vf", "fps=24,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-movflags", "+faststart", out]);
}

export type Speak = (text: string) => Promise<Buffer>;

export function deepgramSpeaker(config: { url: string; key?: string }, fetchImpl: typeof fetch = fetch): Speak {
  return async (text) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (config.key) headers.authorization = `Token ${config.key}`;
    const res = await fetchImpl(`${config.url}/v1/speak?model=aura-2-thalia-en&encoding=mp3`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: text.slice(0, 1900) }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Voiceover failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  };
}

export interface RenderOptions {
  run: Run;
  imageDir: string;
  outDir: string;
  format: Format;
  speak?: Speak;
  onStep?: (step: string) => void;
}

export async function renderVideo({ run: source, imageDir, outDir, format, speak, onStep }: RenderOptions): Promise<{ seconds: number }> {
  await run("ffmpeg", ["-version"]);
  const scenes = buildScenes(source);
  const temp: string[] = [];

  if (speak) {
    onStep?.("Recording the voiceover");
    for (const [i, scene] of scenes.entries()) {
      const file = path.join(outDir, `voice-${i}.mp3`);
      await writeFile(file, await speak(narration(scene)));
      temp.push(file);
      const length = Number(await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file]));
      scene.seconds = Math.max(scene.seconds, Math.ceil((length + 0.5) * 10) / 10);
    }
  }
  const total = scenes.reduce((sum, scene) => sum + scene.seconds, 0);
  await writeFile(path.join(outDir, "captions.srt"), captions(scenes));

  const image = async (name: string) =>
    source.screenshots.includes(name) ? `data:image/png;base64,${(await readFile(path.join(imageDir, name))).toString("base64")}` : "";
  const font = async (name: string) =>
    `data:font/woff2;base64,${(await readFile(fileURLToPath(new URL(`../public/fonts/${name}`, import.meta.url)))).toString("base64")}`;
  const page = await readFile(fileURLToPath(new URL("./video-scene.html", import.meta.url)), "utf8");
  const data = { scenes, format, shot: await image(format === "tall" ? "phone.png" : "desktop.png") };
  const html = page
    .replace("__DISPLAY_FONT__", await font("display.woff2"))
    .replace("__HAND_FONT__", await font("hand.woff2"))
    // "<" is escaped so no text can close the script tag.
    .replace("__DATA__", () => JSON.stringify(data).replace(/</g, "\\u003c"));

  onStep?.("Drawing frames");
  const [width, height] = SIZE[format];
  const browser = await launch();
  try {
    const context = await browser.newContext({ viewport: { width, height } });
    // The scene page is self-contained; it gets no network at all.
    await context.route("**/*", (route) => route.abort());
    const tab = await context.newPage();
    await tab.setContent(html, { waitUntil: "load" });
    await tab.evaluate("document.fonts.ready");

    const silent = path.join(outDir, "silent.mp4");
    const ffmpeg = spawn("ffmpeg", ["-v", "error", "-y", "-f", "image2pipe", "-framerate", String(FPS), "-i", "-", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-movflags", "+faststart", silent], { windowsHide: true });
    let problem = "";
    ffmpeg.stderr.on("data", (chunk) => (problem = (problem + chunk).slice(-500)));
    ffmpeg.stdin.on("error", () => {});
    const finished = new Promise<void>((resolve, reject) =>
      ffmpeg.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg failed: ${problem}`)))),
    );
    const frames = Math.round(total * FPS);
    for (let frame = 0; frame < frames; frame++) {
      await tab.evaluate(`seek(${frame / FPS})`);
      const shot = await tab.screenshot({ type: "jpeg", quality: 90 });
      if (!ffmpeg.stdin.write(shot)) await new Promise((resolve) => ffmpeg.stdin.once("drain", resolve));
      if (frame % (FPS * 4) === 0) onStep?.(`Drawing frames ${Math.round((frame / frames) * 100)}%`);
    }
    ffmpeg.stdin.end();
    await finished;

    const output = path.join(outDir, "video.mp4");
    if (speak) {
      onStep?.("Adding the voice");
      let at = 0;
      const delays = scenes.map((scene, i) => {
        const filter = `[${i + 1}:a]adelay=${Math.round(at * 1000)}:all=1[a${i}]`;
        at += scene.seconds;
        return filter;
      });
      const mix = `${delays.join(";")};${scenes.map((_, i) => `[a${i}]`).join("")}amix=inputs=${scenes.length}:normalize=0[out]`;
      await run("ffmpeg", ["-v", "error", "-y", "-i", silent, ...temp.flatMap((file) => ["-i", file]), "-filter_complex", mix, "-map", "0:v", "-map", "[out]", "-c:v", "copy", "-c:a", "aac", "-t", String(total), output]);
    } else {
      await run("ffmpeg", ["-v", "error", "-y", "-i", silent, "-c", "copy", output]);
    }
    await rm(silent, { force: true });
    return { seconds: total };
  } finally {
    await browser.close();
    await Promise.all(temp.map((file) => rm(file, { force: true })));
  }
}
