import { api, ask, button, chip, copy, el, empty, external, field, head, link, sticker, toast } from "./core.js";

const FORMATS = { pov: ["POV", "butter"], finger: ["Put a finger down", "pink"], question: ["Question", "sky"], take: ["Hot take", "tang"], relatable: ["Relatable", "mint"], steps: ["Step by step", "sky"], remix: ["Your example", "butter"] };
const LOOKS = [["bright", "Bright"], ["paper", "Paper"], ["night", "Night"]];
const MIN = 3;
const MAX = 8;
const badge = (format) => chip(...(FORMATS[format] ?? [format]));

/** Every picture of the product that a slide can show */
const picturesOf = (run) => [
  ...run.screenshots.map((name) => ({ name, label: name.startsWith("phone") ? "Phone screenshot" : "Computer screenshot" })),
  ...(run.pictures ?? []).map((picture) => ({ ...picture, added: true })),
];
const pictureUrl = (run, name) => `/api/runs/${run.id}/image/${name}`;

export async function slides(ctx) {
  return ctx.id ? editor(ctx) : overview(ctx);
}

/** Shrinks a chosen picture to what a slide needs. Drawing it again also drops hidden details such as location. */
async function shrink(file) {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("That picture could not be read");
  });
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = el("canvas", { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  const paint = canvas.getContext("2d");
  paint.fillStyle = "#fff";
  paint.fillRect(0, 0, canvas.width, canvas.height);
  paint.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.88).split(",")[1];
}

function pictureStrip(ctx, run) {
  const file = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp", hidden: true });
  file.onchange = async () => {
    const [chosen] = file.files;
    file.value = "";
    if (!chosen) return;
    try {
      const data = await shrink(chosen);
      const answer = await ask({ title: "What does it show?", text: "This is how ideas know when to use it.", fields: [{ name: "label", label: "For example: the weekly report", required: true, maxLength: 80 }], yes: "Add picture" });
      if (!answer) return;
      await api(`/api/runs/${run.id}/pictures`, { method: "POST", body: { label: answer.label, data } });
      toast("Picture added");
      ctx.reload();
    } catch (error) {
      toast(error.message, true);
    }
  };
  return el("div", { className: "stack" },
    el("div", { className: "row between" },
      el("div", {}, el("h3", { textContent: "Your pictures" }), el("p", { className: "muted", textContent: "Slides show these. Add a screen for each feature you want to talk about." })),
      el("div", {}, file, button("Add a picture", async () => file.click(), "btn ghost small"))),
    el("div", { className: "strip" }, picturesOf(run).map((picture) =>
      el("figure", { className: "picture" },
        el("img", { src: pictureUrl(run, picture.name), alt: picture.label, loading: "lazy" }),
        el("figcaption", { textContent: picture.label }),
        picture.added
          ? button("Remove", async () => {
              if (!(await ask({ title: "Remove this picture?", text: "Slideshows you already made keep it.", yes: "Remove" }))) return;
              await api(`/api/runs/${run.id}/pictures/${picture.name}`, { method: "DELETE" });
              ctx.reload();
            }, "btn ghost small")
          : null))));
}

