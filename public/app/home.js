import { api, button, chip, copy, countUp, el, head, icon, link, toast } from "./core.js";

const DAY = 86_400_000;

/** The next seven days, with a dot for each post that is due */
function weekStrip(posts) {
  const today = new Date();
  return el("section", { className: "card week" }, Array.from({ length: 7 }, (_, i) => {
    const date = new Date(today.getTime() + i * DAY);
    const due = posts.filter((p) => p.status === "scheduled" && new Date(p.scheduled_at).toDateString() === date.toDateString());
    const label = `${date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}: ${due.length} post${due.length === 1 ? "" : "s"} scheduled`;
    return el("a", { href: "#/posts", className: i === 0 ? "day today" : "day", "aria-label": label },
      el("span", { textContent: i === 0 ? "Today" : date.toLocaleDateString(undefined, { weekday: "short" }) }),
      el("b", { textContent: date.getDate() }),
      el("span", { className: "dots" }, due.slice(0, 4).map(() => el("i"))));
  }));
}

/** A ring that fills to show how much of the setup is done */
function ring(done, total, animate) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 80 80");
  svg.setAttribute("aria-hidden", "true");
  const circle = (className) => {
    const c = document.createElementNS(NS, "circle");
    for (const [key, value] of Object.entries({ cx: 40, cy: 40, r: 34, class: className, pathLength: 100 })) c.setAttribute(key, value);
    return c;
  };
  const value = circle("value");
  const percent = Math.round((done / total) * 100);
  if (animate) {
    value.style.strokeDashoffset = 100;
    setTimeout(() => (value.style.strokeDashoffset = 100 - percent), 250);
  } else value.style.strokeDashoffset = 100 - percent;
  svg.append(circle("track"), value);
  return el("div", { className: "ring", role: "img", "aria-label": `${done} of ${total} steps done` }, svg, el("b", { textContent: `${done}/${total}` }));
}

/** Shown while the plan is being written, which takes a little while */
function thinking() {
  const lines = ["Reading your latest commits", "Looking at replies and clicks", "Choosing three things to do"];
  return el("div", { className: "thinking", role: "status" }, lines.map((text, i) => {
    const row = el("div", { className: "think" }, icon("spark"), el("span", { textContent: `${text}…` }), el("i"));
    row.style.setProperty("--i", i);
    return row;
  }));
}

export async function home(ctx) {
  const [runs, posts, comments, videos, links, plan] = await Promise.all(
    ["/api/runs", "/api/posts", "/api/comments", "/api/videos", "/api/links", "/api/plan"].map((path) => api(path)),
  );
  const published = posts.filter((p) => p.status === "published").length;
  const waiting = comments.filter((c) => c.reply_status === "open").length;
  const clicks = links.reduce((sum, l) => sum + l.clicks, 0);

  const steps = [
    ["Analyze your product", runs.some((r) => r.status === "ready" || r.status === "done"), "#/launch", "rocket", "Paste your repo and live link to get a page review."],
    ["Write your launch kit", runs.some((r) => r.hasKit), "#/launch", "spark", "Check the claims, then get drafts that point to your code."],
    ["Make a demo video", videos.some((v) => v.status === "ready"), "#/videos", "video", "A short captioned video from your own screens."],
    ["Publish your first post", published > 0, "#/posts", "send", "Approve a draft and send it, or post it yourself."],
    ["Add a tracked link", links.length > 0, "#/links", "link", "See which post actually brings people."],
    ["Bring in replies", comments.length > 0, "#/inbox", "inbox", "Sort feedback and turn requests into ideas."],
  ];
  const done = steps.filter(([, ok]) => ok).length;
  const next = steps.find(([, ok]) => !ok);

  const stat = (value, label, href, glyph) => el("a", { className: "stat glow", href },
    el("span", { className: "badge" }, icon(glyph)),
    countUp(el("b"), value, ctx.fresh),
    el("span", { textContent: label }),
    icon("arrow", "ic go"));
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  const actions = (plan?.actions ?? []).map((action, i) => {
    const card = el("div", { className: "action" },
      el("span", { className: "num", textContent: i + 1 }),
      el("div", { className: "stack" },
        el("div", { className: "row between" }, el("h3", { textContent: action.title }), chip(action.channel, "butter")),
        el("p", { className: "muted", textContent: action.why }),
        el("p", { textContent: action.draft }),
        el("div", { className: "row" },
          ["X", "LinkedIn", "Reddit", "Indie Hackers"].includes(action.channel)
            ? button("Save as draft", async () => {
                await api("/api/posts", { method: "POST", body: { channel: action.channel, title: action.title, body: action.draft } });
                toast("Saved to Posts");
              }, "btn small")
            : null,
          button("Copy", () => copy(action.draft), "btn ghost small"))));
    card.style.setProperty("--i", i);
    return card;
  });

  const list = el("div", { className: "stack" }, actions.length ? actions
    : el("div", { className: "blank" }, icon("spark"), el("p", { textContent: "Press the button and you get three things to do, based on your commits, replies and clicks." })));

  return [
    head(`${greeting}, ${ctx.state.me.user.name}`, "Ship, show, listen. Here is where you are."),
    next
      ? el("a", { className: "nextup glow", href: next[2] },
          el("span", { className: "badge" }, icon(next[3])),
          el("span", {}, el("small", { textContent: "Next step" }), el("b", { textContent: next[0] }), el("span", { textContent: next[4] })),
          el("span", { className: "go" }, icon("arrow")))
      : null,
    el("div", { className: "stats" },
      stat(runs.length, "analyses", "#/launch", "rocket"),
      stat(published, "posts published", "#/posts", "send"),
      stat(waiting, "replies to answer", "#/inbox", "reply"),
      stat(clicks, "link clicks", "#/links", "chart")),
    weekStrip(posts),
    el("div", { className: "two" },
      el("section", { className: "card" },
        el("div", { className: "row between" },
          el("div", {}, el("h2", { textContent: "This week" }), el("p", { className: "muted", textContent: plan ? plan.summary : "Three actions based on your commits, feedback and clicks." })),
          button(plan ? "Plan again" : "Plan my week", async () => {
            list.replaceChildren(thinking());
            try {
              await api("/api/plan", { method: "POST" });
            } finally {
              ctx.reload();
            }
          }, "btn tang")),
        list),
      el("section", { className: "card" },
        el("div", { className: "row between start" },
          el("div", {}, el("h2", { textContent: "Getting started" }), el("p", { className: "muted", textContent: done === steps.length ? "All set. Keep shipping." : `${steps.length - done} to go` })),
          ring(done, steps.length, ctx.fresh)),
        el("ul", { className: "checklist" }, steps.map(([label, ok, href, glyph], i) => {
          const row = el("li", {}, el("a", { href, className: ok ? "done" : "" }, el("i", {}, icon(ok ? "check" : glyph)), el("span", { textContent: label }), icon("right", "ic go")));
          row.style.setProperty("--i", i);
          return row;
        })))),
  ];
}
