import { api, appIcon, appIn, ask, button, chip, copy, el, empty, external, field, head, link, tabs, toast, withIcon, working } from "./core.js";

const busy = (run) => run.status === "analyzing" || run.status === "writing";
// The steps an analysis reports, in order
const STAGES = ["Reading the repo", "Opening the app", "Taking screenshots", "Writing the product profile"];

export async function launch(ctx) {
  return ctx.id ? detail(ctx) : list(ctx);
}

async function list(ctx) {
  const runs = await api("/api/runs");
  let pending = {};
  try {
    pending = JSON.parse(sessionStorage.getItem("pending-run")) ?? {};
  } catch {}

  const repo = el("input", { required: true, placeholder: "owner/name or GitHub link", value: pending.repo ?? "" });
  const appUrl = el("input", { required: true, type: "text", inputMode: "url", autocapitalize: "off", spellcheck: false, placeholder: "yourapp.com", value: pending.appUrl ?? "" });
  const submit = withIcon(el("button", { className: "btn tang", textContent: "Analyze" }), "Start");
  const form = el("form", { className: "card butter" },
    el("h2", { textContent: pending.repo ? "Ready when you are" : "New analysis" }),
    el("p", { textContent: "A public repo and the live app. No code from the repo is run." }),
    el("div", { className: "formrow" }, field("Public GitHub repo", repo), field("Live app link", appUrl), submit));
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.hasAttribute("aria-busy")) return;
    submit.setAttribute("aria-busy", "true");
    try {
      const { id } = await api("/api/runs", { method: "POST", body: { repo: repo.value, appUrl: appUrl.value } });
      sessionStorage.removeItem("pending-run");
      location.hash = `#/launch/${id}`;
    } catch (error) {
      toast(error.message, true);
      submit.removeAttribute("aria-busy");
    }
  };

  if (pending.go) {
    // Once only, so a failure or a reload never starts it again by itself.
    sessionStorage.setItem("pending-run", JSON.stringify({ repo: pending.repo, appUrl: pending.appUrl }));
    const start = (tries) => (form.isConnected ? form.requestSubmit() : tries && ctx.alive() && setTimeout(start, 100, tries - 1));
    setTimeout(start, 100, 20);
  }

  const tone = { done: "mint", ready: "butter", failed: "pink", analyzing: "", writing: "" };
  const status = { done: "Kit ready", ready: "Check the claims", failed: "Failed", analyzing: "Working", writing: "Writing" };
  return [
    head("Launch", "Turn a repo into a page review and launch drafts."),
    form,
    runs.length
      ? el("div", { className: "grid" }, runs.map((run) =>
          el("a", { className: "card lift", href: `#/launch/${run.id}` },
            chip(status[run.status], tone[run.status]),
            el("h3", { textContent: run.name ?? run.repo }),
            el("p", { className: "muted", textContent: run.repo }),
            el("p", { className: "muted", textContent: new Date(run.createdAt).toLocaleDateString() }))))
      : empty("rocket", "Nothing launched yet", "Paste your repo and link above. It takes about a minute."),
  ];
}

async function detail(ctx) {
  const run = await api(`/api/runs/${ctx.id}`);
  if (busy(run)) ctx.later(ctx.reload);

  const remove = button("Delete", async () => {
    if (!(await ask({ title: "Delete this analysis?", text: "Its screenshots, drafts, videos and slides go too.", yes: "Delete" }))) return;
    await api(`/api/runs/${run.id}`, { method: "DELETE" });
    toast("Deleted");
    location.hash = "#/launch";
  }, "btn ghost");
  const header = head(run.profile?.name ?? run.repo, run.profile?.oneLiner ?? run.appUrl, link("All analyses", "#/launch"), remove);

  const progress = !busy(run) ? null : el("section", { className: "card" }, run.status === "analyzing"
    ? working(run.step === "Starting" ? STAGES[0] : run.step, "Usually under two minutes. You can leave this page.", { steps: STAGES, at: Math.max(0, STAGES.indexOf(run.step)) })
    : working(run.step, "About a minute. You can leave this page."));
  const error = run.error ? el("p", { className: "warn", textContent: run.error }) : null;
  if (!run.profile) return [header, progress, error];

  const tab = ctx.query.get("tab") ?? (run.kit ? "kit" : "review");
  const pick = (value) => (location.hash = `#/launch/${run.id}?tab=${value}`);
  const body = tab === "claims" ? claims(ctx, run) : tab === "kit" ? kit(ctx, run) : review(run, pick);
  return [header, progress, error, tabs([["review", "Page review"], ["claims", `Claims (${run.profile.claims.length})`], ["kit", "Launch kit"]], tab, pick), el("div", {}, body)];
}

function review(run, pick) {
  const shots = run.screenshots.length
    ? el("div", { className: "shots" }, run.screenshots.map((name) => el("img", { src: `/api/runs/${run.id}/image/${name}`, alt: `${name.replace(".png", "")} screenshot of your page` })))
    : null;
  return [
    el("section", { className: "card sky" },
      el("h2", { textContent: `${run.issues.length} things to look at` }),
      el("p", { textContent: `Audience: ${run.profile.audience}` }),
      shots,
      run.warnings.map((w) => el("p", { className: "warn", textContent: w }))),
    el("div", { className: "issues" }, run.issues.map((issue) =>
      el("article", { className: "issue" },
        el("h3", { textContent: issue.title }),
        el("p", { textContent: issue.why }),
        el("p", { className: "fix", textContent: issue.fix }),
        el("div", { className: "row" }, button("Copy fix", () => copy(`${issue.title}: ${issue.fix}`), "btn ghost small"))))),
    el("p", { className: "row end" }, el("button", { type: "button", className: "btn tang", textContent: "Next: check the claims", onclick: () => pick("claims") })),
  ];
}

