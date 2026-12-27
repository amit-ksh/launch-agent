import { api, appIcon, appIn, ask, button, chip, copy, el, empty, external, field, head, icon, tabs, toast, when } from "./core.js";

const CHANNELS = { X: 280, LinkedIn: 3000, Reddit: 10000, "Indie Hackers": 10000 };
const xLength = (text) => [...text.replace(/https?:\/\/\S+/g, "x".repeat(23))].length;
const measure = (channel, text) => (channel === "X" ? xLength(text) : [...text].length);
const localInput = (date) => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const view = { filter: "open", month: new Date(), day: null };

function composer(ctx) {
  const channel = el("select", {}, Object.keys(CHANNELS).map((c) => el("option", { value: c, textContent: c })));
  const title = el("input", { maxLength: 300, placeholder: "Title" });
  const titleField = field("Title", title);
  const body = el("textarea", { rows: 4, placeholder: "What did you ship?" });
  const count = el("span", { className: "count" });
  const mark = el("span", { className: "pick" });
  const update = () => {
    mark.replaceChildren(appIcon(appIn(channel.value)));
    const length = measure(channel.value, body.value);
    count.textContent = `${length} / ${CHANNELS[channel.value]}`;
    count.classList.toggle("over", length > CHANNELS[channel.value]);
    titleField.hidden = channel.value === "X" || channel.value === "LinkedIn";
  };
  channel.onchange = body.oninput = update;
  update();
  return el("section", { className: "card stack" },
    el("h2", { textContent: "Write a post" }),
    field("Channel", el("span", { className: "picker" }, mark, channel)), titleField, field("Text", body),
    el("div", { className: "row between" }, count, button("Save draft", async () => {
      await api("/api/posts", { method: "POST", body: { channel: channel.value, title: title.value, body: body.value } });
      toast("Saved");
      ctx.reload();
    }, "btn tang")));
}

function calendar(ctx, posts) {
  const year = view.month.getFullYear();
  const month = view.month.getMonth();
  const start = new Date(year, month, 1 - ((new Date(year, month, 1).getDay() + 6) % 7));
  const cells = [];
  // Only the weeks this month touches: 4 to 6 rows
  const weeks = Math.ceil((((new Date(year, month, 1).getDay() + 6) % 7) + new Date(year, month + 1, 0).getDate()) / 7);
  for (let i = 0; i < weeks * 7; i++) {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const key = date.toDateString();
    const items = posts.filter((p) => (p.scheduled_at || p.published_at) && new Date(p.published_at ?? p.scheduled_at).toDateString() === key);
    cells.push(el("button", {
      type: "button",
      className: [date.getMonth() === month ? "" : "other", key === new Date().toDateString() ? "today" : "", key === view.day ? "picked" : ""].join(" "),
      "aria-label": `${date.toDateString()}, ${items.length} posts`,
      onclick: () => ((view.day = view.day === key ? null : key), ctx.reload()),
    }, String(date.getDate()), items.slice(0, 3).map((p) => el("em", { className: p.status, title: p.channel }, appIcon(appIn(p.channel))))));
  }
  const shift = (by) => () => ((view.month = new Date(year, month + by, 1)), ctx.reload());
  return el("section", { className: "card" },
    el("div", { className: "row between" },
      el("h2", { textContent: view.month.toLocaleDateString(undefined, { month: "long", year: "numeric" }) }),
      el("div", { className: "row" },
        el("button", { type: "button", className: "btn ghost small square", "aria-label": "Previous month", onclick: shift(-1) }, icon("left")),
        el("button", { type: "button", className: "btn ghost small square", "aria-label": "Next month", onclick: shift(1) }, icon("right")))),
    el("div", { className: "cal" }, ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => el("span", { textContent: d })), cells));
}

/** Long posts are folded, with a button to open them */
function bodyText(text) {
  const long = text.length > 320 || text.split("\n").length > 4;
  const body = el("p", { className: long ? "body clamp" : "body", textContent: text });
  if (!long) return [body];
  const more = el("button", { type: "button", className: "more", textContent: "Show all", "aria-expanded": "false" });
  more.onclick = () => {
    const folded = body.classList.toggle("clamp");
    more.textContent = folded ? "Show all" : "Show less";
    more.setAttribute("aria-expanded", String(!folded));
  };
  return [body, more];
}

