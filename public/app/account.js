import { api, appIcon, ask, button, chip, copy, el, empty, field, head, link, toast } from "./core.js";

export async function links(ctx) {
  const [list, runs] = await Promise.all([api("/api/links"), api("/api/runs")]);
  if (!runs.length) return [head("Links"), empty("link", "Analyze a product first", "Tracked links point to your app.", link("Start", "#/launch", "btn tang"))];

  const label = el("input", { maxLength: 40, placeholder: "reddit launch" });
  const url = el("input", { type: "url", value: runs[0].appUrl });
  const form = el("section", { className: "card sky" },
    el("h2", { textContent: "New tracked link" }),
    el("p", { textContent: "Use one per post to see which brings people." }),
    el("div", { className: "formrow" }, field("Name", label), field("Goes to", url), button("Create link", async () => {
      const { short } = await api("/api/links", { method: "POST", body: { label: label.value, url: url.value } });
      await copy(short);
      ctx.reload();
    }, "btn tang")));

  const number = (value, name) => el("div", {}, el("b", { className: "n", textContent: value }), el("small", { textContent: name }));
  const rows = list.map((item) => el("div", { className: "linkrow" },
    el("div", {}, el("h3", { textContent: item.label }), el("p", { className: "muted", textContent: item.short })),
    number(item.clicks, "clicks"), number(item.week, "this week"), number(item.signups, "signups"),
    el("div", { className: "row" },
      button("Copy", () => copy(item.short), "btn small"),
      button("Delete", async () => {
        if (!(await ask({ title: "Delete this link?", text: "Posts that use it will stop working.", yes: "Delete" }))) return;
        await api(`/api/links/${item.code}`, { method: "DELETE" });
        ctx.reload();
      }, "btn ghost small"))));

  const origin = list[0] ? new URL(list[0].short).origin : location.origin;
  const snippet = `<script>var r=new URLSearchParams(location.search).get("ref");if(r)sessionStorage.ref=r</script>\n<!-- on your thank-you page -->\n<script>if(sessionStorage.ref)new Image().src="${origin}/s.gif?ref="+encodeURIComponent(sessionStorage.ref)</script>`;
  return [
    head("Links", "See which posts bring visitors."),
    form,
    list.length ? el("section", { className: "card" }, el("h2", { textContent: "Your links" }), rows) : empty("chart", "No links yet", "Create one above and put it in your next post."),
    el("section", { className: "card stack" },
      el("h3", { textContent: "Count signups too (optional)" }),
      el("p", { className: "muted", textContent: "Add this to your app. It counts a signup against the link that brought the visitor, and stores nothing about them." }),
      el("code", { className: "code", textContent: snippet }),
      el("div", { className: "row" }, button("Copy snippet", () => copy(snippet), "btn ghost small"))),
  ];
}

const APPS = {
  x: ["X", "Coming soon. For now, Open X on a post fills it in for you"],
  linkedin: ["LinkedIn", "Publishes posts"],
  reddit: ["Reddit", "Publishes posts and reads comments"],
  youtube: ["YouTube", "Publishes demo videos and reads comments"],
  instagram: ["Instagram", "Publishes demo videos and slides, and reads comments (professional accounts)"],
  tiktok: ["TikTok", "Sends videos and slides to your drafts, and reads view counts"],
};

let paddleReady;
function loadPaddle(config) {
  paddleReady ??= new Promise((resolve, reject) => {
    const script = el("script", { src: "https://cdn.paddle.com/paddle/v2/paddle.js" });
    script.onload = () => {
      if (config.environment === "sandbox") window.Paddle.Environment.set("sandbox");
      window.Paddle.Initialize({ token: config.clientToken });
      resolve(window.Paddle);
    };
    script.onerror = () => {
      paddleReady = undefined;
      reject(new Error("Could not load the payment window"));
    };
    document.head.append(script);
  });
  return paddleReady;
}