function claims(ctx, run) {
  const { profile } = run;
  const boxes = [];
  const rows = profile.claims.map((claim) => {
    const box = el("input", { type: "checkbox", checked: !run.excluded?.includes(claim.id), value: claim.id });
    boxes.push(box);
    return el("label", { className: "claim" }, box,
      el("span", {}, el("span", { className: "claim-text", textContent: claim.text }), el("q", { textContent: claim.quote }),
        el("a", { href: claim.link, target: "_blank", rel: "noopener noreferrer", textContent: `Open ${claim.source}` })));
  });
  const write = button(run.kit ? "Write the kit again" : "Write the launch kit", async () => {
    await api(`/api/runs/${run.id}/kit`, { method: "POST", body: { exclude: boxes.filter((b) => !b.checked).map((b) => b.value) } });
    location.hash = `#/launch/${run.id}?tab=kit`;
  }, "btn tang");
  write.disabled = busy(run);
  return el("section", { className: "card" },
    el("h2", { textContent: "Untick anything that is wrong" }),
    el("p", { className: "muted", textContent: "Each claim has a quote from your code or page. Check that the quote really supports it." }),
    profile.droppedClaims ? el("p", { className: "warn", textContent: `${profile.droppedClaims} claim(s) were dropped because their quote was not found.` }) : null,
    rows,
    el("p", { className: "row end" }, write));
}

function kit(ctx, run) {
  if (!run.kit) {
    return empty("megaphone", busy(run) ? "Writing your kit" : "No kit yet", busy(run) ? "This takes about a minute." : "Check the claims first, then write it.",
      busy(run) ? null : link("Check claims", `#/launch/${run.id}?tab=claims`, "btn tang"));
  }
  const { kit } = run;
  const saved = el("span", { className: "saved", "aria-live": "polite" });
  const areas = [];
  const draft = (key, title, text, ...actions) => {
    const area = el("textarea", { value: text, readOnly: run.locked, "aria-label": title });
    areas.push([title, area]);
    area.onchange = async () => {
      try {
        const { warnings } = await api(`/api/runs/${run.id}/kit`, { method: "PUT", body: { edits: { [key]: area.value } } });
        saved.textContent = "Saved";
        warnBox.replaceChildren(...warnings.map((w) => el("p", { className: "warn", textContent: w })));
      } catch (error) {
        toast(error.message, true);
      }
    };
    return el("section", { className: "card draft stack" },
      el("div", { className: "row between" }, el("h3", {}, appIn(title) ? [appIcon(appIn(title)), " "] : null, title), el("div", { className: "row" }, ...actions, button("Copy", () => copy(area.value), "btn ghost small"))),
      area);
  };
  const warnBox = el("div", {}, (run.kitWarnings ?? []).map((w) => el("p", { className: "warn", textContent: w })));

  const sections = [];
  if (!run.locked) sections.push(draft("readme", "README intro", kit.readme.text));
  sections.push(draft("headline", "Landing headline", kit.headline.text));
  if (!run.locked) sections.push(draft("subhead", "Landing subheading", kit.subhead.text));
  kit.posts.forEach((post, i) => {
    const node = draft(`post-${i}`, `${post.channel} post`, post.text);
    const queue = button("Send to Posts", async () => {
      await api("/api/posts", { method: "POST", body: { channel: post.channel, title: post.title, body: node.querySelector("textarea").value, runId: run.id } });
      toast("Added to your drafts");
    }, "btn small");
    node.querySelector(".row .row").prepend(queue);
    sections.push(node);
  });
  if (!run.locked) kit.demo.forEach((step, i) => sections.push(draft(`demo-${i}`, `Demo step ${i + 1} · ${step.seconds}s · ${step.screen}`, step.text)));

  const download = button("Download all", () => {
    const text = areas.map(([title, area]) => `## ${title}\n\n${area.value}`).join("\n\n");
    const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
    el("a", { href: url, download: "launch-kit.md" }).click();
    URL.revokeObjectURL(url);
  }, "btn ghost");

  return [
    warnBox,
    run.locked
      ? el("section", { className: "card pink locked stack" }, el("h2", { textContent: "This is your preview" }),
          el("p", { textContent: "The full kit is written and waiting: README, landing copy, every channel and the demo script." }),
          el("p", { className: "row" }, link("Unlock the kit", `#/account?repo=${encodeURIComponent(run.repo)}`, "btn")))
      : el("div", { className: "row between" }, saved, el("div", { className: "row" }, download, link("Make slides", `#/slides?run=${run.id}`, "btn"), link("Make a video", `#/videos?run=${run.id}`, "btn tang"))),
    sections,
    el("p", { className: "muted", textContent: "Read every draft before you publish it." }),
    external("Open your app", run.appUrl),
  ];
}
