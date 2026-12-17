// The Rally landing page and console: plain browser JavaScript over the
// platform's /console/api routes. The sign-in token lives in localStorage and
// goes out as a bearer. Routes are hashes: "#/" is the landing page and
// "#/settings/<tab>" the settings area.

const TOKEN = "rally_console_token";
const THEME = "rally_theme";
const TABS = ["credits", "keys", "activity", "account"];
const $ = (id) => document.getElementById(id);
const cents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const precise = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
const count = new Intl.NumberFormat("en-US");
const day = (ms) => new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
const moment = (ms) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

let account = null;
let afterSignIn = null;

async function api(path, { method, body } = {}) {
  const token = localStorage.getItem(TOKEN);
  const response = await fetch(`/console/api${path}`, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error?.message ?? `The console answered ${response.status}.`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function cell(text, className) {
  const td = document.createElement("td");
  td.textContent = text;
  if (className) td.className = className;
  return td;
}

function request(origin) {
  return `curl ${origin}/v1/responses \\
  -H "Authorization: Bearer $RALLY_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "openai/gpt-4o-mini",
    "participants": [{"id": "p_maya", "name": "Maya"}, {"id": "p_theo", "name": "Theo"}],
    "addressing": {"agent_name": "Atlas"},
    "input": [{"role": "user", "author": "p_maya", "content": "Atlas, what is 17 times 23?"}]
  }'`;
}

// --- Theme -----------------------------------------------------------------

function applyTheme(choice) {
  document.documentElement.style.colorScheme = choice === "system" ? "" : choice;
  for (const button of document.querySelectorAll("[data-theme]")) {
    button.setAttribute("aria-checked", String(button.dataset.theme === choice));
  }
}

for (const button of document.querySelectorAll("[data-theme]")) {
  button.setAttribute("role", "radio");
  button.addEventListener("click", () => {
    localStorage.setItem(THEME, button.dataset.theme);
    applyTheme(button.dataset.theme);
  });
}
applyTheme(localStorage.getItem(THEME) ?? "system");

// --- Routing -----------------------------------------------------------------

function route() {
  const match = location.hash.match(/^#\/settings\/(\w+)/);
  const tab = match && TABS.includes(match[1]) ? match[1] : null;
  if (match && !account) {
    openAuth("login", location.hash);
    history.replaceState(null, "", "#/");
  }
  const inSettings = tab !== null && account !== null;
  $("landing").hidden = inSettings;
  $("settings").hidden = !inSettings;
  for (const link of document.querySelectorAll("[data-tab]")) {
    link.classList.toggle("on", link.dataset.tab === tab);
  }
  for (const panel of document.querySelectorAll("[data-panel]")) {
    panel.hidden = panel.dataset.panel !== tab;
  }
  if (!inSettings && location.hash.startsWith("#") && !location.hash.startsWith("#/")) {
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
  } else {
    window.scrollTo(0, 0);
  }
}

window.addEventListener("hashchange", route);

// --- Account ---------------------------------------------------------------

function showNav() {
  $("nav-out").hidden = account !== null;
  $("nav-in").hidden = account === null;
  if (account) {
    $("nav-balance").textContent = cents.format(account.balance_usd);
    $("nav-avatar").textContent = account.email.slice(0, 1).toUpperCase();
  }
}

function describeUsage(row) {
  return row.detail.kind === "decision" ? "Addressing" : "Conversation";
}

function render() {
  showNav();
  if (!account) return;

  $("fee-percent").textContent = String(account.fee_percent);
  $("balance").textContent = cents.format(account.balance_usd);
  $("no-credit").hidden = account.balance_usd > 0;
  $("email").textContent = account.email;

  const off = !account.purchase.available;
  $("purchase-off").hidden = !off;
  for (const input of $("buy").querySelectorAll("button, input")) input.disabled = off;
  updateSum();

  const purchases = account.ledger.filter((row) => row.kind === "purchase" || row.kind === "fee");
  const purchaseRows = $("purchases").querySelector("tbody");
  purchaseRows.replaceChildren();
  for (const row of purchases) {
    const tr = document.createElement("tr");
    tr.append(cell(day(row.created_at)), cell(row.kind === "purchase" ? "Credit purchase" : "Fee"), cell(cents.format(row.amount_usd), "number"));
    purchaseRows.append(tr);
  }
  $("purchases").hidden = purchases.length === 0;
  $("no-purchases").hidden = purchases.length > 0;

  const active = account.keys.filter((key) => key.revoked_at === null);
  $("no-key").hidden = active.length > 0;
  const keyRows = $("keys").querySelector("tbody");
  keyRows.replaceChildren();
  for (const key of account.keys) {
    const tr = document.createElement("tr");
    const status = cell(key.revoked_at === null ? "Active" : "Revoked", key.revoked_at === null ? "status ok" : "status off");
    tr.append(cell(key.name), cell(`rk_live_…${key.hint}`, "mono"), cell(day(key.created_at)), status);
    const action = document.createElement("td");
    action.className = "number";
    if (key.revoked_at === null) {
      const revoke = document.createElement("button");
      revoke.className = "link danger";
      revoke.textContent = "Revoke";
      revoke.addEventListener("click", async () => {
        if (!confirm(`Revoke ${key.name}? Requests with it will be refused.`)) return;
        await api(`/keys/${encodeURIComponent(key.id)}`, { method: "DELETE" });
        await load();
      });
      action.append(revoke);
    }
    tr.append(action);
    keyRows.append(tr);
  }
  $("keys").hidden = account.keys.length === 0;

  const usage = account.ledger.filter((row) => row.kind === "usage");
  const usageRows = $("activity").querySelector("tbody");
  usageRows.replaceChildren();
  let total = 0;
  for (const row of usage) {
    total += row.amount_usd;
    const tr = document.createElement("tr");
    tr.append(
      cell(moment(row.created_at)),
      cell(row.detail.model ?? "", "mono"),
      cell(describeUsage(row)),
      cell(count.format(row.detail.input_tokens ?? 0), "number"),
      cell(count.format(row.detail.output_tokens ?? 0), "number"),
      cell(precise.format(Math.abs(row.amount_usd)), "number"),
    );
    usageRows.append(tr);
  }
  $("activity-total").textContent = precise.format(Math.abs(total));
  $("activity").hidden = usage.length === 0;
  $("no-activity").hidden = usage.length > 0;
}

async function load() {
  try {
    account = await api("/account");
  } catch (error) {
    if (error.status !== 401) throw error;
    localStorage.removeItem(TOKEN);
    account = null;
  }
  render();
  route();
}

// --- Sign in ---------------------------------------------------------------

let authMode = "login";

function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === "signup";
  $("auth-title").textContent = signup ? "Create your account" : "Sign in";
  $("auth-submit").textContent = signup ? "Create account" : "Sign in";
  $("auth").elements.password.autocomplete = signup ? "new-password" : "current-password";
  $("auth-error").textContent = "";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "link";
  toggle.textContent = signup ? "Sign in" : "Create one";
  toggle.addEventListener("click", () => setAuthMode(signup ? "login" : "signup"));
  $("auth-switch").replaceChildren(signup ? "Have an account? " : "New to Rally? ", toggle);
}

function openAuth(mode, next) {
  afterSignIn = next;
  setAuthMode(mode);
  $("auth-dialog").showModal();
}

for (const button of document.querySelectorAll("[data-open]")) {
  button.addEventListener("click", () => {
    if (account) location.hash = "#/settings/keys";
    else openAuth(button.dataset.open, "#/settings/keys");
  });
}

for (const button of document.querySelectorAll("[data-close]")) {
  button.addEventListener("click", () => button.closest("dialog").close());
}

$("auth").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  $("auth-error").textContent = "";
  try {
    const { token } = await api(`/${authMode}`, { body: { email: form.get("email"), password: form.get("password") } });
    localStorage.setItem(TOKEN, token);
    $("auth-dialog").close();
    event.target.reset();
    await load();
    location.hash = afterSignIn ?? "#/settings/credits";
  } catch (error) {
    $("auth-error").textContent = error.message;
  }
});

