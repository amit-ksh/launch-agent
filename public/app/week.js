import { api, ask, button, chip, el, empty, external, head, link, sticker, toast } from "./core.js";

const FORMATS = { pov: "POV", finger: "Put a finger down", question: "Question", take: "Hot take", relatable: "Relatable", steps: "Step by step", remix: "Your example" };
const TONES = ["butter", "pink", "sky", "mint", "tang", "butter", "pink"];
const dayName = (ms) => new Date(ms).toLocaleDateString(undefined, { weekday: "short" });
const dayDate = (ms) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const time = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
let at = "09:00";

/** The next seven days at the chosen time, starting tomorrow */
function days(clock) {
  const [h, m] = clock.split(":").map(Number);
  const today = new Date();
  return Array.from({ length: 7 }, (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + i + 1, h, m).getTime());
}

export async function week(ctx) {
  const [runs, items, connections] = await Promise.all(["/api/runs", "/api/week", "/api/connections"].map((path) => api(path)));
  const usable = runs.filter((r) => r.status === "ready" || r.status === "done");
  const title = head("Your week", "Seven drafts, one tap each. Nothing goes out until you approve it.");
  if (!usable.length) return [title, empty("calendar", "Analyze a product first", "The week is written from your checked claims and screenshots.", link("Start", "#/launch", "btn tang"))];
  if (items.some((i) => i.busy)) ctx.later(ctx.reload, 1500);
  const connected = (provider) => connections.some((c) => c.provider === provider && c.label);

  const product = el("select", { "aria-label": "Product" }, usable.map((r) => el("option", { value: r.id, textContent: r.name ?? r.repo })));
  const clock = el("input", { type: "time", value: at, "aria-label": "Posting time", onchange: () => (at = clock.value || "09:00") });
  const fill = button("Fill my week", async () => {
    toast("Writing seven drafts. This takes a minute or two");
    const { added } = await api("/api/week", { method: "POST", body: { runId: product.value, times: days(clock.value || "09:00") } });
    toast(`${added} drafts ready`);
    ctx.reload();
  }, "btn tang");
  const bar = el("section", { className: "weekbar" }, product, clock, fill);

  const act = async (item, action, body) => {
    await api(`/api/week/${item.id}/${action}`, { method: "POST", body });
    ctx.reload();
  };

  const approve = async (item) => {
    if (item.kind === "post") return act(item, "approve", {});
    const places = [["", "I will download and post it"]];
    if (connected("instagram")) places.unshift(["instagram", "Instagram, at the set time"]);
    if (connected("tiktok")) places.unshift(["tiktok", "TikTok drafts, at the set time"]);
    if (places.length === 1) return act(item, "approve", { to: "" });
    const answer = await ask({ title: "Approve these slides?", text: `Set for ${dayName(item.at)} ${dayDate(item.at)} at ${time(item.at)}.`, yes: "Approve", fields: [{ name: "to", label: "Where", options: places, value: places[0][0] }] });
    if (answer) await act(item, "approve", { to: answer.to });
  };

  const edit = async (item) => {
    const fields = item.kind === "post"
      ? [...(item.data.channel === "Reddit" ? [{ name: "title", label: "Title", value: item.data.title, maxLength: 300 }] : []), { name: "text", label: "Text", multiline: true, value: item.data.text, maxLength: 3000 }]
      : [...item.data.slides.map((slide, i) => ({ name: `s${i}`, label: i ? `Slide ${i + 1}` : "Slide 1: the hook", value: slide.text, maxLength: 160 })), { name: "caption", label: "Caption", multiline: true, value: item.data.caption, maxLength: 2200 }];
    const answer = await ask({ title: "Edit the draft", fields, yes: "Save" });
    if (!answer) return;
    const body = item.kind === "post" ? { title: answer.title, text: answer.text } : { slides: item.data.slides.map((_, i) => answer[`s${i}`]), caption: answer.caption };
    await api(`/api/week/${item.id}`, { method: "PATCH", body });
    ctx.reload();
  };

  const card = (item, i) => {
    const post = item.kind === "post";
    const words = post ? item.data.text : item.data.slides[0].text;
    const state = item.status === "waiting" ? null : item.status === "skipped" ? chip("Skipped", "plain") : chip(item.outcome ?? "Approved", item.problem ? "tang" : "mint");
    return el("article", { className: `daycard ${item.status}` },
      el("header", {}, el("b", { textContent: dayName(item.at) }), el("span", { textContent: `${dayDate(item.at)} · ${time(item.at)}` })),
      el("div", { className: `cover ${post ? "text" : TONES[i % TONES.length]}` }, el("p", { textContent: words.length > 110 ? `${words.slice(0, 109)}…` : words })),
      el("div", { className: "row" }, chip(post ? item.data.channel : (FORMATS[item.data.format] ?? "Slides"), "sky"), post ? null : el("small", { className: "muted", textContent: `${item.data.slides.length} slides` })),
      item.data.warnings?.map((w) => el("p", { className: "warn", textContent: w })),
      state,
      item.problem ? el("p", { className: "bad", textContent: item.problem }) : null,
      el("div", { className: "row" },
        item.status === "waiting" ? [button("Approve", () => approve(item), "btn tang small"), button("Edit", () => edit(item), "btn ghost small"), button("Skip", () => act(item, "skip", {}), "btn ghost small")] : null,
        item.status === "skipped" || (item.status === "approved" && !item.done) ? button("Undo", () => act(item, "undo", {}), "btn ghost small") : null,
        item.status === "approved" && !post ? link("Open slides", "#/slides", "btn ghost small") : null,
        item.url ? external("View post", item.url, "btn ghost small") : null));
  };

  const waiting = items.filter((i) => i.status === "waiting");
  return [
    title,
    bar,
    items.length
      ? [
          el("div", { className: "weekhead" },
            el("p", { className: "muted", textContent: waiting.length ? `${waiting.length} to decide` : "All decided" }),
            waiting.length > 1 ? button("Approve all", async () => {
              if (!(await ask({ title: `Approve all ${waiting.length}?`, text: "Text posts are scheduled and slides are made. Slides are not sent anywhere on their own this way.", yes: "Approve all" }))) return;
              try {
                for (const item of waiting) await api(`/api/week/${item.id}/approve`, { method: "POST", body: { to: "" } });
              } finally {
                ctx.reload();
              }
            }, "btn ghost small") : null),
          el("div", { className: "weekgrid" }, items.map(card)),
          el("p", { className: "muted fine", textContent: "If the server is asleep at the set time, the post waits for you instead of going out late." }),
        ]
      : empty("calendar", "Nothing planned yet", "Press Fill my week to get five slideshows and two posts.", sticker("rocket")),
  ];
}