async function overview(ctx) {
  const [runs, ideas, shows, connections] = await Promise.all(["/api/runs", "/api/post-ideas", "/api/slideshows", "/api/connections"].map((path) => api(path)));
  const usable = runs.filter((r) => r.status === "ready" || r.status === "done");
  const title = head("Slides", "Swipeable posts for TikTok and Instagram, made from your real screens.");
  if (!usable.length) return [title, empty("camera", "Analyze a product first", "Slides are made from your screenshots and checked claims.", link("Start", "#/launch", "btn tang"))];
  if (shows.some((s) => s.status === "rendering")) ctx.later(ctx.reload, 1500);

  const chosen = usable.find((r) => r.id === ctx.query.get("run")) ?? usable[0];
  const run = await api(`/api/runs/${chosen.id}`);
  const product = el("select", { onchange: () => (location.hash = `#/slides?run=${product.value}`) }, usable.map((r) => el("option", { value: r.id, textContent: r.name ?? r.repo, selected: r.id === chosen.id })));
  const note = el("input", { maxLength: 500, placeholder: "Optional: something to push, or to avoid" });
  const mine = ideas.filter((idea) => idea.runId === run.id);

  const like = el("textarea", { rows: 4, maxLength: 2000, placeholder: "Paste the words of a post you liked, one slide per line" });
  const remake = el("details", { className: "remake" },
    el("summary", { textContent: "Or remake a post you liked" }),
    el("div", { className: "stack" },
      el("p", { className: "muted", textContent: "You get the same shape with your own claims. Its sentences are not copied." }),
      like,
      el("div", { className: "row" }, button("Remake it", async () => {
        if (!like.value.trim()) return toast("Paste the post first", true);
        toast("Remaking it with your product");
        const { added } = await api("/api/post-ideas", { method: "POST", body: { runId: run.id, note: note.value, like: like.value } });
        toast(`${added} version${added === 1 ? "" : "s"} added`);
        ctx.reload();
      }, "btn small"))));
  const form = el("section", { className: "card pink stack" },
    el("h2", { textContent: "Get post ideas" }),
    el("p", { textContent: "Five ideas in formats people already swipe through. You edit the words before anything is made." }),
    el("div", { className: "formrow" }, field("Product", product), field("Note", note), button(mine.length ? "Get more ideas" : "Get ideas", async (node) => {
      toast("Writing five ideas. This takes about a minute");
      node.setAttribute("aria-label", "Writing ideas");
      const { added } = await api("/api/post-ideas", { method: "POST", body: { runId: run.id, note: note.value } });
      toast(`${added} idea${added === 1 ? "" : "s"} added`);
      ctx.reload();
    }, "btn tang")),
    remake);

  const cards = mine.map((idea) => el("article", { className: "card stack idea-card" },
    el("div", { className: "row between" }, badge(idea.format), el("span", { className: "count", textContent: `${idea.slides.length} slides` })),
    el("h3", { textContent: idea.slides[0].text }),
    el("ol", { className: "outline", start: 2 }, idea.slides.slice(1).map((slide) => el("li", { textContent: slide.text }))),
    el("p", { className: "muted", textContent: idea.why }),
    el("div", { className: "row" },
      link("Edit and make", `#/slides/${idea.id}`, "btn tang small"),
      button("Delete", async () => {
        await api(`/api/post-ideas/${idea.id}`, { method: "DELETE" });
        ctx.reload();
      }, "btn ghost small"))));

  const own = shows.filter((show) => show.runId === run.id);
  const made = own.length ? [el("h2", { className: "section", textContent: "Your slideshows" }), own.map((show) => showCard(ctx, show, connections))] : [];
  const waiting = mine.length
    ? [el("h2", { className: "section", textContent: "Ideas" }), el("div", { className: "grid wide" }, cards)]
    : [empty("bulb", "No ideas yet", "Press Get ideas and pick the one that sounds like you.")];
  // Whatever was made last comes first
  const newIdeas = mine.length > 0 && own.length > 0 && mine[0].createdAt > own[0].createdAt;
  return [title, form, el("section", { className: "card" }, pictureStrip(ctx, run)), newIdeas ? [waiting, made] : [made, waiting]];
}

function showCard(ctx, show, connections) {
  const base = `/api/slideshows/${show.id}`;
  const instagram = connections.find((c) => c.provider === "instagram");
  const tiktok = connections.find((c) => c.provider === "tiktok");
  const ready = show.status === "ready";
  const remove = button("Delete", async () => {
    if (!(await ask({ title: "Delete these slides?", text: "Posts you already published stay up.", yes: "Delete" }))) return;
    await api(base, { method: "DELETE" });
    ctx.reload();
  }, "btn ghost small");
  const publish = button("Publish to Instagram", async () => {
    const answer = await ask({
      title: "Publish to Instagram?", yes: "Publish",
      text: `This is posted publicly as a carousel of ${show.slides.length} slides${instagram.label ? ` on ${instagram.label}` : ""}, with this caption:\n\n${show.caption}`,
    });
    if (!answer) return;
    toast("Uploading. This can take a minute or two");
    await api(`${base}/publish`, { method: "POST", body: { caption: show.caption } });
    toast("Published to Instagram");
    ctx.reload();
  }, "btn tang small");

  const sendTiktok = button("Send to TikTok", async () => {
    const answer = await ask({
      title: "Send to TikTok?", yes: "Send",
      text: `The ${show.slides.length} slides go up as a short video. As a draft, you open TikTok, add a sound and post it yourself.`,
      fields: [{ name: "mode", label: "How", value: "draft", options: [["draft", "As a draft in my TikTok inbox"], ["private", "Post now, visible only to me"]] }],
    });
    if (!answer) return;
    toast("Uploading. This can take a minute or two");
    await api(`${base}/publish`, { method: "POST", body: { provider: "tiktok", caption: show.caption, mode: answer.mode } });
    toast(answer.mode === "draft" ? "Sent. Open TikTok to finish it" : "Posted to TikTok, visible only to you");
    ctx.reload();
  }, "btn tang small");

  return el("article", { className: "card stack" },
    el("div", { className: "row between" }, badge(show.format), el("span", { className: "count", textContent: new Date(show.createdAt).toLocaleDateString() })),
    ready ? el("div", { className: "strip slides", tabIndex: 0, role: "group", "aria-label": "Slides, scroll sideways" }, show.slides.map((slide, i) => el("img", { src: `${base}/slide/tall-${i + 1}.jpg`, alt: `Slide ${i + 1}: ${slide.text}`, loading: "lazy" }))) : null,
    show.status === "rendering" ? el("div", { className: "progress-card" }, sticker("camera"), el("p", { textContent: show.step })) : null,
    show.status === "failed" ? el("p", { className: "bad", textContent: show.error ?? "That did not work" }) : null,
    show.warnings.map((w) => el("p", { className: "warn", textContent: w })),
    ready ? el("p", { className: "caption", textContent: show.caption }) : null,
    el("div", { className: "row" },
      ready ? [
        link("Download for TikTok", `${base}/slides.zip?size=tall`, "btn small"),
        link("Download for Instagram", `${base}/slides.zip?size=feed`, "btn small"),
        button("Copy caption", () => copy(show.caption), "btn ghost small"),
        instagram?.label ? publish : null,
        tiktok?.label ? sendTiktok : null,
      ] : null,
      show.status === "rendering" ? null : remove),
    ready ? el("p", { className: "muted", textContent: "On TikTok, choose the slides as photos and add a sound there. Read every slide before you post it." }) : null,
    show.posts.length ? el("div", { className: "row" }, show.posts.map((post) => external(post.provider === "tiktok" ? "Open TikTok" : "Open Instagram", post.url, "btn ghost small"))) : null);
}

