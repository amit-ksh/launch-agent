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
}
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

const problems = { expired: "That sign-in expired. Try again.", failed: "Sign-in did not work. Try again.", unverified: "Verify your email address first.", invite: "To create an account, enter the invite code and continue." };
fail(problems[new URLSearchParams(location.search).get("error")] ?? "");
apply();

const config = await (await fetch("/api/config")).json();
if (config.signedIn) location.replace("/app");
if (config.invite) $("invite").dataset.needed = "1";
if (config.signIn === "workos") {
  form.hidden = true;
  $("sso").hidden = false;
  // Someone with an account just presses Continue. The code box is for those making one.
  const asking = new URLSearchParams(location.search);
  const creating = asking.get("mode") === "signup" || asking.get("error") === "invite";
  $("ssoInviteRow").hidden = !(config.invite && creating);
  $("ssoNew").hidden = !(config.invite && !creating);
  $("ssoNew").onclick = () => {
    $("ssoInviteRow").hidden = false;
    $("ssoNew").hidden = true;
    $("ssoInvite").focus();
  };
  // A link rather than a form: the page's security rules stop a form being redirected to another site.
  $("ssoInvite").oninput = () => ($("workos").href = `/auth/workos?${new URLSearchParams({ invite: $("ssoInvite").value })}`);
  document.querySelector(".tabs").hidden = true;
  $("title").textContent = "Sign in";
}
apply();
if (config.signIn === "workos") $("title").textContent = "Sign in";
