import { api, ask, button, chip, el, empty, external, field, head, link, toast, working } from "./core.js";

/** Upload a screen recording and get it back with a hook and captions */
function recording(ctx, usable) {
  const product = el("select", {}, usable.map((r) => el("option", { value: r.id, textContent: r.name ?? r.repo })));
  const file = el("input", { type: "file", accept: "video/mp4,video/quicktime,video/webm" });
  const hook = el("input", { maxLength: 70, placeholder: "For example: Stop guessing where your time went" });
  const voice = el("input", { type: "checkbox", disabled: !ctx.state.config.voice });
  const send = button("Make demo from recording", async () => {
    const [chosen] = file.files;
    if (!chosen) return toast("Choose a recording first", true);
    if (chosen.size > 80_000_000) return toast("Keep it under 80 MB. A minute is plenty", true);
    toast("Uploading your recording");
    const query = new URLSearchParams({ runId: product.value, hook: hook.value, voice: voice.checked ? "1" : "0" });
    const res = await fetch(`/api/recordings?${query}`, { method: "POST", headers: { "content-type": chosen.type || "application/octet-stream" }, body: chosen });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "The upload did not work");
    ctx.reload();
  }, "btn tang");
  return el("section", { className: "card stack" },
    el("h2", { textContent: "Use a screen recording" }),
    el("p", { textContent: "Record your app, up to a minute. It comes back vertical, with your hook on top and your checked claims as captions." }),
    el("div", { className: "formrow" }, field("Product", product), field("Recording (MP4, MOV or WebM)", file)),
    field("Hook", hook),
    el("div", { className: "row between" }, el("label", { className: "check" }, voice, ctx.state.config.voice ? "Add a voiceover" : "Voiceover needs a Deepgram key on the server"), send));
}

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
      el("div", { className: "row between" }, el("h3", { textContent: run?.name ?? "Video" }), chip({ tall: "Vertical", demo: "Screen demo" }[video.format] ?? "Landscape", "sky")),
      video.status === "ready" ? el("video", { src: `${base}/video.mp4`, controls: true, preload: "metadata", playsInline: true }) : null,
      video.status === "rendering" ? working(video.step.replace(/\s*\d+%$/, ""), "About a minute", /\d+%$/.test(video.step) ? { percent: Number(video.step.match(/(\d+)%$/)[1]) } : {}) : null,
      video.status === "failed" ? el("p", { className: "bad", textContent: video.error ?? "That did not work" }) : null,
      el("div", { className: "row" },
        video.status === "ready" ? [link("Download", `${base}/video.mp4?download`, "btn small"), link("Captions", `${base}/captions.srt`, "btn ghost small")] : null,
        video.status === "ready" ? publishers : null,
        video.status === "rendering" ? null : remove),
      video.posts?.length ? el("div", { className: "row" }, video.posts.map((p) => external(`Open ${{ youtube: "YouTube", instagram: "Instagram", tiktok: "TikTok" }[p.provider]}`, p.url, "btn ghost small"))) : null);
  });

  return [head("Videos", "A demo from your screenshots, or from a recording of your app."), form, usable.length ? recording(ctx, usable) : null, cards.length ? el("div", { className: "grid" }, cards) : null];
}
