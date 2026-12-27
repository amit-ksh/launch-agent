// Motion, the example tabs and the start form. The page reads fine without it.
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
document.documentElement.classList.add("js");

const seen = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("in");
      seen.unobserve(entry.target);
    }
  },
  { threshold: 0.15, rootMargin: "0px 0px -5% 0px" },
);
for (const node of document.querySelectorAll(".reveal")) seen.observe(node);

// The phone's examples take turns until someone picks one.
const tabs = [...document.querySelectorAll(".seg button")];
const stage = document.querySelector(".stage");
let current = 0;
let held = false;
let chosen = false;
function show(index) {
  current = index % tabs.length;
  tabs.forEach((tab, i) => {
    tab.setAttribute("aria-pressed", String(i === current));
    document.getElementById(`pane-${tab.dataset.pane}`).hidden = i !== current;
  });
}
tabs.forEach((tab, i) => (tab.onclick = () => ((chosen = true), show(i))));
stage.onpointerenter = () => (held = true);
stage.onpointerleave = () => (held = false);
if (!still) setInterval(() => held || chosen || document.hidden || show(current + 1), 4200);

// Keep what was typed through sign-up.
let signedIn = false;
document.getElementById("start").onsubmit = (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  // "go" asks the app to start at once: the visitor has already asked for it here
  sessionStorage.setItem("pending-run", JSON.stringify({ repo: form.get("repo"), appUrl: form.get("appUrl"), go: true }));
  location.href = signedIn ? "/app#/launch" : "/login?mode=signup";
};

fetch("/api/config")
  .then((res) => res.json())
  .then((config) => {
    signedIn = config.signedIn;
    if (signedIn) {
      document.querySelector(".signin").hidden = true;
      for (const link of document.querySelectorAll('a[href^="/login"]')) link.href = "/app";
      document.querySelector("nav .btn").textContent = "Open app";
    }
    document.getElementById("priceNote").textContent = config.billing
      ? "Cancel any time from your account."
      : "Payments are not switched on yet. These are the planned prices, and early access is free.";
  })
  .catch(() => {});
