import { api, ask, button, chip, el, empty, external, field, head, link, sticker, toast } from "./core.js";

export async function videos(ctx) {
  const [list, runs, connections] = await Promise.all([api("/api/videos"), api("/api/runs"), api("/api/connections")]);
  const connected = (provider) => connections.some((c) => c.provider === provider && c.label);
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
    const share = (provider, name, fields, text) => button(`Publish to ${name}`, async () => {
      const answer = await ask({ title: `Publish to ${name}?`, text, fields, yes: "Publish" });
      if (!answer) return;
      toast("Uploading. This can take a minute or two");
      await api(`${base}/publish`, { method: "POST", body: { provider, ...answer } });
      toast(`Published to ${name}`);
      ctx.reload();
    }, "btn tang small");
    const about = [run?.name, run?.appUrl].filter(Boolean).join("\n");
    const publishers = [
      connected("youtube")
        ? share("youtube", "YouTube", [
            { name: "title", label: "Title", required: true, maxLength: 100, value: run?.name ? `${run.name}: a short demo` : "" },
            { name: "description", label: "Description", maxLength: 5000, value: run?.appUrl ?? "" },
            { name: "privacy", label: "Who can watch", value: "private", options: [["private", "Only me"], ["unlisted", "Anyone with the link"], ["public", "Everyone"]] },
          ], "YouTube may keep uploads private until it has checked the connecting app.")
        : null,
      connected("instagram")
        ? share("instagram", "Instagram", [{ name: "description", label: "Caption", maxLength: 2200, value: about }], "It is posted as a public Reel. Instagram needs a professional account.")
        : null,
      connected("tiktok")
        ? share("tiktok", "TikTok", [
            { name: "description", label: "Caption (used only when posting now)", maxLength: 2200, value: about },
            { name: "privacy", label: "How", value: "draft", options: [["draft", "As a draft in my TikTok inbox"], ["private", "Post now, visible only to me"]] },
          ], "As a draft, you finish it in the TikTok app and choose who sees it.")
        : null,
    ];
    return el("article", { className: "card stack" },
      el("div", { className: "row between" }, el("h3", { textContent: run?.name ?? "Video" }), chip(video.format === "tall" ? "Vertical" : "Landscape", "sky")),
      video.status === "ready" ? el("video", { src: `${base}/video.mp4`, controls: true, preload: "metadata", playsInline: true }) : null,
      video.status === "rendering" ? el("div", { className: "progress-card" }, sticker("play"), el("p", { textContent: video.step })) : null,
      video.status === "failed" ? el("p", { className: "bad", textContent: video.error ?? "That did not work" }) : null,
      el("div", { className: "row" },
        video.status === "ready" ? [link("Download", `${base}/video.mp4?download`, "btn small"), link("Captions", `${base}/captions.srt`, "btn ghost small")] : null,
        video.status === "ready" ? publishers : null,
        video.status === "rendering" ? null : remove),
      video.posts?.length ? el("div", { className: "row" }, video.posts.map((p) => external(`Open ${{ youtube: "YouTube", instagram: "Instagram", tiktok: "TikTok" }[p.provider]}`, p.url, "btn ghost small"))) : null);
  });

  return [head("Videos", "A demo video without recording your screen."), form, cards.length ? el("div", { className: "grid" }, cards) : null];
}
