import { api, appIcon, appIn, ask, button, chip, el, empty, external, head, link, toast } from "./core.js";

const NAMES = { x: "X", linkedin: "LinkedIn", reddit: "Reddit", youtube: "YouTube", instagram: "Instagram", tiktok: "TikTok", "indie hackers": "Indie Hackers" };
const short = (n) => (n === null ? "–" : new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n));
const figure = (value, name) => el("div", { className: "figure" }, el("b", { textContent: short(value) }), el("small", { textContent: name }));

export async function results(ctx) {
  const { items, best } = await api("/api/results");
  const title = head("Results", "What your posts got, so the next ones can do better.",
    button("Check the numbers", async () => {
      const { updated, problems } = await api("/api/results/refresh", { method: "POST" });
      for (const problem of problems) toast(problem, true);
      toast(updated ? `${updated} post${updated === 1 ? "" : "s"} updated` : "Nothing to read yet. Connect an account, or type numbers in");
      ctx.reload();
    }, "btn tang"));
  if (!items.length) return [title, empty("chart", "Nothing published yet", "Once a post, video or slideshow goes out, its numbers show here.", link("Fill my week", "#/week", "btn tang"))];

  const seen = best.filter((b) => b.averageViews !== null);
  const top = Math.max(1, ...seen.map((b) => b.averageViews));
  const worked = seen.length
    ? el("section", { className: "card stack" },
        el("h2", { textContent: "What gets seen" }),
        el("p", { className: "muted", textContent: "Average views by kind of post. New ideas and your weekly plan lean on this." }),
        el("div", { className: "bars" }, seen.slice(0, 6).map((b) => {
          const fill = el("i");
          fill.style.width = `${(b.averageViews / top) * 100}%`;
          return el("div", { className: "bar" }, el("span", {}, appIn(b.where) ? appIcon(appIn(b.where)) : null, ` ${b.format} on ${b.where}`), el("span", {}, fill), el("span", { textContent: short(b.averageViews) }));
        })))
    : null;

  const rows = items.map((item) => el("div", { className: "result" },
    el("div", {},
      el("div", { className: "row" }, chip(NAMES[item.provider] ?? item.provider, "sky"), chip(item.format, "plain")),
      el("h3", { textContent: item.label }),
      el("small", { className: "muted", textContent: `${new Date(item.publishedAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}${item.typed ? " · typed by you" : ""}` })),
    figure(item.views, "views"), figure(item.likes, "likes"), figure(item.comments, "comments"),
    el("div", { className: "row" },
      item.url ? external("View post", item.url, "btn ghost small") : null,
      button("Add numbers", async () => {
        const input = (name, label) => ({ name, label, type: "number", min: 0, value: item[name] ?? "" });
        const answer = await ask({ title: "How did it do?", text: item.label, yes: "Save", fields: [input("views", "Views"), input("likes", "Likes or upvotes"), input("comments", "Comments")] });
        if (!answer) return;
        await api("/api/results", { method: "POST", body: { ref: item.ref, ...answer } });
        ctx.reload();
      }, "btn ghost small"))));

  return [title, worked, el("section", { className: "card" }, rows)];
}
