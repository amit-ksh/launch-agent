import { api, ask, button, chip, copy, el, empty, external, field, head, link, tabs, toast } from "./core.js";

const TONE = { praise: "mint", question: "sky", bug: "pink", request: "butter", other: "plain" };
const view = { filter: "open" };

const upsell = (title, text) => empty("bubble", title, text, link("See plans", "#/account", "btn tang"));

export async function inbox(ctx) {
  if (!ctx.state.me.inbox) return [head("Inbox"), upsell("The inbox is part of Pro", "Bring replies in, sort them and turn requests into ideas.")];
  const [comments, connections] = await Promise.all([api("/api/comments"), api("/api/connections")]);
  // A pasted comment has no address to reply to.
  const canSend = (comment) => !comment.external_id.startsWith("paste:") && connections.some((c) => c.provider === comment.source.toLowerCase() && c.label);

  const source = el("select", {}, ["Reddit", "X", "LinkedIn", "Indie Hackers", "Other"].map((s) => el("option", { textContent: s, value: s })));
  const text = el("textarea", { rows: 4, placeholder: "name: their comment\n\nanother name: another comment" });
  const add = el("section", { className: "card stack" },
    el("h2", { textContent: "Bring replies in" }),
    field("Where from", source), field("Paste comments, a blank line between each", text),
    el("div", { className: "row" },
      button("Add comments", async () => {
        const { added } = await api("/api/comments", { method: "POST", body: { source: source.value, text: text.value } });
        toast(`Added ${added}`);
        ctx.reload();
      }, "btn tang"),
      button("Fetch replies", async () => {
        const { added, checked } = await api("/api/comments/sync", { method: "POST" });
        toast(checked ? `Added ${added}` : "No posts to check yet. For Reddit, add the post's link when you mark it posted");
        ctx.reload();
      }, "btn ghost"),
      ctx.state.config.youtube
        ? button("Fetch from YouTube", async () => {
            const answer = await ask({ title: "Which video?", fields: [{ name: "url", label: "YouTube link", type: "url", required: true }], yes: "Fetch" });
            if (!answer) return;
            const { added } = await api("/api/comments/sync", { method: "POST", body: { youtube: answer.url } });
            toast(`Added ${added}`);
            ctx.reload();
          }, "btn ghost")
        : null));

  const unsorted = comments.filter((c) => !c.category).length;
  const tools = el("section", { className: "card butter stack" },
    el("h2", { textContent: unsorted ? `${unsorted} not sorted yet` : "All sorted" }),
    el("p", { textContent: "Sorting labels each comment and drafts a short reply for you to edit." }),
    el("div", { className: "row" },
      button("Sort and draft replies", async () => {
        const { sorted } = await api("/api/comments/classify", { method: "POST" });
        toast(sorted ? `Sorted ${sorted}` : "Nothing new to sort");
        ctx.reload();
      }),
      button("Turn into ideas", async () => {
        const { grouped } = await api("/api/ideas/group", { method: "POST" });
        toast(grouped ? `Updated ${grouped} idea(s)` : "No new requests or bugs");
        if (grouped) location.hash = "#/ideas";
      }, "btn ghost")));

  const shown = comments.filter((c) => (view.filter === "open" ? c.reply_status === "open" : view.filter === "done" ? c.reply_status !== "open" : c.category === view.filter));
  const cards = shown.map((comment) => {
    const reply = el("textarea", { rows: 2, value: comment.reply ?? "", placeholder: "Your reply", "aria-label": "Your reply" });
    const patch = (body) => api(`/api/comments/${comment.id}`, { method: "PATCH", body });
    reply.onchange = () => patch({ reply: reply.value }).then(() => toast("Saved"), (error) => toast(error.message, true));
    const answered = comment.reply_status !== "open";
    return el("article", { className: "card comment" },
      el("div", { className: "row between" },
        el("div", { className: "row" }, chip(comment.source, "sky"), comment.category ? chip(comment.category, TONE[comment.category]) : null, answered ? chip(comment.reply_status, "mint") : null),
        el("b", { textContent: comment.author })),
      el("p", { className: "bubble", textContent: comment.body }),
      reply,
      el("div", { className: "row" },
        canSend(comment) && !answered
          ? button("Send reply", async () => {
              if (!(await ask({ title: `Send this reply on ${comment.source}?`, text: reply.value, yes: "Send" }))) return;
              await patch({ reply: reply.value });
              await api(`/api/comments/${comment.id}/send`, { method: "POST" });
              ctx.reload();
            }, "btn tang small")
          : null,
        button("Copy reply", () => copy(reply.value), "btn ghost small"),
        button(answered ? "Reopen" : "Mark done", async () => {
          await patch({ status: answered ? "open" : "done" });
          ctx.reload();
        }, "btn ghost small"),
        button("Delete", async () => {
          await api(`/api/comments/${comment.id}`, { method: "DELETE" });
          ctx.reload();
        }, "btn ghost small")));
  });

  return [
    head("Inbox", "Praise, questions, bugs and requests in one place."),
    el("div", { className: "two" }, add, tools),
    tabs([["open", "To answer"], ["question", "Questions"], ["bug", "Bugs"], ["request", "Requests"], ["praise", "Praise"], ["done", "Done"]], view.filter, (value) => ((view.filter = value), ctx.reload())),
    cards.length ? el("div", {}, cards) : empty("bubble", "Nothing here", comments.length ? "No comments match this filter." : "Paste comments above to start."),
  ];
}

export async function ideas(ctx) {
  if (!ctx.state.me.inbox) return [head("Ideas"), upsell("The ideas board is part of Pro", "See what people ask for, most mentioned first, and plan what to build.")];
  const list = await api("/api/ideas");
  const columns = [["open", "New"], ["planned", "Planned"], ["done", "Done"]];
  const move = (idea, status) => api(`/api/ideas/${idea.id}`, { method: "PATCH", body: { status } }).then(ctx.reload);
  const board = el("div", { className: "board" }, columns.map(([status, title], col) =>
    el("section", { className: "column" },
      el("h2", { textContent: `${title} · ${list.filter((i) => i.status === status).length}` }),
      list.some((i) => i.status === status) ? null : el("p", { className: "hint", textContent: status === "open" ? "New ideas land here" : status === "planned" ? "Move an idea here when you plan it" : "Finished ideas end up here" }),
      list.filter((i) => i.status === status).map((idea) =>
        el("article", { className: "idea" },
          el("div", { className: "row" }, chip(idea.kind, idea.kind === "bug" ? "pink" : "sky"), chip(`${idea.mentions}×`, "butter")),
          el("h3", { textContent: idea.title }),
          el("p", { textContent: idea.detail }),
          el("div", { className: "row" },
            col > 0 ? button("←", () => move(idea, columns[col - 1][0]), "btn ghost small") : null,
            col < 2 ? button(col === 0 ? "Plan it →" : "Done →", () => move(idea, columns[col + 1][0]), "btn small") : null,
            idea.issueUrl ? external("GitHub issue", idea.issueUrl, "btn ghost small") : null,
            button("Remove", async () => {
              if (!(await ask({ title: "Remove this idea?", text: "Its comments stay in your inbox.", yes: "Remove" }))) return;
              await api(`/api/ideas/${idea.id}`, { method: "DELETE" });
              ctx.reload();
            }, "btn ghost small")))))));
  return [
    head("Ideas", "What people ask for, most mentioned first."),
    list.length ? board : empty("bulb", "No ideas yet", "Sort your inbox, then turn requests and bugs into ideas.", link("Go to inbox", "#/inbox", "btn tang")),
  ];
}
