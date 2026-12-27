// Shared helpers. All user, repo and model text is set with textContent, never as HTML.
export const $ = (selector, root = document) => root.querySelector(selector);

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("data-") || key.startsWith("aria-") || key === "role" || key === "for") node.setAttribute(key, value);
    else node[key] = value;
  }
  node.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

export function sticker(name, className = "sticker") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `/stickers.svg#${name}`);
  svg.append(use);
  return svg;
}

export function icon(name, className = "ic") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `/icons.svg#${name}`);
  svg.append(use);
  return svg;
}

// One icon per action, so a button reads the same on every screen.
const ICONS = {
  "Copy": "copy", "Copy reply": "copy", "Copy snippet": "copy", "Delete": "trash", "Delete account": "trash", "Edit": "edit", "Save": "check", "Save draft": "plus", "Save as draft": "plus",
  "Approve": "check", "Approve for later": "clock", "Change time": "clock", "Publish now": "send", "Publish to Reddit": "send", "Publish to YouTube": "send", "Publish to Instagram": "send", "Publish to TikTok": "send", "Send to TikTok": "send", "Mark as posted": "check", "Mark done": "check",
  "Check the numbers": "refresh", "Add numbers": "edit", "Plan my week": "spark", "Fill my week": "spark", "Approve all": "check", "Skip": "right", "Undo": "refresh", "Plan again": "refresh", "Add comments": "plus", "Fetch replies": "refresh", "Fetch from YouTube": "video", "Sort and draft replies": "spark", "Turn into ideas": "bulb",
  "Create link": "link", "Send reply": "reply", "Connect": "link", "Disconnect": "logout", "Sign out": "logout", "Download my data": "download", "Manage billing": "card", "Account and plan": "user",
  "Start": "arrow", "See plans": "arrow", "All analyses": "left", "View post": "external", "Start with your repo": "rocket",
  "Copy fix": "copy", "Check claims": "check", "Send to Posts": "send", "Download all": "download", "Download": "download", "Captions": "download", "Make a video": "video", "Make demo from recording": "video", "Make video": "video",
  "Remake it": "refresh", "Get ideas": "spark", "Get more ideas": "spark", "Edit and make": "edit", "Make slideshow": "slides", "Make slides": "slides", "Add a slide": "plus", "Add a picture": "plus", "All ideas": "left",
  "Download for TikTok": "download", "Download for Instagram": "download", "Copy caption": "copy",
  "GitHub issue": "external", "Remove": "trash", "Go to inbox": "inbox", "Unlock the kit": "arrow", "Buy kit": "card", "Choose Pro": "card", "Choose Studio": "card",
};
// Wherever an app is named, its mark goes with it.
const APP_NAMES = { instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", reddit: "Reddit", linkedin: "LinkedIn", indiehackers: "Indie Hackers", github: "GitHub", x: "X" };

/** The app a label names first, if it names one */
export function appIn(text) {
  const found = Object.entries(APP_NAMES)
    .map(([id, name]) => [id, new RegExp(`\\b${name}\\b`).exec(String(text))?.index])
    .filter(([, at]) => at !== undefined)
    .sort((a, b) => a[1] - b[1]);
  return found[0]?.[0];
}

export function appIcon(id) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `/brands.svg#${id}`);
  svg.append(use);
  return el("span", { className: `app ${id}`, "aria-hidden": "true" }, svg);
}

export const withIcon = (node, label) => {
  const app = appIn(label);
  if (app) {
    node.prepend(appIcon(app));
    return node;
  }
  const name = ICONS[label] ?? (label.startsWith("Open ") ? "external" : undefined);
  if (name) node.prepend(icon(name));
  return node;
};

export function toast(message, bad = false) {
  const app = !bad && appIn(message);
  const node = el("div", { className: `toast-item${bad ? " bad" : ""}` }, app ? appIcon(app) : icon(bad ? "alert" : "check"), el("span", { textContent: message }));
  $("#toasts").append(node);
  setTimeout(() => {
    node.classList.add("leaving");
    setTimeout(() => node.remove(), 250);
  }, bad ? 7000 : 3500);
}

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Counts up to a number the first time a screen is shown */
export function countUp(node, value, animate) {
  node.textContent = value;
  if (!animate || calm() || !value) return node;
  const start = performance.now();
  const step = (time) => {
    const done = Math.min(1, Math.max(0, (time - start) / 700));
    node.textContent = Math.round(value * (1 - (1 - done) ** 3));
    if (done < 1) requestAnimationFrame(step);
  };
  node.textContent = 0;
  requestAnimationFrame(step);
  return node;
}

export async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: method === "GET" ? {} : { "content-type": "application/json" },
    body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify(body ?? {}),
  });
  if (res.status === 401) {
    location.href = "/login";
    return new Promise(() => {});
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? `Error ${res.status}`), { status: res.status });
  return data;
}