$("sign-out").addEventListener("click", async () => {
  await api("/logout", { method: "POST" }).catch(() => undefined);
  localStorage.removeItem(TOKEN);
  account = null;
  render();
  location.hash = "#/";
});

// --- Keys ------------------------------------------------------------------

$("create-key").addEventListener("click", () => {
  $("new-key").hidden = false;
  $("new-key-shown").hidden = true;
  $("key-dialog").showModal();
});

$("new-key").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = new FormData(event.target).get("name");
  const created = await api("/keys", { body: { name } });
  $("new-key-value").textContent = created.key;
  $("new-key").hidden = true;
  $("new-key-shown").hidden = false;
  event.target.reset();
  await load();
});

$("copy-key").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("new-key-value").textContent);
  $("copy-key").textContent = "Copied";
  setTimeout(() => ($("copy-key").textContent = "Copy"), 1500);
});

$("key-dialog").addEventListener("close", () => {
  $("new-key-value").textContent = "";
});

// --- Credits ---------------------------------------------------------------

function updateSum() {
  const amount = Number($("buy").elements.dollars.value);
  const fee = account ? account.fee_percent : 0;
  if (!(amount > 0)) {
    $("sum").textContent = "";
    return;
  }
  const kept = (amount * fee) / 100;
  $("sum").textContent = `You pay ${cents.format(amount)}. Fee ${cents.format(kept)}. You get ${cents.format(amount - kept)} in credits.`;
  for (const chip of document.querySelectorAll("[data-amount]")) {
    chip.classList.toggle("on", Number(chip.dataset.amount) === amount);
  }
}

for (const chip of document.querySelectorAll("[data-amount]")) {
  chip.addEventListener("click", () => {
    $("buy").elements.dollars.value = chip.dataset.amount;
    updateSum();
  });
}
$("buy").elements.dollars.addEventListener("input", updateSum);

$("buy").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("buy-error").textContent = "";
  const amount = Number(new FormData(event.target).get("dollars"));
  try {
    const { url } = await api("/checkout", { body: { amount_cents: Math.round(amount * 100) } });
    location.assign(url);
  } catch (error) {
    $("buy-error").textContent = error.message;
  }
});

// --- Start -----------------------------------------------------------------

$("landing-request").textContent = request(location.origin);
$("first-request").textContent = request(location.origin);

if (location.search) history.replaceState(null, "", `/${location.hash}`);
if (localStorage.getItem(TOKEN)) await load();
else {
  render();
  route();
}
