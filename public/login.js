const $ = (id) => document.getElementById(id);
const form = $("form");
let mode = new URLSearchParams(location.search).get("mode") === "signup" ? "signup" : "signin";

function apply() {
  const signup = mode === "signup";
  $("title").textContent = signup ? "Make some noise" : "Welcome back";
  $("submit").textContent = signup ? "Create account" : "Sign in";
  form.password.autocomplete = signup ? "new-password" : "current-password";
  for (const node of document.querySelectorAll(".signup:not(#invite)")) node.hidden = !signup;
  $("invite").hidden = !(signup && $("invite").dataset.needed);
  $("tab-signin").setAttribute("aria-selected", String(!signup));
  $("tab-signup").setAttribute("aria-selected", String(signup));
  if (sso) sso(signup);
}
/** With WorkOS: set once the server says so, then redraws its part for the chosen tab */
let sso;
const fail = (message) => {
  $("error").textContent = message;
  $("error").hidden = !message;
};
$("tab-signin").onclick = () => ((mode = "signin"), fail(""), apply());
$("tab-signup").onclick = () => ((mode = "signup"), fail(""), apply());
$("peek").onclick = () => {
  const show = form.password.type === "password";
  form.password.type = show ? "text" : "password";
  $("peek").textContent = show ? "Hide" : "Show";
  $("peek").setAttribute("aria-pressed", String(show));
};

form.onsubmit = async (event) => {
  event.preventDefault();
  fail("");
  $("submit").setAttribute("aria-busy", "true");
  try {
    const res = await fetch(`/api/auth/${mode === "signup" ? "signup" : "login"}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form))),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Something went wrong");
    location.href = sessionStorage.getItem("pending-run") ? "/app#/launch" : "/app";
  } catch (error) {
    fail(error.message);
    $("submit").removeAttribute("aria-busy");
  }
};

const problems = { expired: "That sign-in expired. Try again.", failed: "Sign-in did not work. Try again.", unverified: "Verify your email address first.", invite: "To create an account, enter the invite code and continue.", badinvite: "That invite code is not right." };
fail(problems[new URLSearchParams(location.search).get("error")] ?? "");
apply();

const config = await (await fetch("/api/config")).json();
if (config.signedIn) location.replace("/app");
if (config.invite) $("invite").dataset.needed = "1";
if (config.signIn === "workos") {
  form.hidden = true;
  $("sso").hidden = false;
  // Signing in needs no code. Creating an account does, and WorkOS's own page cannot ask for it.
  sso = (signup) => {
    const needed = signup && config.invite;
    $("ssoInviteRow").hidden = !needed;
    // A link rather than a form: the page's security rules stop a form being redirected to another site.
    const query = new URLSearchParams({ screen: signup ? "sign-up" : "sign-in", ...(needed ? { invite: $("ssoInvite").value } : {}) });
    $("workos").href = `/auth/workos?${query}`;
    $("workos").textContent = signup ? "Create account" : "Sign in";
  };
  $("ssoInvite").oninput = () => (fail(""), sso(true));
  $("workos").onclick = (event) => {
    if ($("ssoInviteRow").hidden || $("ssoInvite").value.trim()) return;
    event.preventDefault();
    fail("Enter your invite code");
    $("ssoInvite").focus();
  };
}
apply();