/** A button that shows it is working, and reports failures */
export function button(label, task, className = "btn") {
  const node = withIcon(el("button", { type: "button", className, textContent: label }), label);
  // aria-disabled rather than disabled: a disabled button drops keyboard focus
  node.onclick = async () => {
    if (node.hasAttribute("aria-busy")) return;
    node.setAttribute("aria-busy", "true");
    node.setAttribute("aria-disabled", "true");
    try {
      await task(node);
    } catch (error) {
      toast(error.message, true);
      if (error.status === 402) toast("See Account for plans");
    } finally {
      node.removeAttribute("aria-busy");
      node.removeAttribute("aria-disabled");
    }
  };
  return node;
}

export const field = (label, control) => el("label", { className: "field" }, appIn(label) ? el("span", {}, appIcon(appIn(label)), ` ${label}`) : label, control);

/** Resolves to the field values, or null if cancelled */
export function ask({ title, text = "", fields = [], yes = "OK" }) {
  const dialog = $("#dialog");
  $("#dialogTitle").textContent = title;
  if (appIn(title)) $("#dialogTitle").prepend(appIcon(appIn(title)), " ");
  $("#dialogText").textContent = text;
  $("#dialogText").hidden = !text;
  const inputs = fields.map(({ name, label, options, value, ...props }) => ({
    name,
    label,
    input: props.multiline
      ? el("textarea", { name, rows: 5, value: value ?? "", maxLength: props.maxLength })
      : options
      ? el("select", { name, ...props }, options.map(([id, text]) => el("option", { value: id, textContent: text, selected: id === value })))
      : el("input", { name, ...(value === undefined ? {} : { value }), ...props }),
  }));
  $("#dialogFields").replaceChildren(...inputs.map((f) => field(f.label, f.input)));
  $("#dialogYes").textContent = yes;
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "yes" ? Object.fromEntries(inputs.map((f) => [f.name, f.input.value])) : null), { once: true });
  });
}

export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied");
  } catch {
    toast("Could not copy. Select the text and copy it yourself", true);
  }
}

/** Keeps a looping animation where it was, although the screen is redrawn while we wait */
const inStep = (node, period) => {
  node.style.animationDelay = `-${Date.now() % period}ms`;
  return node;
};

/**
 * A job in progress. With `steps` it shows where the job is; with `percent`, how far; otherwise
 * a bar that just keeps moving.
 */
export function working(title, note, { steps, at = 0, percent } = {}) {
  const bar = (state) => {
    const fill = el("i");
    if (state === "now") inStep(fill, 1600);
    return el("span", { className: `track ${state}` }, fill);
  };
  let track;
  if (steps) {
    track = el("ol", { className: "stages" }, steps.map((name, i) => {
      const state = i < at ? "done" : i === at ? "now" : "later";
      return el("li", { className: state, "aria-current": i === at ? "step" : undefined }, bar(state), el("span", {}, i < at ? icon("check") : null, name));
    }));
  } else if (percent !== undefined) {
    track = bar("part");
    track.firstChild.style.width = `${percent}%`;
  } else track = bar("now");
  return el("div", { className: "working", role: "status" },
    el("div", { className: "working-head" }, inStep(el("span", { className: "spinner", "aria-hidden": "true" }), 900),
      el("div", {}, el("h3", { textContent: title }), note ? el("p", { className: "muted", textContent: note }) : null)),
    track);
}

export async function signOut() {
  const { next } = await api("/api/auth/logout", { method: "POST" });
  location.href = next ?? "/";
}

export const head = (title, text, ...actions) =>
  el("header", { className: "head" }, el("div", {}, el("h1", { textContent: title }), text ? el("p", { textContent: text }) : null), el("div", { className: "row" }, ...actions));

export const empty = (art, title, text, ...actions) =>
  el("div", { className: "empty" }, sticker(art), el("h2", { textContent: title }), el("p", { textContent: text }), el("div", { className: "row" }, ...actions));

export const link = (text, href, className = "btn ghost") => withIcon(el("a", { className, textContent: text, href }), text);
export const external = (text, href, className = "btn ghost") => withIcon(el("a", { className, textContent: text, href, target: "_blank", rel: "noopener noreferrer" }), text);
export const chip = (text, tone = "") => el("span", { className: `chip ${tone}` }, appIn(text) ? appIcon(appIn(text)) : null, String(text));

export function tabs(options, current, onPick) {
  return el("div", { className: "tabs" }, options.map(([value, label]) =>
    el("button", { type: "button", textContent: label, "aria-pressed": String(value === current), onclick: () => onPick(value) })));
}

export const when = (ms) => new Date(ms).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
