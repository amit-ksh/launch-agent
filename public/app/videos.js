import { api, ask, button, chip, el, empty, field, head, link, sticker } from "./core.js";

export async function videos(ctx) {
  const [list, runs] = await Promise.all([api("/api/videos"), api("/api/runs")]);
  const usable = runs.filter((r) => r.status === "ready" || r.status === "done");
  if (list.some((v) => v.status === "rendering")) ctx.later(ctx.reload, 2000);

  const product = el("select", {}, usable.map((r) => el("option", { value: r.id, textContent: r.name ?? r.repo, selected: r.id === ctx.query.get("run") })));
  const format = el("select", {}, el("option", { value: "wide", textContent: "Landscape (YouTube, X)" }), el("option", { value: "tall", textContent: "Vertical (Shorts, Reels)" }));
  const voice = el("input", { type: "checkbox", disabled: !ctx.state.config.voice });
  const make = button("Make video", async () => {
    await api("/api/videos", { method: "POST", body: { runId: product.value, format: format.value, voice: voice.checked } });
    ctx.reload();
  }, "btn tang");

  const form = usable.length
    ? el("section", { className: "card mint" },
        el("h2", { textContent: "New demo video" }),
        el("p", { textContent: "Built from your screenshots and the claims you checked. Captions included." }),
        ctx.state.me.usage.video.limit === 0
          ? el("p", { className: "warn" }, "Videos come with the launch kit or Pro. ", link("See plans", "#/account", "btn small"))
          : null,
        el("div", { className: "formrow" }, field("Product", product), field("Shape", format), make),
        el("label", { className: "check" }, voice, ctx.state.config.voice ? "Add a voiceover" : "Voiceover needs a Deepgram key on the server"))
    : empty("camera", "Analyze a product first", "Videos are made from your screenshots and claims.", link("Start", "#/launch", "btn tang"));

  const cards = list.map((video) => {
    const run = runs.find((r) => r.id === video.run_id);
    const base = `/api/videos/${video.id}`;
    const remove = button("Delete", async () => {
      if (!(await ask({ title: "Delete this video?", yes: "Delete" }))) return;
      await api(base, { method: "DELETE" });
      ctx.reload();
    }, "btn ghost small");
    return el("article", { className: "card stack" },
      el("div", { className: "row between" }, el("h3", { textContent: run?.name ?? "Video" }), chip(video.format === "tall" ? "Vertical" : "Landscape", "sky")),
      video.status === "ready" ? el("video", { src: `${base}/video.mp4`, controls: true, preload: "metadata", playsInline: true }) : null,
      video.status === "rendering" ? el("div", { className: "progress-card" }, sticker("play"), el("p", { textContent: video.step })) : null,
      video.status === "failed" ? el("p", { className: "bad", textContent: video.error ?? "That did not work" }) : null,
      el("div", { className: "row" },
        video.status === "ready" ? [link("Download", `${base}/video.mp4?download`, "btn small"), link("Captions", `${base}/captions.srt`, "btn ghost small")] : null,
        video.status === "rendering" ? null : remove));
  });

  return [head("Videos", "A demo video without recording your screen."), form, cards.length ? el("div", { className: "grid" }, cards) : null];
}
