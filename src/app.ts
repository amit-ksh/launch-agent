import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAuth } from "./auth.ts";
import { createBilling } from "./billing.ts";
import type { Config } from "./config.ts";
import { Db, now } from "./db.ts";
import { createServer, HttpError, rateLimiter, Router, sendFile, type Ctx } from "./http.ts";
import { parsePublicUrl } from "./net/guard.ts";
import { analyze, writeKit, type Deps } from "./pipeline.ts";
import { composioUser, type ComposioApp } from "./composio.ts";
import { containerOf, renderDemo } from "./demo.ts";
import { CHANNELS, composeUrl, createSocial, hasLink, LIMITS, postLength, PRIVACY, PROVIDERS, redditPostId, REPLIES, type Channel, type Provider, type Token } from "./social.ts";
import { cleanSlides, FORMATS, keptClaims, LOOKS, MAX_CAPTION, MIN_SLIDES, renderSlides, slideFile, SIZES, writeIdeas, type Look, type Size } from "./slides.ts";
import { bestFormats, listResults, providerName, saveResult } from "./results.ts";
import { parseRepo } from "./sources/github.ts";
import { classify, groupIdeas, parsePasted, weeklyPlan } from "./studio.ts";
import type { Idea, Kit, Model, Run, Slide } from "./types.ts";
import { SLIDE_DAYS, TEXT_DAYS, writeTextPosts, type TextDraft } from "./week.ts";
import { checkDraft, checkKit, checkSlides } from "./verify.ts";
import { captions, deepgramSpeaker, renderVideo, slidesVideo, type Format, type Speak } from "./video.ts";
import { zip } from "./zip.ts";

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const MAX_ACTIVE = 2;

export interface AppDeps {
  fetchRepo: Deps["fetchRepo"];
  fetchPage: Deps["fetchPage"];
  fetchCommits: (repo: string) => Promise<string[]>;
  capture?: Deps["capture"];
  model: Model;
  fastModel: Model;
  render?: typeof renderVideo;
  renderSlides?: typeof renderSlides;
  slidesVideo?: typeof slidesVideo;
  renderDemo?: typeof renderDemo;
  speak?: Speak;
  fetchImpl?: typeof fetch;
}

interface PostRow {
  id: string; user_id: string; run_id: string | null; channel: Channel; title: string; body: string; status: string;
  scheduled_at: number | null; published_at: number | null; external_id: string | null; url: string | null; error: string | null; created_at: string;
}
interface VideoRow { id: string; user_id: string; run_id: string; format: Format; status: string; step: string; error: string | null; seconds: number | null; voice: number; created_at: string }
interface IdeaRow { id: string; run_id: string; data: string; created_at: string }
interface SlideshowRow { id: string; run_id: string; data: string; status: string; step: string; error: string | null; created_at: string }
interface Slideshow { format: string; slides: Slide[]; caption: string; look: Look; warnings: string[] }

const MAX_PICTURES = 8;