function card(ctx, post) {
  const act = (path, body) => api(`/api/posts/${post.id}/${path}`, { method: "POST", body }).then(ctx.reload);
  const sent = post.status === "published";
  const due = post.status === "scheduled" && post.scheduled_at <= Date.now() && !post.auto;
  const ready = ["approved", "scheduled", "failed"].includes(post.status);

  const schedule = button(post.status === "scheduled" ? "Change time" : "Approve for later", async () => {
    const tomorrow = view.day ? new Date(view.day) : new Date(Date.now() + 86400000);
    tomorrow.setHours(9, 0, 0, 0);
    const answer = await ask({
      title: "When should it go out?",
      text: post.auto ? "It is sent for you at this time. If the app is not running then and is over an hour late, it waits for you instead." : "You will see it here as due, ready to post.",
      fields: [{ name: "at", label: "Date and time", type: "datetime-local", required: true, value: localInput(tomorrow), min: localInput(new Date()) }],
      yes: "Approve",
    });
    if (answer) await act("approve", { scheduledAt: new Date(answer.at).getTime() });
  }, "btn ghost small");

  const edit = button("Edit", async (node) => {
    const holder = node.closest(".post");
    const area = el("textarea", { value: post.body, rows: 6, "aria-label": "Post text" });
    const counter = el("span", { className: "count" });
    const title = post.channel === "Reddit" || post.channel === "Indie Hackers" ? el("input", { value: post.title, maxLength: 300, placeholder: "Title", "aria-label": "Title" }) : null;
    const update = () => {
      const length = measure(post.channel, area.value);
      counter.textContent = `${length} / ${CHANNELS[post.channel]}`;
      counter.classList.toggle("over", length > CHANNELS[post.channel]);
    };
    area.oninput = update;
    update();
    holder.querySelector(".more")?.remove();
    holder.querySelector(".body").replaceWith(el("div", { className: "stack body" }, title, area, el("div", { className: "row between" }, counter,
      el("div", { className: "row" },
        el("button", { type: "button", className: "btn ghost small", textContent: "Cancel", onclick: ctx.reload }),
        button("Save", async () => {
          await api(`/api/posts/${post.id}`, { method: "PATCH", body: title ? { body: area.value, title: title.value } : { body: area.value } });
          ctx.reload();
        }, "btn small")))));
    area.focus();
  }, "btn ghost small");

  const actions = [];
  if (!sent) {
    if (post.status === "draft") actions.push(button("Approve", () => act("approve", {}), "btn small"));
    if (ready && post.auto) {
      actions.push(button("Publish now", async () => {
        if (await ask({ title: `Publish to ${post.channel}?`, text: post.body, yes: "Publish" })) await act("publish", {});
      }, "btn tang small"));
    }
    if (ready && post.ask) {
      actions.push(button("Publish to Reddit", async () => {
        const answer = await ask({
          title: "Publish to Reddit?",
          text: `${post.title || "(no title yet)"}\n\n${post.body}`,
          fields: [{ name: "subreddit", label: "Subreddit (leave empty for your own profile)", placeholder: "SideProject", maxLength: 30 }],
          yes: "Publish",
        });
        if (answer) await act("publish", { subreddit: answer.subreddit });
      }, "btn tang small"));
    }
    if (ready && !post.auto) {
      actions.push(external(`Open ${post.channel}`, post.composeUrl, post.ask ? "btn ghost small" : "btn tang small"));
      actions.push(button("Mark as posted", async () => {
        const answer = await ask({ title: "Posted it?", fields: [{ name: "url", label: "Link to the post (optional)", type: "url" }], yes: "Mark posted" });
        if (answer) await act("posted", answer);
      }, "btn ghost small"));
    }
    actions.push(schedule, edit);
  }
  if (sent && post.url) actions.push(external("View post", post.url, "btn ghost small"));
  actions.push(button("Copy", () => copy(post.body), "btn ghost small"));
  actions.push(button("Delete", async () => {
    if (!(await ask({ title: "Delete this post?", text: sent ? "It stays on the site you posted it to." : "", yes: "Delete" }))) return;
    await api(`/api/posts/${post.id}`, { method: "DELETE" });
    ctx.reload();
  }, "btn ghost small"));

  const tone = { draft: "plain", approved: "mint", scheduled: "butter", published: "mint", failed: "pink", publishing: "butter" };
  return el("article", { className: "card post" },
    el("div", { className: "row between" },
      el("div", { className: "row" }, chip(post.channel, "sky"), chip(due ? "due now" : post.status, due ? "tang" : tone[post.status])),
      el("span", { className: "count", textContent: post.scheduled_at || post.published_at ? when(post.published_at ?? post.scheduled_at) : `${post.length} / ${post.limit}` })),
    post.title ? el("h3", { textContent: post.title }) : null,
    ...bodyText(post.body),
    post.error ? el("p", { className: "bad", textContent: post.error }) : null,
    el("div", { className: "row" }, actions));
}

export async function posts(ctx) {
  const all = await api("/api/posts");
  if (all.some((p) => p.status === "scheduled" || p.status === "publishing")) ctx.later(ctx.reload, 30000);
  let shown = all.filter((p) => (view.filter === "open" ? p.status !== "published" : view.filter === "published" ? p.status === "published" : true));
  if (view.day) shown = all.filter((p) => (p.scheduled_at || p.published_at) && new Date(p.published_at ?? p.scheduled_at).toDateString() === view.day);
  const manual = !ctx.state.me || !all.some((p) => p.auto);

  return [
    head("Posts", "Nothing is sent until you approve it."),
    el("div", { className: "two" }, composer(ctx), calendar(ctx, all)),
    view.day
      ? el("p", { className: "row" }, el("b", { textContent: view.day }), el("button", { type: "button", className: "btn ghost small", textContent: "Show all", onclick: () => ((view.day = null), ctx.reload()) }))
      : tabs([["open", "To do"], ["published", "Published"], ["all", "All"]], view.filter, (value) => ((view.filter = value), ctx.reload())),
    shown.length
      ? el("div", {}, shown.map((post) => card(ctx, post)))
      : empty("calendar", "Nothing here", "Write a post above, or send drafts over from your launch kit."),
    manual ? el("p", { className: "muted", textContent: "No account connected: “Open” fills in the site's own compose box for you. Connect LinkedIn or Reddit in Account to publish from here. Connecting X is coming soon." }) : null,
  ];
}
