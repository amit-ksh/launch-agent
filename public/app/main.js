import { $, api, button, el, icon, link, signOut, toast } from "./core.js";
import { home } from "./home.js";
import { launch } from "./launch.js";
import { videos } from "./videos.js";
import { slides } from "./slides.js";
import { posts } from "./posts.js";
import { ideas, inbox } from "./inbox.js";
import { account, links } from "./account.js";
import { results } from "./results.js";
import { week } from "./week.js";

const views = { home, week, launch, videos, slides, posts, results, inbox, ideas, links, account };
export const state = { me: null, config: null };
let visit = 0;
let timer;
let shown = "";

const sameControl = (a, b) => a.textContent === b.textContent && a.name === b.name && a.getAttribute("aria-label") === b.getAttribute("aria-label");
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Cross-fades the old screen into the new one where the browser can */
function transition(draw) {
  if (!document.startViewTransition || calm() || document.hidden) return draw();
  const running = document.startViewTransition(draw);
  // Skipping one because another began is normal, not an error.
  running.ready.catch(() => {});
  return running.updateCallbackDone;
}

/** Slides the menu's highlight under the current item */
function movePill() {
  const pill = $(".nav-pill");
  const current = $(".side nav a[aria-current]");
  if (!current) return;
  pill.style.width = `${current.offsetWidth}px`;
  pill.style.height = `${current.offsetHeight}px`;
  pill.style.translate = `${current.offsetLeft}px ${current.offsetTop}px`;
  requestAnimationFrame(() => pill.classList.add("ready"));
}

const skeleton = () => el("div", { className: "loading", "aria-label": "Loading" },
  el("div", { className: "skeleton title" }),
  el("div", { className: "stats" }, [0, 1, 2, 3].map(() => el("div", { className: "skeleton tile" }))),
  el("div", { className: "skeleton" }),
  el("div", { className: "skeleton" }));

/**
 * Draws the current view. `ctx.alive()` turns false once the user moves on, so slow
 * requests never draw over another screen; `ctx.later(fn)` polls while still here.
 */
async function route({ keepScroll = false, quiet = false } = {}) {
  const [path, query = ""] = location.hash.replace(/^#\//, "").split("?");
  const [name = "home", id] = path.split("/");
  const view = views[name] ?? home;
  const mine = ++visit;
  clearTimeout(timer);
  // A tab switch changes only the ?query, so it redraws in place like a reload
  const tabSwitch = !keepScroll && path === shown;
  keepScroll ||= tabSwitch;
  shown = path;
  for (const link of document.querySelectorAll("[data-nav]")) {
    link.toggleAttribute("aria-current", false);
    if (link.dataset.nav === (views[name] ? name : "home")) {
      link.setAttribute("aria-current", "page");
      link.scrollIntoView({ inline: "center", block: "nearest" });
    }
  }
  movePill();
  const main = $("#view");
  // Only a slow screen shows placeholders; a quick one goes straight across.
  const waiting = keepScroll ? null : setTimeout(() => {
    if (mine !== visit) return;
    main.classList.remove("enter");
    main.replaceChildren(skeleton());
    scrollTo(0, 0);
  }, 180);
  const ctx = {
    id,
    query: new URLSearchParams(query),
    state,
    /** True when arriving on the screen, false when redrawing it */
    fresh: !keepScroll,
    alive: () => mine === visit,
    reload: () => mine === visit && route({ keepScroll: true }),
    later: (fn, ms = 1500) => (timer = setTimeout(() => {
      if (mine !== visit) return;
      // Polling redraws without a fade, so progress does not blink.
      if (fn === ctx.reload) route({ keepScroll: true, quiet: true });
      else fn();
    }, ms)),
  };
  try {
    const nodes = await view(ctx);
    clearTimeout(waiting);
    if (mine !== visit) return;
    const draw = () => {
      if (mine !== visit) return;
      const y = scrollY;
      // Remember which control had the keyboard, to give it back after the redraw
      const held = keepScroll && document.activeElement !== main && main.contains(document.activeElement) ? document.activeElement : null;
      const alike = (from) => [...main.querySelectorAll(from.tagName)].filter((node) => sameControl(node, from));
      const place = held ? alike(held).indexOf(held) : -1;
      main.classList.toggle("enter", !keepScroll);
      main.replaceChildren(...[nodes].flat(Infinity).filter(Boolean));
      if (keepScroll) {
        scrollTo(0, y);
        if (held) {
          const next = alike(held);
          (next[place] ?? next.at(-1) ?? main).focus({ preventScroll: true });
        }
        const tabs = main.querySelector(".tabs");
        if (tabSwitch && tabs?.getBoundingClientRect().top < 0) tabs.scrollIntoView();
      } else {
        scrollTo(0, 0);
        main.focus({ preventScroll: true });
      }
    };
    await (quiet ? draw() : transition(draw));
  } catch (error) {
    clearTimeout(waiting);
    if (mine === visit) main.replaceChildren(el("div", { className: "empty" }, el("h2", { textContent: "That did not load" }), el("p", { textContent: error.message })));
    toast(error.message, true);
  }
}

export async function refreshMe() {
  state.me = await api("/api/me");
  const { user, plan } = state.me;
  // The browser opens and closes the menu: a click outside or Escape shuts it.
  const menu = el("div", { id: "me-menu", className: "me-menu" },
    el("p", { className: "muted", textContent: user.email }),
    link("Account and plan", "#/account", "btn ghost small"),
    button("Sign out", signOut, "btn small"));
  menu.setAttribute("popover", "");
  menu.addEventListener("click", (event) => event.target.closest("a") && menu.hidePopover());
  const me = el("button", { type: "button", className: "me" },
    el("span", {}, el("b", { textContent: user.name }), el("small", { textContent: plan === "open" ? "Early access: all features" : `${plan[0].toUpperCase()}${plan.slice(1)} plan` })),
    icon("right"));
  me.setAttribute("popovertarget", "me-menu");
  $("#sideFoot").replaceChildren(me, menu);
}

[state.config] = await Promise.all([api("/api/config"), refreshMe()]);
addEventListener("hashchange", () => route());
addEventListener("resize", movePill);
document.fonts?.ready.then(movePill);
// On a phone the menu scrolls sideways: keep the focused item in view
$(".side nav").addEventListener("focusin", (event) => event.target.scrollIntoView({ inline: "nearest", block: "nearest" }));
// Cards light up where the pointer is
addEventListener("pointermove", (event) => {
  const card = event.target.closest?.(".glow");
  if (!card) return;
  const box = card.getBoundingClientRect();
  card.style.setProperty("--x", `${event.clientX - box.left}px`);
  card.style.setProperty("--y", `${event.clientY - box.top}px`);
}, { passive: true });
// What was typed on the landing page survives a sign-in that went through another site.
if (!location.hash && sessionStorage.getItem("pending-run")) history.replaceState(null, "", "#/launch");
route();