async function editor(ctx) {
  const idea = (await api("/api/post-ideas")).find((item) => item.id === ctx.id);
  if (!idea) return [head("Slides"), empty("search", "That idea is gone", "It may have been deleted.", link("All ideas", "#/slides", "btn tang"))];
  const run = await api(`/api/runs/${idea.runId}`);
  const claims = new Map(run.profile.claims.map((claim) => [claim.id, claim]));
  const shots = picturesOf(run);
  const back = `#/slides?run=${run.id}`;

  const rows = el("div", { className: "stack" });
  let items = [];
  const number = () => items.forEach((item, i) => {
    item.title.textContent = i === 0 ? "Slide 1: the hook" : `Slide ${i + 1}`;
    item.remove.disabled = items.length <= MIN;
    add.disabled = items.length >= MAX;
  });
  const addSlide = (slide) => {
    const text = el("textarea", { value: slide.text, maxLength: 160, "aria-label": "Words on the slide" });
    const picture = el("select", {}, el("option", { value: "", textContent: "Words only" }), shots.map((shot) => el("option", { value: shot.name, textContent: shot.label, selected: shot.name === slide.picture })));
    const preview = el("img", { alt: "" });
    const showPreview = () => {
      preview.hidden = !picture.value;
      if (picture.value) preview.src = pictureUrl(run, picture.value);
    };
    picture.onchange = showPreview;
    showPreview();
    const item = { slide, text, picture, title: el("h3"), remove: null, node: null };
    item.remove = button("Remove", async () => {
      items = items.filter((other) => other !== item);
      item.node.remove();
      number();
    }, "btn ghost small");
    const sources = slide.claimIds.map((id) => claims.get(id)).filter(Boolean);
    item.node = el("section", { className: "card slide-row" },
      el("div", { className: "stack" },
        el("div", { className: "row between" }, item.title, item.remove),
        text,
        field("Picture", picture),
        sources.length ? el("p", { className: "sources" }, "Based on ", sources.map((claim, i) => [i ? ", " : "", el("a", { href: claim.link, target: "_blank", rel: "noopener noreferrer", title: claim.quote, textContent: claim.text })])) : null),
      preview);
    items.push(item);
    rows.append(item.node);
  };
  const add = button("Add a slide", async () => {
    addSlide({ text: "", claimIds: [], picture: "" });
    number();
    items.at(-1).text.focus();
  }, "btn ghost");
  idea.slides.forEach(addSlide);
  number();

  const caption = el("textarea", { className: "caption-box", value: idea.caption, maxLength: 2200 });
  const look = el("select", {}, LOOKS.map(([value, label]) => el("option", { value, textContent: label })));
  const make = button("Make slideshow", async () => {
    const blank = items.find((item) => !item.text.value.trim());
    if (blank) {
      blank.text.focus();
      throw new Error("Write something on every slide, or remove the empty one");
    }
    await api("/api/slideshows", { method: "POST", body: {
      ideaId: idea.id, look: look.value, caption: caption.value,
      slides: items.map((item) => ({ text: item.text.value, picture: item.picture.value, claimIds: item.slide.claimIds })),
    } });
    toast("Making your slides");
    location.hash = back;
  }, "btn tang");

  return [
    head("Edit the slides", idea.why, link("All ideas", back)),
    idea.warnings.map((w) => el("p", { className: "warn", textContent: w })),
    rows,
    el("div", { className: "row spaced" }, add),
    el("section", { className: "card mint stack" },
      field("Caption and hashtags", caption),
      el("div", { className: "formrow" }, field("Look", look), make)),
  ];
}