export function createApp(config: Config, deps: AppDeps) {
  const db = new Db(config.dataDir, config.secret);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const auth = createAuth(db, config, fetchImpl);
  const billing = createBilling(db, config, fetchImpl);
  const social = createSocial(config, fetchImpl);
  const speak = deps.speak ?? (config.deepgram ? deepgramSpeaker(config.deepgram, fetchImpl) : undefined);
  const render = deps.render ?? renderVideo;
  const drawSlides = deps.renderSlides ?? renderSlides;
  const toVideo = deps.slidesVideo ?? slidesVideo;
  const makeDemo = deps.renderDemo ?? renderDemo;
  const router = new Router();

  // Long jobs: one per id, a few at a time, at most one per user.
  const active = new Map<string, { userId: string; run?: Run }>();
  let day = "";
  let runsToday = 0;

  function begin(id: string, userId: string, run?: Run) {
    if (active.has(id)) throw new HttpError(409, "Already working on that");
    if ([...active.values()].some((job) => job.userId === userId)) throw new HttpError(429, "Wait for your current job to finish");
    if (active.size >= MAX_ACTIVE) throw new HttpError(429, "The server is busy. Try again in a minute");
    const today = now().slice(0, 10);
    if (day !== today) [day, runsToday] = [today, 0];
    if (++runsToday > config.dailyRunCap) throw new HttpError(429, "This server has reached its daily limit");
    active.set(id, { userId, run });
  }
  const background = (id: string, job: () => Promise<void>, failed: (error: Error) => void | Promise<void>) => {
    job()
      .catch(async (error: Error) => {
        console.error(`job ${id}: ${error.stack}`);
        await failed(error);
      })
      .catch((error) => console.error(error))
      .finally(() => active.delete(id));
  };

  const queued = new Set<string>();
  let drawing = Promise.resolve();

  // ---- runs ----------------------------------------------------------------
  const runDir = (id: string) => path.join(config.dataDir, "runs", id);
  const saveRun = (userId: string) => async (run: Run) => {
    db.run("INSERT INTO runs (id, user_id, created_at, data) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data", run.id, userId, run.createdAt, JSON.stringify(run));
  };
  const saveImage = async (runId: string, name: string, data: Buffer) => {
    await mkdir(runDir(runId), { recursive: true });
    await writeFile(path.join(runDir(runId), name), data);
  };
  function loadRun(userId: string, id: string): Run {
    const row = db.get<{ data: string }>("SELECT data FROM runs WHERE id = ? AND user_id = ?", id, userId);
    if (!row) throw new HttpError(404, "Run not found");
    const running = active.get(id)?.run;
    if (running) return running;
    const run = JSON.parse(row.data) as Run;
    // Saved mid-way by a process that has since stopped.
    if (run.status === "analyzing") Object.assign(run, { status: "failed", error: "Interrupted. Start again." });
    if (run.status === "writing") run.status = "ready";
    return run;
  }
  const userRuns = (userId: string) =>
    db.all<{ id: string }>("SELECT id FROM runs WHERE user_id = ? ORDER BY created_at DESC", userId).map((row) => loadRun(userId, row.id));
  const latestProfile = (userId: string) => userRuns(userId).find((run) => run.profile);

  /** Free accounts see the headline and the X post; the rest is kept, ready for an upgrade. */
  function present(userId: string, run: Run) {
    const full = billing.planFor(userId).fullKit || billing.boughtKit(userId, run.repo);
    if (!run.kit || full) return { ...run, locked: false };
    const none = { text: "", claimIds: [] };
    const kit: Kit = { readme: none, headline: run.kit.headline, subhead: none, posts: run.kit.posts.filter((p) => p.channel === "X"), demo: [] };
    return { ...run, kit, kitWarnings: [], locked: true };
  }

  router.add("POST", "/api/runs", async (ctx) => {
    const body = await ctx.body();
    let repo: string, appUrl: string;
    try {
      const parsed = parseRepo(String(body.repo ?? ""));
      repo = `${parsed.owner}/${parsed.repo}`;
      // People type "yourapp.com", so a missing https:// is filled in.
      const typed = String(body.appUrl ?? "").trim();
      appUrl = parsePublicUrl(!typed || /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`).href;
    } catch (error) {
      throw new HttpError(400, (error as Error).message);
    }
    const plan = billing.planFor(ctx.user.id);
    const products = new Set(userRuns(ctx.user.id).filter((r) => r.status !== "failed").map((r) => r.repo.toLowerCase()));
    if (!products.has(repo.toLowerCase()) && products.size >= plan.products) {
      throw new HttpError(402, `Your plan covers ${plan.products} product${plan.products > 1 ? "s" : ""}. Delete its runs or upgrade`);
    }
    const run: Run = { id: randomUUID(), createdAt: now(), repo, appUrl, status: "analyzing", step: "Starting", screenshots: [], warnings: [] };
    begin(run.id, ctx.user.id, run);
    try {
      billing.spend(ctx.user.id, "analysis");
    } catch (error) {
      active.delete(run.id);
      throw error;
    }
    const save = saveRun(ctx.user.id);
    await save(run);
    background(run.id, () => analyze(run, { ...deps, save, saveImage }), async (error) => {
      Object.assign(run, { status: "failed", error: error.message });
      billing.refund(ctx.user.id, "analysis");
      await save(run);
    });
    ctx.json({ id: run.id }, 202);
  });

  router.add("GET", "/api/runs", (ctx) =>
    userRuns(ctx.user.id).map((r) => ({ id: r.id, repo: r.repo, appUrl: r.appUrl, createdAt: r.createdAt, status: r.status, name: r.profile?.name, hasKit: Boolean(r.kit) })),
  );
  router.add("GET", "/api/runs/:id", (ctx) => present(ctx.user.id, loadRun(ctx.user.id, ctx.params.id)));

  router.add("POST", "/api/runs/:id/kit", async (ctx) => {
    const run = loadRun(ctx.user.id, ctx.params.id);
    if (!run.profile) throw new HttpError(409, "This run is not ready");
    const body = await ctx.body();
    const excluded = new Set(Array.isArray(body.exclude) ? body.exclude : []);
    const claims = run.profile.claims.filter((claim) => !excluded.has(claim.id));
    if (!claims.length) throw new HttpError(400, "Keep at least one claim");
    begin(run.id, ctx.user.id, run);
    try {
      billing.spend(ctx.user.id, "ai");
    } catch (error) {
      active.delete(run.id);
      throw error;
    }
    delete run.error;
    // Remembered, so ideas, slides and videos leave the same claims out.
    run.excluded = run.profile.claims.map((claim) => claim.id).filter((id) => excluded.has(id));
    run.status = "writing";
    background(run.id, () => writeKit(run, claims, { model: deps.model, save: saveRun(ctx.user.id) }), async (error) => {
      Object.assign(run, { status: "ready", error: error.message });
      billing.refund(ctx.user.id, "ai");
      await saveRun(ctx.user.id)(run);
    });
    ctx.json({ id: run.id }, 202);
  });

  // Saves the user's own edits to the drafts.
  router.add("PUT", "/api/runs/:id/kit", async (ctx) => {
    const run = loadRun(ctx.user.id, ctx.params.id);
    if (!run.kit || active.has(run.id)) throw new HttpError(409, "There is no kit to edit yet");
    if (present(ctx.user.id, run).locked) throw new HttpError(402, "Upgrade to edit and download the full kit");
    const { edits } = await ctx.body<{ edits?: Record<string, string> }>();
    const kit = run.kit;
    const targets: Record<string, { text: string }> = { readme: kit.readme, headline: kit.headline, subhead: kit.subhead };
    kit.posts.forEach((post, i) => (targets[`post-${i}`] = post));
    kit.demo.forEach((step, i) => (targets[`demo-${i}`] = step));
    for (const [key, value] of Object.entries(edits ?? {})) {
      if (targets[key] && typeof value === "string") targets[key].text = value.slice(0, 10_000);
    }
    run.kitWarnings = checkKit(kit, run.profile!.claims);
    await saveRun(ctx.user.id)(run);
    return { warnings: run.kitWarnings };
  });

  router.add("GET", "/api/runs/:id/image/:name", async (ctx) => {
    const run = loadRun(ctx.user.id, ctx.params.id);
    const { name } = ctx.params;
    const added = run.pictures?.some((picture) => picture.name === name);
    if (!added && !run.screenshots.includes(name)) throw new HttpError(404, "Not found");
    await sendFile(ctx.res, path.join(runDir(run.id), name), added ? "image/jpeg" : "image/png");
  });

  // The screenshots show only the top of the page, so a developer can add screens of their own.
  router.add("POST", "/api/runs/:id/pictures", async (ctx) => {
    const body = await ctx.body();
    const label = String(body.label ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!label) throw new HttpError(400, "Say what the picture shows");
    const data = Buffer.from(String(body.data ?? ""), "base64");
    if (data.length < 100 || data.readUIntBE(0, 3) !== 0xffd8ff) throw new HttpError(400, "That picture could not be read");
    const room = (run: Run) => {
      if (!run.profile) throw new HttpError(409, "Analyze the product first");
      if ((run.pictures?.length ?? 0) >= MAX_PICTURES) throw new HttpError(409, `Up to ${MAX_PICTURES} pictures. Remove one first`);
    };
    room(loadRun(ctx.user.id, ctx.params.id));
    const name = `added-${randomBytes(6).toString("hex")}.jpg`;
    await saveImage(ctx.params.id, name, data);
    // Read again after the write, so two uploads at once do not undo each other.
    const run = loadRun(ctx.user.id, ctx.params.id);
    try {
      room(run);
    } catch (error) {
      await rm(path.join(runDir(run.id), name), { force: true });
      throw error;
    }
    run.pictures = [...(run.pictures ?? []), { name, label }];
    await saveRun(ctx.user.id)(run);
    return { name };
  }, { maxBytes: 3_000_000 });
  router.add("DELETE", "/api/runs/:id/pictures/:name", async (ctx) => {
    const run = loadRun(ctx.user.id, ctx.params.id);
    const { name } = ctx.params;
    if (!run.pictures?.some((picture) => picture.name === name)) throw new HttpError(404, "Not found");
    if (active.size && [...active.values()].some((job) => job.userId === ctx.user.id)) throw new HttpError(409, "Wait for your current job to finish");
    run.pictures = run.pictures.filter((picture) => picture.name !== name);
    await saveRun(ctx.user.id)(run);
    await rm(path.join(runDir(run.id), name), { force: true });
    return { deleted: true };
  });

  router.add("DELETE", "/api/runs/:id", async (ctx) => {
    const run = loadRun(ctx.user.id, ctx.params.id);
    const videos = db.all<{ id: string }>("SELECT id FROM videos WHERE run_id = ? AND user_id = ?", run.id, ctx.user.id);
    const shows = db.all<{ id: string }>("SELECT id FROM slideshows WHERE run_id = ? AND user_id = ?", run.id, ctx.user.id);
    if (active.has(run.id) || [...videos, ...shows].some((job) => active.has(job.id) || queued.has(job.id))) throw new HttpError(409, "Wait for the run to finish");
    for (const show of shows) await rm(showDir(show.id), { recursive: true, force: true });
    for (const video of videos) await rm(path.join(config.dataDir, "videos", video.id), { recursive: true, force: true });
    db.run("DELETE FROM videos WHERE run_id = ? AND user_id = ?", run.id, ctx.user.id);
    db.run("DELETE FROM runs WHERE id = ? AND user_id = ?", run.id, ctx.user.id); // its ideas and slideshows cascade
    await rm(runDir(run.id), { recursive: true, force: true });
    return { deleted: true };
  });

  // ---- videos --------------------------------------------------------------
  const videoDir = (id: string) => path.join(config.dataDir, "videos", id);
  const loadVideo = (ctx: Ctx) => {
    const row = db.get<VideoRow>("SELECT * FROM videos WHERE id = ? AND user_id = ?", ctx.params.id, ctx.user.id);
    if (!row) throw new HttpError(404, "Video not found");
    return row;
  };

  const videoPosts = (userId: string) => db.all<{ video_id: string; provider: string; url: string; created_at: string }>("SELECT video_id, provider, url, created_at FROM video_posts WHERE user_id = ? ORDER BY created_at DESC", userId);
  router.add("GET", "/api/videos", (ctx) => {
    const sent = videoPosts(ctx.user.id);
    return db.all<VideoRow>("SELECT * FROM videos WHERE user_id = ? ORDER BY created_at DESC", ctx.user.id).map((v) => ({
      ...v,
      posts: sent.filter((p) => p.video_id === v.id),
      status: v.status === "rendering" && !active.has(v.id) ? "failed" : v.status,
      error: v.status === "rendering" && !active.has(v.id) ? "Interrupted. Make it again." : v.error,
    }));
  });

  const sending = new Set<string>();
  router.add("POST", "/api/videos/:id/publish", async (ctx) => {
    const video = loadVideo(ctx);
    if (video.status !== "ready") throw new HttpError(409, "The video is not ready yet");
    const body = await ctx.body();
    const provider = body.provider === "youtube" || body.provider === "instagram" || body.provider === "tiktok" ? body.provider : undefined;
    if (!provider) throw new HttpError(400, "Pick YouTube, Instagram or TikTok");
    const held = connection(ctx.user.id, provider);
    if (!held) throw new HttpError(409, "Connect the account first");
    const title = String(body.title ?? "").trim().slice(0, 100);
    if (provider === "youtube" && !title) throw new HttpError(400, "Give the video a title");
    const description = String(body.description ?? "").trim().slice(0, provider === "youtube" ? 5000 : 2200);
    // Private unless a wider audience was chosen. TikTok's safe choice is its own inbox of drafts.
    const privacy = provider === "tiktok" ? (body.privacy === "private" ? "private" : "draft") : (PRIVACY.find((p) => p === body.privacy) ?? "private");
    const key = `${video.id}:${provider}`;
    if (sending.has(key)) throw new HttpError(409, "Already publishing this video");
    sending.add(key);
    try {
      billing.spend(ctx.user.id, "post");
      try {
        const data = await readFile(path.join(videoDir(video.id), "video.mp4"));
        const sent = await social.publishVideo(ctx.user.id, provider, held, { title, description, privacy, data });
        db.run("INSERT INTO video_posts (video_id, user_id, provider, url, external_id, created_at) VALUES (?, ?, ?, ?, ?, ?)", video.id, ctx.user.id, provider, sent.url, sent.id, now());
        return { url: sent.url };
      } catch (error) {
        billing.refund(ctx.user.id, "post");
        throw new HttpError(502, (error as Error).message);
      }
    } finally {
      sending.delete(key);
    }
  });

  router.add("POST", "/api/videos", async (ctx) => {
    const body = await ctx.body();
    const run = loadRun(ctx.user.id, String(body.runId ?? ""));
    if (!run.profile) throw new HttpError(409, "Analyze the product first");
    if (body.voice && !speak) throw new HttpError(400, "Voiceover needs a Deepgram key on the server");
    const format: Format = body.format === "tall" ? "tall" : "wide";
    const id = randomUUID();
    begin(id, ctx.user.id);
    try {
      billing.spend(ctx.user.id, "video", billing.boughtKit(ctx.user.id, run.repo) ? 1 : 0);
    } catch (error) {
      active.delete(id);
      throw error;
    }
    db.run("INSERT INTO videos (id, user_id, run_id, format, status, step, voice, created_at) VALUES (?, ?, ?, ?, 'rendering', 'Starting', ?, ?)", id, ctx.user.id, run.id, format, body.voice ? 1 : 0, now());
    await mkdir(videoDir(id), { recursive: true });
    background(
      id,
      async () => {
        const { seconds } = await render({
          run, format, imageDir: runDir(run.id), outDir: videoDir(id), speak: body.voice ? speak : undefined,
          onStep: (step) => void db.run("UPDATE videos SET step = ? WHERE id = ?", step, id),
        });
        db.run("UPDATE videos SET status = 'ready', step = 'Ready', seconds = ? WHERE id = ?", seconds, id);
      },
      (error) => {
        billing.refund(ctx.user.id, "video");
        db.run("UPDATE videos SET status = 'failed', step = 'Failed', error = ? WHERE id = ?", error.message, id);
      },
    );
    ctx.json({ id }, 202);
  });

  // A screen recording becomes a vertical demo. The upload itself is deleted once it has been used.
  router.add("POST", "/api/recordings", async (ctx) => {
    const run = loadRun(ctx.user.id, String(ctx.url.searchParams.get("runId") ?? ""));
    if (!run.profile) throw new HttpError(409, "Analyze the product first");
    const voice = ctx.url.searchParams.get("voice") === "1";
    if (voice && !speak) throw new HttpError(400, "Voiceover needs a Deepgram key on the server");
    const hook = (ctx.url.searchParams.get("hook") ?? "").replace(/\s+/g, " ").trim().slice(0, 70) || run.profile.name;
    const id = randomUUID();
    begin(id, ctx.user.id);
    const source = path.join(videoDir(id), "upload");
    let container: "mov" | "matroska";
    try {
      billing.spend(ctx.user.id, "video", billing.boughtKit(ctx.user.id, run.repo) ? 1 : 0);
      try {
        await mkdir(videoDir(id), { recursive: true });
        await ctx.save(source);
        const file = await open(source);
        const head = Buffer.alloc(16);
        await file.read(head, 0, 16, 0).finally(() => file.close());
        const found = containerOf(head);
        if (!found) throw new HttpError(400, "Upload an MP4, MOV or WebM recording");
        container = found;
      } catch (error) {
        billing.refund(ctx.user.id, "video");
        await rm(videoDir(id), { recursive: true, force: true });
        throw error;
      }
    } catch (error) {
      active.delete(id);
      throw error;
    }
    db.run("INSERT INTO videos (id, user_id, run_id, format, status, step, voice, created_at) VALUES (?, ?, ?, 'demo', 'rendering', 'Starting', ?, ?)", id, ctx.user.id, run.id, voice ? 1 : 0, now());
    const lines = keptClaims(run).slice(0, 4).map((claim) => (claim.text.length > 90 ? `${claim.text.slice(0, 89).replace(/\s+\S*$/, "")}…` : claim.text));
    background(
      id,
      async () => {
        try {
          const { seconds } = await makeDemo({
            source, container, outDir: videoDir(id), hook, lines, address: run.appUrl.replace(/^https?:\/\//, "").replace(/\/$/, ""), speak: voice ? speak : undefined,
            onStep: (step) => void db.run("UPDATE videos SET step = ? WHERE id = ?", step, id),
          });
          db.run("UPDATE videos SET status = 'ready', step = 'Ready', seconds = ? WHERE id = ?", seconds, id);
        } finally {
          await rm(source, { force: true });
        }
      },
      (error) => {
        billing.refund(ctx.user.id, "video");
        db.run("UPDATE videos SET status = 'failed', step = 'Failed', error = ? WHERE id = ?", error.message.startsWith("ffmpeg failed") ? "That recording could not be read. Try an MP4" : error.message, id);
      },
    );
    ctx.json({ id }, 202);
  }, { accept: /^(video\/|application\/octet-stream)/, maxBytes: 80_000_000 });

  router.add("GET", "/api/videos/:id/video.mp4", async (ctx) => {
    const video = loadVideo(ctx);
    const download = ctx.url.searchParams.has("download") ? "launch-demo.mp4" : undefined;
    await sendFile(ctx.res, path.join(videoDir(video.id), "video.mp4"), "video/mp4", download);
  });
  router.add("GET", "/api/videos/:id/captions.srt", async (ctx) => {
    await sendFile(ctx.res, path.join(videoDir(loadVideo(ctx).id), "captions.srt"), "text/plain; charset=utf-8", "captions.srt");
  });
  router.add("DELETE", "/api/videos/:id", async (ctx) => {
    const video = loadVideo(ctx);
    if (active.has(video.id)) throw new HttpError(409, "Wait for the video to finish");
    db.run("DELETE FROM videos WHERE id = ?", video.id);
    await rm(videoDir(video.id), { recursive: true, force: true });
    return { deleted: true };
  });

  // ---- post ideas and slideshows -------------------------------------------
  const showDir = (id: string) => path.join(config.dataDir, "slideshows", id);
  /** The kinds of slides people saw most, so new ideas lean that way */
  const whatWorked = (userId: string) => bestFormats(listResults(db, userId, FORMATS)).filter((f) => f.averageViews).slice(0, 3).map((f) => `${f.format} on ${f.where}: ${f.averageViews} views on average`);
  const loadIdea = (ctx: Ctx, id: string) => {
    const row = db.get<IdeaRow>("SELECT * FROM post_ideas WHERE id = ? AND user_id = ?", id, ctx.user.id);
    if (!row) throw new HttpError(404, "Idea not found");
    return row;
  };
  const loadShow = (ctx: Ctx) => {
    const row = db.get<SlideshowRow>("SELECT * FROM slideshows WHERE id = ? AND user_id = ?", ctx.params.id, ctx.user.id);
    if (!row) throw new HttpError(404, "Slideshow not found");
    return { row, show: JSON.parse(row.data) as Slideshow };
  };

  const postIdeas = (userId: string) =>
    db.all<IdeaRow>("SELECT * FROM post_ideas WHERE user_id = ? ORDER BY created_at DESC, rowid LIMIT 60", userId)
      .map((row) => ({ id: row.id, runId: row.run_id, createdAt: row.created_at, ...(JSON.parse(row.data) as Idea) }));
  router.add("GET", "/api/post-ideas", (ctx) => {
    const runs = new Map(userRuns(ctx.user.id).map((run) => [run.id, run]));
    return postIdeas(ctx.user.id).map((idea) => {
      const run = runs.get(idea.runId)!;
      // Cleaned again on the way out: a claim or picture may have been removed since.
      const slides = cleanSlides(idea.slides, run);
      return { ...idea, slides, warnings: checkSlides(slides, idea.caption, keptClaims(run), run.profile!.name) };
    });
  });
  router.add("POST", "/api/post-ideas", async (ctx) => {
    const body = await ctx.body();
    const run = loadRun(ctx.user.id, String(body.runId ?? ""));
    if (!run.profile) throw new HttpError(409, "Analyze the product first");
    if (!keptClaims(run).length) throw new HttpError(409, "Keep at least one claim first");
    const id = randomUUID();
    begin(id, ctx.user.id);
    try {
      billing.spend(ctx.user.id, "ai");
      const used = postIdeas(ctx.user.id).filter((idea) => idea.runId === run.id).slice(0, 20).map((idea) => idea.slides[0].text);
      const like = String(body.like ?? "").trim().slice(0, 2000);
      const ideas = await writeIdeas(deps.model, run, { note: String(body.note ?? "").trim().slice(0, 500), used, worked: whatWorked(ctx.user.id), like }).catch((error) => {
        billing.refund(ctx.user.id, "ai");
        throw new HttpError(502, `Writing ideas failed: ${error.message}`);
      });
      const at = now();
      for (const idea of ideas) db.run("INSERT INTO post_ideas (id, user_id, run_id, data, created_at) VALUES (?, ?, ?, ?, ?)", randomUUID(), ctx.user.id, run.id, JSON.stringify(idea), at);
      return { added: ideas.length };
    } finally {
      active.delete(id);
    }
  });
  router.add("DELETE", "/api/post-ideas/:id", (ctx) => {
    db.run("DELETE FROM post_ideas WHERE id = ?", loadIdea(ctx, ctx.params.id).id);
    return { deleted: true };
  });

  const showPosts = (userId: string) => db.all<{ slideshow_id: string; provider: string; url: string; created_at: string }>("SELECT slideshow_id, provider, url, created_at FROM slideshow_posts WHERE user_id = ? ORDER BY created_at DESC", userId);
  router.add("GET", "/api/slideshows", (ctx) => {
    const sent = showPosts(ctx.user.id);
    return db.all<SlideshowRow>("SELECT * FROM slideshows WHERE user_id = ? ORDER BY created_at DESC", ctx.user.id).map((row) => {
      const stopped = row.status === "rendering" && !active.has(row.id) && !queued.has(row.id);
      return {
        id: row.id, runId: row.run_id, createdAt: row.created_at, step: row.step, ...(JSON.parse(row.data) as Slideshow),
        status: stopped ? "failed" : row.status,
        error: stopped ? "Interrupted. Make it again." : row.error,
        posts: sent.filter((post) => post.slideshow_id === row.id),
      };
    });
  });
  router.add("POST", "/api/slideshows", async (ctx) => {
    const body = await ctx.body();
    const idea = loadIdea(ctx, String(body.ideaId ?? ""));
    const run = loadRun(ctx.user.id, idea.run_id);
    const original = JSON.parse(idea.data) as Idea;
    // What is drawn is what the person last saw on screen, with their edits.
    const slides = cleanSlides(body.slides ?? original.slides, run);
    if (slides.length < MIN_SLIDES) throw new HttpError(400, `A slideshow needs at least ${MIN_SLIDES} slides`);
    const caption = String(body.caption ?? original.caption).trim();
    if ([...caption].length > MAX_CAPTION) throw new HttpError(400, `The caption can have up to ${MAX_CAPTION} characters`);
    const show: Slideshow = {
      format: original.format, slides, caption,
      look: LOOKS.find((look) => look === body.look) ?? "bright",
      warnings: checkSlides(slides, caption, keptClaims(run), run.profile!.name),
    };
    const id = randomUUID();
    begin(id, ctx.user.id);
    try {
      billing.spend(ctx.user.id, "slideshow");
    } catch (error) {
      active.delete(id);
      throw error;
    }
    db.run("INSERT INTO slideshows (id, user_id, run_id, data, status, step, created_at) VALUES (?, ?, ?, ?, 'rendering', 'Starting', ?)", id, ctx.user.id, run.id, JSON.stringify(show), now());
    background(id, () => drawShow(id, run, show), (error) => failShow(ctx.user.id, id, error));
    ctx.json({ id }, 202);
  });
  router.add("GET", "/api/slideshows/:id/slide/:name", async (ctx) => {
    const { row, show } = loadShow(ctx);
    const names = show.slides.flatMap((_, i) => (Object.keys(SIZES) as Size[]).map((size) => slideFile(size, i)));
    if (!names.includes(ctx.params.name)) throw new HttpError(404, "Not found");
    await sendFile(ctx.res, path.join(showDir(row.id), ctx.params.name), "image/jpeg");
  });
  async function drawShow(id: string, run: Run, show: Slideshow): Promise<void> {
    await mkdir(showDir(id), { recursive: true });
    await drawSlides({
      slides: show.slides, look: show.look, address: run.appUrl.replace(/^https?:\/\//, "").replace(/\/$/, ""), imageDir: runDir(run.id), outDir: showDir(id),
      onStep: (step) => void db.run("UPDATE slideshows SET step = ? WHERE id = ?", step, id),
    });
    db.run("UPDATE slideshows SET status = 'ready', step = 'Ready' WHERE id = ?", id);
  }
  function failShow(userId: string, id: string, error: Error): void {
    billing.refund(userId, "slideshow");
    db.run("UPDATE slideshows SET status = 'failed', step = 'Failed', error = ? WHERE id = ?", error.message, id);
  }
  const slideImages = (id: string, size: Size, count: number) => Promise.all(Array.from({ length: count }, (_, i) => readFile(path.join(showDir(id), slideFile(size, i)))));
  router.add("GET", "/api/slideshows/:id/slides.zip", async (ctx) => {
    const { row, show } = loadShow(ctx);
    if (row.status !== "ready") throw new HttpError(409, "The slides are not ready yet");
    const size: Size = ctx.url.searchParams.get("size") === "feed" ? "feed" : "tall";
    const images = await slideImages(row.id, size, show.slides.length);
    const file = zip([...images.map((data, i) => ({ name: `slide-${i + 1}.jpg`, data })), { name: "caption.txt", data: Buffer.from(show.caption) }]);
    ctx.res.writeHead(200, { "content-type": "application/zip", "content-length": file.length, "cache-control": "private, no-cache", "content-disposition": `attachment; filename="slides-${size}.zip"` });
    ctx.res.end(file);
  });
  /** Sends finished slides: a carousel on Instagram, a short video on TikTok. */
  async function sendSlides(userId: string, id: string, show: Slideshow, provider: "instagram" | "tiktok", caption: string, mode?: string): Promise<{ url: string }> {
    const held = connection(userId, provider);
    if (!held) throw new HttpError(409, `Connect ${provider === "tiktok" ? "TikTok" : "Instagram"} first`);
    if ([...caption].length > MAX_CAPTION) throw new HttpError(400, `The caption can have up to ${MAX_CAPTION} characters`);
    if (sending.has(id)) throw new HttpError(409, "Already publishing these slides");
    sending.add(id);
    try {
      billing.spend(userId, "post");
      try {
        let sent: { id: string; url: string };
        if (provider === "tiktok") {
          const file = path.join(showDir(id), "slides.mp4");
          await toVideo(showDir(id), show.slides.length, file);
          const data = await readFile(file);
          await rm(file, { force: true });
          sent = await social.publishVideo(userId, "tiktok", held, { title: "", description: caption, privacy: mode === "private" ? "private" : "draft", data });
        } else {
          const images = await slideImages(id, "feed", show.slides.length);
          sent = await social.publishCarousel(userId, held, { caption, slides: images.map((data, i) => ({ data, alt: show.slides[i].text })) });
        }
        db.run("INSERT INTO slideshow_posts (slideshow_id, user_id, provider, external_id, url, created_at) VALUES (?, ?, ?, ?, ?, ?)", id, userId, provider, sent.id, sent.url, now());
        return { url: sent.url };
      } catch (error) {
        billing.refund(userId, "post");
        throw new HttpError(502, (error as Error).message);
      }
    } finally {
      sending.delete(id);
    }
  }
  router.add("POST", "/api/slideshows/:id/publish", async (ctx) => {
    const { row, show } = loadShow(ctx);
    if (row.status !== "ready") throw new HttpError(409, "The slides are not ready yet");
    const body = await ctx.body();
    const provider = body.provider === "tiktok" ? "tiktok" : "instagram";
    return sendSlides(ctx.user.id, row.id, show, provider, String(body.caption ?? show.caption).trim(), String(body.mode ?? ""));
  });
  router.add("DELETE", "/api/slideshows/:id", async (ctx) => {
    const { row } = loadShow(ctx);
    if (active.has(row.id) || queued.has(row.id) || sending.has(row.id)) throw new HttpError(409, "Wait for the slides to finish");
    db.run("DELETE FROM slideshows WHERE id = ?", row.id);
    await rm(showDir(row.id), { recursive: true, force: true });
    return { deleted: true };
  });

  // ---- the week ------------------------------------------------------------
  interface WeekRow { id: string; user_id: string; run_id: string; at: number; kind: "slides" | "post"; data: string; status: string; ref_id: string | null }
  type WeekData = Idea & TextDraft & { warnings: string[] };
  const loadItem = (ctx: Ctx) => {
    const row = db.get<WeekRow>("SELECT * FROM week_items WHERE id = ? AND user_id = ?", ctx.params.id, ctx.user.id);
    if (!row) throw new HttpError(404, "Draft not found");
    return row;
  };
  /** What became of an approved draft */
  function outcome(row: WeekRow): { outcome?: string; problem?: string; url?: string; done?: boolean; busy?: boolean } {
    if (row.status !== "approved" || !row.ref_id) return {};
    if (row.kind === "post") {
      const post = db.get<{ status: string; url: string | null; error: string | null }>("SELECT status, url, error FROM posts WHERE id = ?", row.ref_id);
      if (!post) return { problem: "Deleted from Posts" };
      if (post.status === "published") return { outcome: "Posted", url: post.url ?? undefined, done: true };
      if (post.status === "failed") return { outcome: "Not sent", problem: post.error ?? undefined };
      return { outcome: post.status === "scheduled" ? "Scheduled in Posts" : "Ready in Posts" };
    }
    const show = db.get<{ status: string; error: string | null; publish_to: string | null; publish_error: string | null }>("SELECT status, error, publish_to, publish_error FROM slideshows WHERE id = ?", row.ref_id);
    if (!show) return { problem: "Deleted from Slides" };
    const sent = db.get<{ url: string; provider: string }>("SELECT url, provider FROM slideshow_posts WHERE slideshow_id = ?", row.ref_id);
    if (sent) return { outcome: sent.provider === "tiktok" ? "Sent to TikTok" : "Posted", url: sent.url, done: true };
    if (show.status === "rendering") return queued.has(row.ref_id) ? { outcome: "Making the slides", busy: true } : { problem: "Interrupted. Undo and approve again" };
    if (show.status === "failed") return { problem: show.error ?? "The slides could not be made" };
    if (show.publish_error) return { outcome: "Not sent", problem: show.publish_error };
    return { outcome: show.publish_to ? `Goes to ${show.publish_to === "tiktok" ? "TikTok" : "Instagram"}` : "Slides ready to post" };
  }

  router.add("GET", "/api/week", (ctx) =>
    db.all<WeekRow>("SELECT * FROM week_items WHERE user_id = ? ORDER BY at LIMIT 40", ctx.user.id)
      // Yesterday's undecided drafts have had their day.
      .filter((row) => row.at > Date.now() - 86_400_000 || row.status === "approved")
      .filter((row) => row.at > Date.now() - 7 * 86_400_000)
      .map((row) => ({ id: row.id, at: row.at, kind: row.kind, status: row.status, data: JSON.parse(row.data) as WeekData, ...outcome(row) })),
  );
  router.add("POST", "/api/week", async (ctx) => {
    const body = await ctx.body();
    const run = loadRun(ctx.user.id, String(body.runId ?? ""));
    if (!run.profile) throw new HttpError(409, "Analyze the product first");
    if (!keptClaims(run).length) throw new HttpError(409, "Keep at least one claim first");
    const times = (Array.isArray(body.times) ? body.times : []).map(Number);
    if (times.length !== 7 || times.some((t) => !(t > Date.now() - 86_400_000 && t < Date.now() + 15 * 86_400_000))) throw new HttpError(400, "Pick seven days in the next two weeks");
    const id = randomUUID();
    begin(id, ctx.user.id);
    try {
      billing.spend(ctx.user.id, "ai");
      const worked = whatWorked(ctx.user.id);
      const used = postIdeas(ctx.user.id).filter((idea) => idea.runId === run.id).slice(0, 20).map((idea) => idea.slides[0].text);
      const [ideas, texts] = await Promise.all([writeIdeas(deps.model, run, { used, worked }), writeTextPosts(deps.model, run, worked)]).catch((error) => {
        billing.refund(ctx.user.id, "ai");
        throw new HttpError(502, `Writing the week failed: ${error.message}`);
      });
      // Undecided drafts make way for the new ones. Approved days are left as they are.
      db.run("DELETE FROM week_items WHERE user_id = ? AND status <> 'approved'", ctx.user.id);
      const taken = new Set(db.all<{ at: number }>("SELECT at FROM week_items WHERE user_id = ?", ctx.user.id).map((row) => new Date(row.at).toDateString()));
      const drafts = [
        ...ideas.slice(0, SLIDE_DAYS.length).map((idea, i) => ({ day: SLIDE_DAYS[i], kind: "slides", data: { ...idea, warnings: checkSlides(idea.slides, idea.caption, keptClaims(run), run.profile!.name) } })),
        ...texts.map((text, i) => ({ day: TEXT_DAYS[i], kind: "post", data: text })),
      ].filter((draft) => !taken.has(new Date(times[draft.day]).toDateString()));
      for (const draft of drafts) {
        db.run("INSERT INTO week_items (id, user_id, run_id, at, kind, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", randomUUID(), ctx.user.id, run.id, times[draft.day], draft.kind, JSON.stringify(draft.data), now());
      }
      return { added: drafts.length };
    } finally {
      active.delete(id);
    }
  });
  router.add("PATCH", "/api/week/:id", async (ctx) => {
    const row = loadItem(ctx);
    if (row.status !== "waiting") throw new HttpError(409, "Undo it before editing");
    const body = await ctx.body();
    const run = loadRun(ctx.user.id, row.run_id);
    const data = JSON.parse(row.data) as WeekData;
    if (row.kind === "post") {
      const text = String(body.text ?? "").trim();
      if (!text || postLength(data.channel, text) > LIMITS[data.channel]) throw new HttpError(400, text ? `Too long for ${data.channel}` : "Write something first");
      Object.assign(data, { text, title: String(body.title ?? data.title).trim().slice(0, 300), warnings: checkDraft("This post", { text, claimIds: data.claimIds }, keptClaims(run)) });
    } else {
      const words = Array.isArray(body.slides) ? body.slides : [];
      const slides = cleanSlides(data.slides.map((slide, i) => ({ ...slide, text: words[i] ?? slide.text })), run);
      if (slides.length < MIN_SLIDES) throw new HttpError(400, `A slideshow needs at least ${MIN_SLIDES} slides`);
      const caption = String(body.caption ?? data.caption).trim();
      if ([...caption].length > MAX_CAPTION) throw new HttpError(400, `The caption can have up to ${MAX_CAPTION} characters`);
      Object.assign(data, { slides, caption, warnings: checkSlides(slides, caption, keptClaims(run), run.profile!.name) });
    }
    db.run("UPDATE week_items SET data = ? WHERE id = ?", JSON.stringify(data), row.id);
    return { ok: true };
  });
  router.add("POST", "/api/week/:id/approve", async (ctx) => {
    const row = loadItem(ctx);
    if (row.status !== "waiting") throw new HttpError(409, "Already decided");
    const { to } = await ctx.body<{ to?: string }>();
    const data = JSON.parse(row.data) as WeekData;
    const later = row.at > Date.now();
    let ref: string;
    if (row.kind === "post") {
      ref = randomUUID();
      db.run("INSERT INTO posts (id, user_id, run_id, channel, title, body, status, scheduled_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ref, ctx.user.id, row.run_id, data.channel, data.title, data.text, later ? "scheduled" : "approved", later ? row.at : null, now());
    } else {
      const provider = to === "instagram" || to === "tiktok" ? to : null;
      if (provider && !connection(ctx.user.id, provider)) throw new HttpError(409, "Connect the account first");
      const run = loadRun(ctx.user.id, row.run_id);
      const show: Slideshow = { format: data.format, slides: cleanSlides(data.slides, run), caption: data.caption, look: "bright", warnings: data.warnings };
      if (show.slides.length < MIN_SLIDES) throw new HttpError(409, "Its claims or pictures are gone. Fill the week again");
      billing.spend(ctx.user.id, "slideshow");
      ref = randomUUID();
      db.run("INSERT INTO slideshows (id, user_id, run_id, data, status, step, publish_at, publish_to, created_at) VALUES (?, ?, ?, ?, 'rendering', 'Waiting', ?, ?, ?)",
        ref, ctx.user.id, run.id, JSON.stringify(show), provider ? Math.max(row.at, Date.now()) : null, provider, now());
      const id = ref;
      queued.add(id);
      drawing = drawing
        .then(() => drawShow(id, run, show))
        .catch((error) => failShow(ctx.user.id, id, error))
        .catch((error) => console.error(error))
        .finally(() => queued.delete(id));
    }
    db.run("UPDATE week_items SET status = 'approved', ref_id = ? WHERE id = ?", ref, row.id);
    return { ok: true };
  });
  router.add("POST", "/api/week/:id/skip", (ctx) => {
    const row = loadItem(ctx);
    if (row.status !== "waiting") throw new HttpError(409, "Already decided");
    db.run("UPDATE week_items SET status = 'skipped' WHERE id = ?", row.id);
    return { ok: true };
  });
  router.add("POST", "/api/week/:id/undo", async (ctx) => {
    const row = loadItem(ctx);
    if (row.status === "approved" && row.ref_id) {
      if (outcome(row).done) throw new HttpError(409, "It has already gone out");
      if (queued.has(row.ref_id) || sending.has(row.ref_id)) throw new HttpError(409, "Wait for the slides to finish");
      if (row.kind === "post") db.run("DELETE FROM posts WHERE id = ? AND user_id = ? AND status NOT IN ('published','publishing')", row.ref_id, ctx.user.id);
      else {
        db.run("DELETE FROM slideshows WHERE id = ? AND user_id = ?", row.ref_id, ctx.user.id);
        await rm(showDir(row.ref_id), { recursive: true, force: true });
      }
    }
    db.run("UPDATE week_items SET status = 'waiting', ref_id = NULL WHERE id = ?", row.id);
    return { ok: true };
  });

  // ---- connections ---------------------------------------------------------
  const connection = (userId: string, provider: Provider) => {
    const row = db.get<{ data: string }>("SELECT data FROM connections WHERE user_id = ? AND provider = ?", userId, provider);
    return row ? db.open<Token>(row.data) : undefined;
  };
  const storeConnection = (userId: string, provider: Provider, token: Token) =>
    db.run(
      "INSERT INTO connections (user_id, provider, label, data, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, provider) DO UPDATE SET label = excluded.label, data = excluded.data",
      userId, provider, token.label, db.seal(token), now(),
    );
  async function liveToken(userId: string, provider: Provider): Promise<Token> {
    const stored = connection(userId, provider);
    if (!stored) throw new HttpError(409, "Connect the account first");
    const token = await social.fresh(provider, stored);
    if (token !== stored) storeConnection(userId, provider, token);
    return token;
  }
  const oauth = new Map<string, { userId: string; provider: Provider; verifier: string; expires: number }>();

  router.add("GET", "/api/connections", (ctx) =>
    PROVIDERS.map((provider) => ({
      provider,
      available: Boolean(social.via(provider)),
      label: db.get<{ label: string }>("SELECT label FROM connections WHERE user_id = ? AND provider = ?", ctx.user.id, provider)?.label ?? null,
    })),
  );

  const connectFailed = "/app#/account?connect=failed";
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(config.publicUrl);
  /** Keeps a Composio account, after checking it really belongs to the person signed in */
  async function keepComposio(userId: string, accountId: string): Promise<void> {
    const found = await social.composio!.account(accountId);
    const provider = PROVIDERS.find((p) => p === found.app && social.via(p) === "composio");
    if (!provider || !found.active || found.userId !== composioUser(userId)) throw new Error("That connection does not match this account");
    const replaced = connection(userId, provider)?.composio;
    storeConnection(userId, provider, await social.composioToken(userId, provider, accountId));
    if (replaced !== accountId) await forget(replaced);
  }
  /** Removes the sign-in Composio holds. The connection is dropped here even if that fails. */
  const forget = async (accountId: string | undefined) => {
    if (accountId && social.composio) await social.composio.remove(accountId).catch((error) => console.error((error as Error).message));
  };
  // Composio's "verifier URL": it sends the browser here, and nothing is connected until the signed-in user confirms it.
  router.add("GET", "/connect/composio/verify", async (ctx) => {
    const session = ctx.url.searchParams.get("session_uri") ?? "";
    if (!social.composio || !session || session.length > 2000) return ctx.redirect(connectFailed);
    try {
      await keepComposio(ctx.user.id, await social.composio.completeAuth(ctx.user.id, session));
      ctx.redirect("/app#/account?connect=done");
    } catch (error) {
      console.error((error as Error).message);
      ctx.redirect(connectFailed);
    }
  });
  // The plain return address carries no proof of who signed in, so it is trusted only on your own machine.
  router.add("GET", "/connect/composio/callback", async (ctx) => {
    const id = ctx.url.searchParams.get("connected_account_id") ?? "";
    if (!social.composio || !id) return ctx.redirect(connectFailed);
    if (!local) {
      console.error("A Composio connection came back unverified. Set the project's verifier URL to PUBLIC_URL/connect/composio/verify");
      return ctx.redirect(connectFailed);
    }
    try {
      await keepComposio(ctx.user.id, id);
      ctx.redirect("/app#/account?connect=done");
    } catch (error) {
      console.error((error as Error).message);
      ctx.redirect(connectFailed);
    }
  });

  router.add("GET", "/connect/:provider", async (ctx) => {
    const provider = ctx.params.provider as Provider;
    const way = PROVIDERS.includes(provider) ? social.via(provider) : undefined;
    if (!way) throw new HttpError(404, "Not set up on this server");
    if (way === "composio") {
      try {
        return ctx.redirect(await social.composio!.link(ctx.user.id, provider as ComposioApp, `${config.publicUrl}/connect/composio/callback`));
      } catch (error) {
        console.error((error as Error).message);
        return ctx.redirect(connectFailed);
      }
    }
    const { url, state, verifier } = social.authorize(provider);
    for (const [key, value] of oauth) if (value.expires < Date.now()) oauth.delete(key);
    oauth.set(state, { userId: ctx.user.id, provider, verifier, expires: Date.now() + 600_000 });
    ctx.redirect(url);
  });
  router.add("GET", "/connect/:provider/callback", async (ctx) => {
    const state = ctx.url.searchParams.get("state") ?? "";
    const code = ctx.url.searchParams.get("code");
    const pending = oauth.get(state);
    oauth.delete(state);
    // The state must belong to this signed-in user, so nobody can attach their account to yours.
    if (!code || !pending || pending.userId !== ctx.user.id || pending.provider !== ctx.params.provider || pending.expires < Date.now()) {
      return ctx.redirect("/app#/account?connect=failed");
    }
    try {
      storeConnection(ctx.user.id, pending.provider, await social.exchange(pending.provider, code, pending.verifier));
      ctx.redirect("/app#/account?connect=done");
    } catch (error) {
      console.error((error as Error).message);
      ctx.redirect("/app#/account?connect=failed");
    }
  });
  router.add("DELETE", "/api/connections/:provider", async (ctx) => {
    await forget(connection(ctx.user.id, ctx.params.provider as Provider)?.composio);
    db.run("DELETE FROM connections WHERE user_id = ? AND provider = ?", ctx.user.id, ctx.params.provider);
    return { deleted: true };
  });

  // ---- posts ---------------------------------------------------------------
  const providerFor = (channel: Channel): Provider | undefined => (channel === "X" ? "x" : channel === "LinkedIn" ? "linkedin" : channel === "Reddit" ? "reddit" : undefined);
  function presentPost(userId: string, post: PostRow) {
    const provider = providerFor(post.channel);
    return {
      ...post,
      length: postLength(post.channel, post.body),
      limit: LIMITS[post.channel],
      // Reddit needs a subreddit chosen each time, so it is never sent on a timer
      auto: post.channel !== "Reddit" && Boolean(provider && connection(userId, provider)),
      ask: post.channel === "Reddit" && Boolean(connection(userId, "reddit")),
      composeUrl: composeUrl(post.channel, post.title, post.body),
    };
  }
  const loadPost = (ctx: Ctx) => {
    const row = db.get<PostRow>("SELECT * FROM posts WHERE id = ? AND user_id = ?", ctx.params.id, ctx.user.id);
    if (!row) throw new HttpError(404, "Post not found");
    return row;
  };
  function postInput(body: Record<string, unknown>) {
    const channel = String(body.channel) as Channel;
    if (!CHANNELS.includes(channel)) throw new HttpError(400, "Pick a channel");
    const text = String(body.body ?? "").trim();
    if (!text) throw new HttpError(400, "Write something first");
    if (postLength(channel, text) > LIMITS[channel]) throw new HttpError(400, `Too long for ${channel}`);
    return { channel, text, title: String(body.title ?? "").trim().slice(0, 300) };
  }

  router.add("GET", "/api/posts", (ctx) =>
    db.all<PostRow>("SELECT * FROM posts WHERE user_id = ? ORDER BY COALESCE(scheduled_at, published_at) IS NOT NULL, COALESCE(scheduled_at, published_at), created_at DESC", ctx.user.id).map((p) => presentPost(ctx.user.id, p)),
  );
  router.add("POST", "/api/posts", async (ctx) => {
    const body = await ctx.body();
    const { channel, text, title } = postInput(body);
    if (db.get<{ n: number }>("SELECT COUNT(*) AS n FROM posts WHERE user_id = ?", ctx.user.id)!.n >= 500) throw new HttpError(429, "Delete some old posts first");
    const id = randomUUID();
    db.run("INSERT INTO posts (id, user_id, run_id, channel, title, body, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'draft', ?)", id, ctx.user.id, body.runId ? String(body.runId) : null, channel, title, text, now());
    return { id };
  });
  router.add("PATCH", "/api/posts/:id", async (ctx) => {
    const post = loadPost(ctx);
    if (post.status === "published" || post.status === "publishing") throw new HttpError(409, "That post has already gone out");
    const { channel, text, title } = postInput({ ...post, ...(await ctx.body()) });
    // Any edit sends it back to draft: what goes out is always what was approved.
    db.run("UPDATE posts SET channel = ?, title = ?, body = ?, status = 'draft', scheduled_at = NULL, error = NULL WHERE id = ?", channel, title, text, post.id);
    return { ok: true };
  });
  router.add("DELETE", "/api/posts/:id", (ctx) => {
    db.run("DELETE FROM posts WHERE id = ?", loadPost(ctx).id);
    return { deleted: true };
  });
  router.add("POST", "/api/posts/:id/approve", async (ctx) => {
    const post = loadPost(ctx);
    if (post.status === "published" || post.status === "publishing") throw new HttpError(409, "That post has already gone out");
    const { scheduledAt } = await ctx.body<{ scheduledAt?: number }>();
    const at = scheduledAt ? Number(scheduledAt) : null;
    if (at !== null && !(at > Date.now() - 60_000 && at < Date.now() + 366 * 86_400_000)) throw new HttpError(400, "Pick a time in the coming year");
    db.run("UPDATE posts SET status = ?, scheduled_at = ?, error = NULL WHERE id = ?", at ? "scheduled" : "approved", at, post.id);
    return { ok: true };
  });

  async function publishPost(post: PostRow, subreddit?: string): Promise<void> {
    const provider = providerFor(post.channel);
    if (!provider) throw new HttpError(409, `Post to ${post.channel} yourself, then mark it as posted`);
    if (provider === "reddit" && !post.title.trim()) throw new HttpError(400, "A Reddit post needs a title. Use Edit to add one");
    const token = await liveToken(post.user_id, provider);
    const link = post.channel === "X" && hasLink(post.body);
    billing.spend(post.user_id, "post");
    try {
      if (link) billing.spend(post.user_id, "linkPost");
    } catch (error) {
      billing.refund(post.user_id, "post");
      throw error;
    }
    // Claim the row first, so two callers cannot send it twice.
    if (!db.run("UPDATE posts SET status = 'publishing' WHERE id = ? AND status IN ('approved','scheduled','failed')", post.id)) {
      billing.refund(post.user_id, "post");
      if (link) billing.refund(post.user_id, "linkPost");
      throw new HttpError(409, "Approve the post first");
    }
    try {
      const sent = provider === "reddit"
        ? await social.redditSubmit(post.user_id, token, { title: post.title, text: post.body, subreddit })
        : await social.publish(provider, token, post.body, undefined, post.user_id);
      db.run("UPDATE posts SET status = 'published', published_at = ?, external_id = ?, url = ?, error = NULL WHERE id = ?", Date.now(), sent.id, sent.url, post.id);
    } catch (error) {
      billing.refund(post.user_id, "post");
      if (link) billing.refund(post.user_id, "linkPost");
      db.run("UPDATE posts SET status = 'failed', error = ? WHERE id = ?", (error as Error).message, post.id);
      throw new HttpError(502, (error as Error).message);
    }
  }
  router.add("POST", "/api/posts/:id/publish", async (ctx) => {
    const post = loadPost(ctx);
    if (!["approved", "scheduled", "failed"].includes(post.status)) throw new HttpError(409, "Approve the post first");
    const { subreddit } = await ctx.body<{ subreddit?: string }>();
    await publishPost(post, subreddit ? String(subreddit) : undefined);
    return { ok: true };
  });
  router.add("POST", "/api/posts/:id/posted", async (ctx) => {
    const post = loadPost(ctx);
    const { url } = await ctx.body<{ url?: string }>();
    let link: string | null = null;
    if (url) {
      try {
        link = parsePublicUrl(String(url)).href;
      } catch (error) {
        throw new HttpError(400, (error as Error).message);
      }
    }
    db.run("UPDATE posts SET status = 'published', published_at = ?, url = ?, error = NULL WHERE id = ?", Date.now(), link, post.id);
    return { ok: true };
  });

  const LATE = 3_600_000;
  /** Sends approved posts whose time has come, for connected accounts. */
  async function publishDue(): Promise<void> {
    const due = db.all<PostRow>("SELECT * FROM posts WHERE status = 'scheduled' AND scheduled_at <= ? ORDER BY scheduled_at LIMIT 10", Date.now());
    for (const post of due) {
      const provider = providerFor(post.channel);
      if (!provider || provider === "reddit" || !connection(post.user_id, provider)) continue; // stays "due" for the user to post
      // A server that was asleep must not send old news: a post this late waits for its author.
      if (Date.now() - post.scheduled_at! > LATE) {
        db.run("UPDATE posts SET status = 'failed', error = ? WHERE id = ? AND status = 'scheduled'", "Not sent: the app was not running at the set time. Publish it now or pick a new time.", post.id);
        continue;
      }
      try {
        await publishPost(post);
      } catch (error) {
        db.run("UPDATE posts SET status = 'failed', error = ? WHERE id = ? AND status = 'scheduled'", (error as Error).message, post.id);
      }
    }
    await publishDueSlides();
  }
  /** Slides approved for a time and a place */
  async function publishDueSlides(): Promise<void> {
    const due = db.all<SlideshowRow & { user_id: string; publish_at: number; publish_to: "instagram" | "tiktok" }>(
      `SELECT * FROM slideshows s WHERE status = 'ready' AND publish_to IS NOT NULL AND publish_at <= ? AND publish_error IS NULL
       AND NOT EXISTS (SELECT 1 FROM slideshow_posts p WHERE p.slideshow_id = s.id) ORDER BY publish_at LIMIT 5`, Date.now());
    for (const row of due) {
      const problem = (text: string | null) => db.run("UPDATE slideshows SET publish_error = ? WHERE id = ?", text, row.id);
      if (Date.now() - row.publish_at > LATE) {
        problem("Not sent: the app was not running at the set time. Publish it from Slides.");
        continue;
      }
      // Marked before sending, so a restart halfway can never post it twice.
      problem("Stopped while sending. Check the account before publishing it again.");
      try {
        const show = JSON.parse(row.data) as Slideshow;
        await sendSlides(row.user_id, row.id, show, row.publish_to, show.caption);
        problem(null);
      } catch (error) {
        problem((error as Error).message);
      }
    }
  }

  // ---- inbox ---------------------------------------------------------------
  const inboxOnly = (userId: string) => {
    if (!billing.planFor(userId).inbox) throw new HttpError(402, "The inbox and ideas board are part of Pro");
  };
  const addComments = (userId: string, source: string, postId: string | null, items: { externalId: string; author: string; body: string }[]) =>
    items.reduce(
      (added, item) =>
        added +
        db.run("INSERT OR IGNORE INTO comments (id, user_id, post_id, source, external_id, author, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          randomUUID(), userId, postId, source, item.externalId, item.author.slice(0, 80), item.body.slice(0, 1500), now()),
      0,
    );
  interface CommentRow { id: string; source: string; post_id: string | null; external_id: string; body: string; reply: string | null; reply_status: string; category: string | null }
  const loadComment = (ctx: Ctx) => {
    const row = db.get<CommentRow>("SELECT * FROM comments WHERE id = ? AND user_id = ?", ctx.params.id, ctx.user.id);
    if (!row) throw new HttpError(404, "Comment not found");
    return row;
  };

  router.add("GET", "/api/comments", (ctx) => db.all("SELECT * FROM comments WHERE user_id = ? ORDER BY created_at DESC LIMIT 300", ctx.user.id));
  router.add("POST", "/api/comments", async (ctx) => {
    inboxOnly(ctx.user.id);
    const body = await ctx.body();
    const source = CHANNELS.find((c) => c === body.source) ?? "Other";
    const items = parsePasted(String(body.text ?? "")).map((c) => ({ ...c, externalId: `paste:${c.author}:${c.body.slice(0, 120)}` }));
    if (!items.length) throw new HttpError(400, "Paste at least one comment");
    return { added: addComments(ctx.user.id, source, null, items) };
  });
  router.add("POST", "/api/comments/sync", async (ctx) => {
    inboxOnly(ctx.user.id);
    const body = await ctx.body();
    if (body.youtube) {
      const held = connection(ctx.user.id, "youtube");
      if (!held && !config.youtubeKey) throw new HttpError(400, "Connect YouTube on the Account page first");
      try {
        return { added: addComments(ctx.user.id, "YouTube", null, await social.youtubeComments(String(body.youtube), held ? { userId: ctx.user.id, token: held } : undefined)) };
      } catch (error) {
        throw new HttpError(502, (error as Error).message);
      }
    }
    const recent = (channel: Channel) =>
      db.all<PostRow>("SELECT * FROM posts WHERE user_id = ? AND channel = ? AND status = 'published' AND published_at > ? ORDER BY published_at DESC LIMIT 5", ctx.user.id, channel, Date.now() - 7 * 86_400_000);
    const x = connection(ctx.user.id, "x");
    const reddit = connection(ctx.user.id, "reddit");
    const youtube = connection(ctx.user.id, "youtube");
    const instagram = connection(ctx.user.id, "instagram");
    if (!x && !reddit && !youtube && !instagram) throw new HttpError(409, "Connect X, Reddit, YouTube or Instagram on the Account page first");
    let added = 0;
    let checked = 0;
    try {
      if (x) {
        const token = await liveToken(ctx.user.id, "x");
        for (const post of recent("X").filter((p) => p.external_id)) {
          added += addComments(ctx.user.id, "X", post.id, await social.xReplies(token, post.external_id!));
          checked++;
        }
      }
      // Reddit posts are made by hand, so the link given when marking them posted says where to look.
      if (reddit) {
        for (const post of recent("Reddit").filter((p) => p.url && redditPostId(p.url))) {
          added += addComments(ctx.user.id, "Reddit", post.id, await social.redditComments(ctx.user.id, reddit, post.url!));
          checked++;
        }
      }
      // Videos published from here are checked without pasting their links.
      if (youtube) {
        for (const sent of videoPosts(ctx.user.id).filter((p) => p.provider === "youtube").slice(0, 5)) {
          added += addComments(ctx.user.id, "YouTube", null, await social.youtubeComments(sent.url, { userId: ctx.user.id, token: youtube }));
          checked++;
        }
      }
      if (instagram) {
        const read = await social.instagramComments(ctx.user.id, instagram);
        added += addComments(ctx.user.id, "Instagram", null, read.comments);
        checked += read.posts;
      }
    } catch (error) {
      throw new HttpError(502, (error as Error).message);
    }
    return { added, checked };
  });
  router.add("POST", "/api/comments/classify", async (ctx) => {
    inboxOnly(ctx.user.id);
    const fresh = db.all<{ id: string; body: string }>("SELECT id, body FROM comments WHERE user_id = ? AND category IS NULL LIMIT 40", ctx.user.id);
    if (!fresh.length) return { sorted: 0 };
    billing.spend(ctx.user.id, "ai");
    try {
      const run = latestProfile(ctx.user.id);
      const items = await classify(deps.fastModel, run ? `${run.profile!.name}: ${run.profile!.oneLiner}` : "", run?.profile!.claims.map((c) => c.text) ?? [], fresh);
      for (const item of items) db.run("UPDATE comments SET category = ?, reply = ? WHERE id = ? AND user_id = ?", item.category, item.reply.slice(0, 600), item.id, ctx.user.id);
      return { sorted: items.length };
    } catch (error) {
      billing.refund(ctx.user.id, "ai");
      throw new HttpError(502, `Sorting failed: ${(error as Error).message}`);
    }
  });
  router.add("PATCH", "/api/comments/:id", async (ctx) => {
    const comment = loadComment(ctx);
    const body = await ctx.body();
    const reply = typeof body.reply === "string" ? body.reply.slice(0, 1000) : comment.reply;
    const status = ["open", "done"].includes(String(body.status)) ? String(body.status) : comment.reply_status;
    db.run("UPDATE comments SET reply = ?, reply_status = ? WHERE id = ?", reply, status, comment.id);
    return { ok: true };
  });
  router.add("POST", "/api/comments/:id/send", async (ctx) => {
    const comment = loadComment(ctx);
    const target = REPLIES[comment.source];
    if (!target || comment.external_id.startsWith("paste:")) throw new HttpError(409, "Copy the reply and post it yourself");
    const text = comment.reply?.trim();
    if (!text || postLength(comment.source === "X" ? "X" : "Reddit", text) > target.limit) throw new HttpError(400, `Write a reply of up to ${target.limit} characters`);
    if (comment.reply_status !== "open") throw new HttpError(409, "Already answered");
    const token = target.provider === "x" ? await liveToken(ctx.user.id, "x") : connection(ctx.user.id, target.provider);
    if (!token) throw new HttpError(409, "Connect the account first");
    billing.spend(ctx.user.id, "post");
    // Claim the comment first, so two clicks cannot send it twice.
    if (!db.run("UPDATE comments SET reply_status = 'sending' WHERE id = ? AND reply_status = 'open'", comment.id)) {
      billing.refund(ctx.user.id, "post");
      throw new HttpError(409, "Already answered");
    }
    try {
      await social.sendReply(ctx.user.id, target.provider, token, comment.external_id, text);
      db.run("UPDATE comments SET reply_status = 'sent' WHERE id = ?", comment.id);
    } catch (error) {
      billing.refund(ctx.user.id, "post");
      db.run("UPDATE comments SET reply_status = 'open' WHERE id = ?", comment.id);
      throw new HttpError(502, (error as Error).message);
    }
    return { ok: true };
  });
  router.add("DELETE", "/api/comments/:id", (ctx) => {
    db.run("DELETE FROM comments WHERE id = ?", loadComment(ctx).id);
    return { deleted: true };
  });

  // ---- ideas ---------------------------------------------------------------
  const ideas = (userId: string) =>
    db.all<{ id: string; title: string; detail: string; kind: string; status: string; mentions: number }>(
      `SELECT i.id, i.title, i.detail, i.kind, i.status, COUNT(c.id) AS mentions FROM ideas i LEFT JOIN comments c ON c.idea_id = i.id
       WHERE i.user_id = ? GROUP BY i.id ORDER BY mentions DESC, i.created_at DESC`, userId);

  router.add("GET", "/api/ideas", (ctx) => {
    const repo = latestProfile(ctx.user.id)?.repo;
    return ideas(ctx.user.id).map((idea) => ({
      ...idea,
      // A prefilled GitHub form: the developer reviews and submits it, so no token is needed.
      issueUrl: repo
        ? `https://github.com/${repo}/issues/new?${new URLSearchParams({ title: idea.title, body: `${idea.detail}\n\nAsked for ${idea.mentions} time(s).` })}`
        : null,
    }));
  });
  router.add("POST", "/api/ideas/group", async (ctx) => {
    inboxOnly(ctx.user.id);
    const comments = db.all<{ id: string; body: string; category: string }>("SELECT id, body, category FROM comments WHERE user_id = ? AND idea_id IS NULL AND category IN ('request','bug') LIMIT 60", ctx.user.id);
    if (!comments.length) return { grouped: 0 };
    billing.spend(ctx.user.id, "ai");
    let grouped;
    try {
      grouped = await groupIdeas(deps.model, comments, ideas(ctx.user.id).map(({ id, title }) => ({ id, title })));
    } catch (error) {
      billing.refund(ctx.user.id, "ai");
      throw new HttpError(502, `Grouping failed: ${(error as Error).message}`);
    }
    for (const idea of grouped) {
      const id = idea.existingId || randomUUID();
      if (!idea.existingId) db.run("INSERT INTO ideas (id, user_id, title, detail, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)", id, ctx.user.id, idea.title.slice(0, 120), idea.detail.slice(0, 1000), idea.kind, now());
      for (const commentId of idea.commentIds) db.run("UPDATE comments SET idea_id = ? WHERE id = ? AND user_id = ?", id, commentId, ctx.user.id);
    }
    return { grouped: grouped.length };
  });
  router.add("PATCH", "/api/ideas/:id", async (ctx) => {
    const { status } = await ctx.body();
    if (!["open", "planned", "done"].includes(String(status))) throw new HttpError(400, "Unknown status");
    db.run("UPDATE ideas SET status = ? WHERE id = ? AND user_id = ?", String(status), ctx.params.id, ctx.user.id);
    return { ok: true };
  });
  router.add("DELETE", "/api/ideas/:id", (ctx) => {
    if (db.run("DELETE FROM ideas WHERE id = ? AND user_id = ?", ctx.params.id, ctx.user.id)) {
      db.run("UPDATE comments SET idea_id = NULL WHERE idea_id = ? AND user_id = ?", ctx.params.id, ctx.user.id);
    }
    return { deleted: true };
  });

  // ---- results -------------------------------------------------------------
  const results = (userId: string) => listResults(db, userId, FORMATS);
  router.add("GET", "/api/results", (ctx) => {
    const items = results(ctx.user.id);
    return { items, best: bestFormats(items) };
  });
  const checking = new Set<string>();
  router.add("POST", "/api/results/refresh", async (ctx) => {
    const userId = ctx.user.id;
    if (checking.has(userId)) throw new HttpError(409, "Already checking");
    checking.add(userId);
    const problems: string[] = [];
    let updated = 0;
    try {
      const items = results(userId);
      for (const provider of ["youtube", "instagram", "reddit"] as const) {
        const held = connection(userId, provider);
        const mine = items.filter((r) => r.provider === provider && r.externalId).slice(0, 20);
        if (!held?.composio || !mine.length) continue;
        try {
          const numbers = await social.postNumbers(userId, provider, held, mine.map((r) => r.externalId));
          for (const item of mine) {
            const found = numbers.get(item.externalId);
            if (!found) continue;
            saveResult(db, userId, item.ref, found);
            updated++;
          }
        } catch (error) {
          problems.push(`${providerName(provider)}: ${(error as Error).message}`);
        }
      }
      const tiktok = connection(userId, "tiktok");
      if (tiktok?.composio) {
        try {
          for (const video of await social.tiktokVideos(userId, tiktok)) {
            saveResult(db, userId, `tiktok:${video.id}`, video, { label: video.label, url: video.url });
            updated++;
          }
        } catch (error) {
          problems.push(`TikTok: ${(error as Error).message}`);
        }
      }
    } finally {
      checking.delete(userId);
    }
    return { updated, problems };
  });
  // For places no connection can read, such as LinkedIn or a post made by hand.
  router.add("POST", "/api/results", async (ctx) => {
    const body = await ctx.body();
    const item = results(ctx.user.id).find((r) => r.ref === body.ref);
    if (!item) throw new HttpError(404, "Post not found");
    const number = (value: unknown) => {
      if (value === "" || value === null || value === undefined) return null;
      const n = Number(value);
      if (!Number.isInteger(n) || n < 0 || n > 1e10) throw new HttpError(400, "Numbers must be 0 or more");
      return n;
    };
    saveResult(db, ctx.user.id, item.ref, { views: number(body.views), likes: number(body.likes), comments: number(body.comments), shares: null }, { typed: true, label: item.ref.startsWith("tiktok:") ? item.label : "", url: item.url ?? undefined });
    return { ok: true };
  });

  // ---- links and weekly plan ----------------------------------------------
  const links = (userId: string) =>
    db.all<{ code: string; url: string; label: string; signups: number; clicks: number; week: number }>(
      `SELECT l.code, l.url, l.label, l.signups, COUNT(c.code) AS clicks, SUM(CASE WHEN c.at > ? THEN 1 ELSE 0 END) AS week
       FROM links l LEFT JOIN clicks c ON c.code = l.code WHERE l.user_id = ? GROUP BY l.code ORDER BY l.created_at DESC`,
      Date.now() - 7 * 86_400_000, userId,
    );

  router.add("GET", "/api/links", (ctx) => links(ctx.user.id).map((l) => ({ ...l, week: l.week ?? 0, short: `${config.publicUrl}/l/${l.code}` })));
  router.add("POST", "/api/links", async (ctx) => {
    const body = await ctx.body();
    let url: string;
    try {
      url = parsePublicUrl(String(body.url ?? "")).href;
    } catch (error) {
      throw new HttpError(400, (error as Error).message);
    }
    // Only links to a product you analysed, so this cannot be used as an open redirector.
    const hosts = new Set(userRuns(ctx.user.id).filter((r) => r.profile).map((r) => new URL(r.appUrl).hostname).concat("github.com"));
    if (!hosts.has(new URL(url).hostname)) throw new HttpError(400, "Links can point to your analyzed app or to GitHub");
    if (links(ctx.user.id).length >= 100) throw new HttpError(429, "Delete some old links first");
    const code = randomBytes(5).toString("base64url");
    db.run("INSERT INTO links (code, user_id, url, label, created_at) VALUES (?, ?, ?, ?, ?)", code, ctx.user.id, url, String(body.label ?? "link").trim().slice(0, 40) || "link", now());
    return { code, short: `${config.publicUrl}/l/${code}` };
  });
  router.add("DELETE", "/api/links/:code", (ctx) => {
    db.run("DELETE FROM links WHERE code = ? AND user_id = ?", ctx.params.code, ctx.user.id);
    return { deleted: true };
  });

  const clickLimit = rateLimiter(30, 60_000);
  const signupLimit = rateLimiter(3, 3600_000);
  router.add("GET", "/l/:code", (ctx) => {
    const link = db.get<{ url: string; code: string }>("SELECT url, code FROM links WHERE code = ?", ctx.params.code);
    if (!link) throw new HttpError(404, "Unknown link");
    try {
      clickLimit(ctx.ip);
      let referrer = "";
      try {
        referrer = new URL(String(ctx.req.headers.referer)).hostname;
      } catch {}
      db.run("INSERT INTO clicks (code, at, referrer) VALUES (?, ?, ?)", link.code, Date.now(), referrer);
    } catch {} // the visitor is redirected even when the click is not counted
    const target = new URL(link.url);
    target.searchParams.set("ref", link.code);
    ctx.redirect(target.href);
  }, { open: true });
  // A 1x1 image for the developer's thank-you page. It stores a count, nothing about the visitor.
  router.add("GET", "/s.gif", (ctx) => {
    const code = ctx.url.searchParams.get("ref") ?? "";
    try {
      signupLimit(`${ctx.ip}|${code}`);
      db.run("UPDATE links SET signups = signups + 1 WHERE code = ?", code);
    } catch {}
    ctx.res.writeHead(200, { "content-type": "image/gif", "cache-control": "no-store", "cross-origin-resource-policy": "cross-origin" });
    ctx.res.end(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"));
  }, { open: true });

  router.add("GET", "/api/plan", (ctx) => {
    const row = db.get<{ data: string; created_at: string }>("SELECT data, created_at FROM plans WHERE user_id = ? ORDER BY created_at DESC LIMIT 1", ctx.user.id);
    return row ? { ...JSON.parse(row.data), createdAt: row.created_at } : null;
  });
  router.add("POST", "/api/plan", async (ctx) => {
    inboxOnly(ctx.user.id);
    const run = latestProfile(ctx.user.id);
    if (!run) throw new HttpError(409, "Analyze your product first");
    const id = randomUUID();
    begin(id, ctx.user.id);
    try {
      billing.spend(ctx.user.id, "ai");
      const commits = await deps.fetchCommits(run.repo).catch(() => []);
      const plan = await weeklyPlan(deps.model, {
        product: `${run.profile!.name}: ${run.profile!.oneLiner}`,
        appUrl: run.appUrl,
        commits,
        ideas: ideas(ctx.user.id).filter((i) => i.status !== "done").slice(0, 8).map(({ title, mentions, kind }) => ({ title, mentions, kind })),
        links: links(ctx.user.id).slice(0, 8).map(({ label, clicks, week, signups, code }) => ({ label, url: `${config.publicUrl}/l/${code}`, clicks, clicksThisWeek: week ?? 0, signups })),
        posts: db.all("SELECT channel, status, substr(body, 1, 140) AS text FROM posts WHERE user_id = ? ORDER BY created_at DESC LIMIT 8", ctx.user.id),
        results: bestFormats(results(ctx.user.id)).slice(0, 6),
      }).catch((error) => {
        billing.refund(ctx.user.id, "ai");
        throw new HttpError(502, `Planning failed: ${error.message}`);
      });
      db.run("INSERT INTO plans (id, user_id, data, created_at) VALUES (?, ?, ?, ?)", id, ctx.user.id, JSON.stringify(plan), now());
      return { ...plan, createdAt: now() };
    } finally {
      active.delete(id);
    }
  });

  // ---- account -------------------------------------------------------------
  router.add("GET", "/api/config", (ctx) => ({
    signedIn: Boolean(auth.currentUser(ctx.req)),
    billing: Boolean(config.paddle),
    paddle: billing.publicConfig(),
    signIn: config.workos ? "workos" : "password",
    invite: Boolean(config.inviteCode),
    voice: Boolean(speak),
    youtube: Boolean(config.youtubeKey) || social.via("youtube") === "composio",
  }), { open: true });

  router.add("GET", "/api/me", (ctx) => {
    const plan = billing.planFor(ctx.user.id);
    return {
      user: ctx.user,
      plan: plan.id,
      inbox: plan.inbox,
      usage: Object.fromEntries((["analysis", "video", "slideshow", "post", "ai"] as const).map((kind) => [kind, {
        used: billing.used(ctx.user.id, kind),
        // A launch kit comes with a video, on top of the plan.
        limit: plan.limits[kind] + (kind === "video" && db.get("SELECT 1 FROM purchases WHERE user_id = ?", ctx.user.id) ? 1 : 0),
        period: plan.period,
      }])),
    };
  });

  router.add("GET", "/api/account/export", (ctx) => {
    const data = {
      user: ctx.user,
      // Through the same filter as the screen, so an export cannot unlock a preview.
      runs: userRuns(ctx.user.id).map((run) => present(ctx.user.id, run)),
      posts: db.all("SELECT * FROM posts WHERE user_id = ?", ctx.user.id),
      results: listResults(db, ctx.user.id, FORMATS),
      videoPosts: videoPosts(ctx.user.id),
      postIdeas: postIdeas(ctx.user.id),
      slideshows: db.all<SlideshowRow>("SELECT * FROM slideshows WHERE user_id = ?", ctx.user.id).map((row) => ({ id: row.id, createdAt: row.created_at, ...(JSON.parse(row.data) as Slideshow) })),
      slideshowPosts: showPosts(ctx.user.id),
      comments: db.all("SELECT * FROM comments WHERE user_id = ?", ctx.user.id),
      ideas: ideas(ctx.user.id),
      links: links(ctx.user.id),
    };
    ctx.res.writeHead(200, { "content-type": "application/json", "content-disposition": 'attachment; filename="my-launch-data.json"' });
    ctx.res.end(JSON.stringify(data, null, 2));
  });

  router.add("DELETE", "/api/account", async (ctx) => {
    if ([...active.values()].some((job) => job.userId === ctx.user.id)) throw new HttpError(409, "Wait for your current job to finish");
    if (db.get("SELECT 1 FROM subscriptions WHERE user_id = ? AND status IN ('active','trialing','past_due')", ctx.user.id)) {
      throw new HttpError(409, "Cancel your subscription first, from Manage billing");
    }
    const runs = db.all<{ id: string }>("SELECT id FROM runs WHERE user_id = ?", ctx.user.id);
    const videos = db.all<{ id: string }>("SELECT id FROM videos WHERE user_id = ?", ctx.user.id);
    const shows = db.all<{ id: string }>("SELECT id FROM slideshows WHERE user_id = ?", ctx.user.id);
    // Sign-ins held outside this database go first, while we still know their ids.
    for (const provider of PROVIDERS) await forget(connection(ctx.user.id, provider)?.composio);
    db.run("DELETE FROM users WHERE id = ?", ctx.user.id); // every other row cascades
    for (const run of runs) await rm(runDir(run.id), { recursive: true, force: true });
    for (const video of videos) await rm(videoDir(video.id), { recursive: true, force: true });
    for (const show of shows) await rm(showDir(show.id), { recursive: true, force: true });
    ctx.res.setHeader("set-cookie", "sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
    return { deleted: true };
  });

  auth.routes(router);
  billing.routes(router);

  const server = createServer({ router, publicDir: PUBLIC, publicUrl: config.publicUrl, currentUser: auth.currentUser, paddle: Boolean(config.paddle) });
  return { server, db, billing, publishDue, captions };
}