export async function account(ctx) {
  const [me, connections, runs] = await Promise.all([api("/api/me"), api("/api/connections"), api("/api/runs")]);
  const { paddle } = ctx.state.config;
  if (ctx.query.get("connect") === "done") toast("Connected");
  if (ctx.query.get("connect") === "failed") toast("The connection did not work. Try again", true);

  const names = { analysis: "Analyses", video: "Videos", slideshow: "Slideshows", post: "Published posts", ai: "AI actions" };
  const usage = el("section", { className: "card stack" },
    el("h2", { textContent: me.plan === "open" ? "Early access" : `${me.plan[0].toUpperCase()}${me.plan.slice(1)} plan` }),
    el("p", { className: "muted", textContent: me.plan === "open" ? "Every feature is on, with daily limits." : "Your limits and what you have used." }),
    Object.entries(me.usage).map(([kind, u]) => {
      const bar = el("i");
      bar.style.width = `${u.limit ? Math.min(100, (u.used / u.limit) * 100) : 0}%`;
      return el("div", {}, el("div", { className: "row between" }, el("b", { textContent: names[kind] }), el("span", { className: "count", textContent: u.limit ? `${u.used} of ${u.limit} this ${u.period}` : "not on this plan" })), el("div", { className: "meter" }, bar));
    }));

  const checkout = async (price, customData) => {
    const Paddle = await loadPaddle(paddle);
    Paddle.Checkout.open({ items: [{ priceId: price, quantity: 1 }], customer: { email: me.user.email }, customData: { userId: me.user.id, ...customData } });
  };
  let billing;
  if (paddle) {
    const repos = [...new Set(runs.map((r) => r.repo))];
    const product = el("select", {}, repos.map((r) => el("option", { value: r, textContent: r, selected: r === ctx.query.get("repo") })));
    const plan = (title, price, text, action) => el("div", { className: "action stack" }, el("h3", { textContent: title }), el("b", { textContent: price }), el("p", { className: "muted", textContent: text }), action);
    billing = el("section", { className: "card stack" },
      el("h2", { textContent: "Plans" }),
      paddle.environment === "sandbox" ? el("p", { className: "warn", textContent: "Test mode: no real money is taken." }) : null,
      el("div", { className: "plans" },
        plan("Launch kit", "$19 once", "Full kit for one product.", repos.length
          ? el("div", { className: "stack" }, product, button("Buy kit", () => checkout(paddle.prices.kit, { repo: product.value }), "btn tang"))
          : link("Analyze first", "#/launch")),
        plan("Pro", "$19 / month", "30 posts, 20 slideshows, 4 videos, inbox and ideas.", me.plan === "pro" ? chip("Your plan", "mint") : button("Choose Pro", () => checkout(paddle.prices.pro, {}))),
        plan("Studio", "$39 / month", "3 products and higher limits.", me.plan === "studio" ? chip("Your plan", "mint") : button("Choose Studio", () => checkout(paddle.prices.studio, {})))),
      el("p", { className: "row" }, button("Manage billing", async () => {
        location.href = (await api("/api/billing/portal", { method: "POST" })).url;
      }, "btn ghost")),
      el("p", { className: "muted", textContent: "After paying, give it a few seconds and reload." }));
  } else {
    billing = el("section", { className: "card pink" }, el("h2", { textContent: "Payments are not switched on" }), el("p", { textContent: "This server has no Paddle keys yet, so everything is free." }));
  }

  const accounts = el("section", { className: "card stack" },
    el("h2", { textContent: "Connected accounts" }),
    connections.map((c) => el("div", { className: "connection" },
      appIcon(c.provider),
      el("div", {}, el("b", { textContent: APPS[c.provider][0] }),
        el("p", { className: "muted", textContent: c.label ?? (c.available ? `Not connected. ${APPS[c.provider][1].replace(/^Coming soon\. .*/, "Publishes posts and reads replies")}` : c.provider === "x" ? APPS.x[1] : "Not set up on this server. You can still do it by hand") })),
      c.label
        ? button("Disconnect", async () => {
            await api(`/api/connections/${c.provider}`, { method: "DELETE" });
            ctx.reload();
          }, "btn ghost small")
        : c.available ? link("Connect", `/connect/${c.provider}`, "btn small") : c.provider === "x" ? chip("Coming soon", "butter") : chip("by hand", "plain"))));

  const data = el("section", { className: "card stack" },
    el("h2", { textContent: "Your data" }),
    el("p", { className: "muted", textContent: me.user.email }),
    el("div", { className: "row" },
      link("Download my data", "/api/account/export"),
      button("Sign out", async () => {
        await api("/api/auth/logout", { method: "POST" });
        location.href = "/";
      }, "btn ghost"),
      button("Delete account", async () => {
        const answer = await ask({ title: "Delete your account?", text: "Everything is removed and cannot be brought back. Type DELETE to confirm.", fields: [{ name: "word", label: "Confirm", required: true }], yes: "Delete forever" });
        if (!answer) return;
        if (answer.word !== "DELETE") return toast("Type DELETE in capitals to confirm", true);
        await api("/api/account", { method: "DELETE" });
        location.href = "/";
      }, "btn ghost")));

  return [head("Account", "Your plan, connections and data."), el("div", { className: "two" }, el("div", {}, billing, accounts), el("div", {}, usage, data))];
}
