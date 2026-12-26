// Motion and the start form. The page reads fine without it.
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
document.documentElement.classList.add("js");

// Positions on the sticker ring (set from script because the CSP forbids style attributes).
for (const node of document.querySelectorAll("[style-i]")) node.style.setProperty("--i", node.getAttribute("style-i"));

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
for (const node of document.querySelectorAll(".reveal, .pile")) seen.observe(node);

// The two words slide out from behind the phone as the section arrives.
const split = document.querySelector(".split");
let queued = false;
function onScroll() {
  queued = false;
  if (still) return;
  const top = split.getBoundingClientRect().top;
  split.style.setProperty("--open", Math.min(1, Math.max(0, (innerHeight - top) / (innerHeight * 0.85))).toFixed(3));
}
addEventListener("scroll", () => {
  if (!queued) requestAnimationFrame(onScroll);
  queued = true;
}, { passive: true });
onScroll();

// Screens rotate on their own, pause while pointed at, and respond to clicks.
const screens = [...document.querySelectorAll(".scr")];
const dots = [...document.querySelectorAll(".dots button")];
const carousel = document.querySelector(".carousel");
let front = 1;
let held = false;
function showScreen(index) {
  front = (index + screens.length) % screens.length;
  screens.forEach((node, i) => (node.dataset.pos = String((i - front + 4) % 3)));
  dots.forEach((dot, i) => dot.setAttribute("aria-current", String(i === front)));
}
screens.forEach((node, i) => (node.onclick = () => showScreen(i)));
dots.forEach((dot, i) => (dot.onclick = () => showScreen(i)));
carousel.onpointerenter = () => (held = true);
carousel.onpointerleave = () => (held = false);
if (!still) setInterval(() => held || document.hidden || showScreen(front + 1), 3600);
showScreen(1);

// Keep what was typed through sign-up.
let signedIn = false;
document.getElementById("start").onsubmit = (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  // "go" asks the app to start at once: the visitor has already pressed Analyze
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
