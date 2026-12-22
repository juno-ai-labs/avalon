// The Rally landing page and console: plain browser JavaScript over the
// platform's /console/api routes. The sign-in token lives in localStorage and
// goes out as a bearer. "/" is the landing page and "/settings/<tab>" the
// settings area, both served as index.html.

const TOKEN = "rally_console_token";
const THEME = "rally_theme";
const TABS = ["credits", "keys", "activity", "account"];
const $ = (id) => document.getElementById(id);
const cents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const precise = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
const count = new Intl.NumberFormat("en-US");
const day = (ms) => new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
const moment = (ms) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

// The sign-in this browser asked for and has not finished (its secret, and the
// email last mailed), and where to go after. Kept in localStorage because the mailed link opens in a new tab.
const PENDING = "rally_sign_in";
const NEXT = "rally_sign_in_next";

let account = null;
// Counts the reads of the account, so an older answer never replaces a newer one.
let lastRead = 0;
let lastShown = 0;
// The route on screen. Showing it again with fresh numbers leaves the scroll alone.
let routed = null;

async function api(path, { method, body } = {}) {
  const token = localStorage.getItem(TOKEN);
  const response = await fetch(`/console/api${path}`, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch((error) => {
    // A success cut off partway is a failure, not an empty answer.
    if (response.ok) throw error;
    return {};
  });
  if (!response.ok) {
    const error = new Error(data.error?.message ?? `The console answered ${response.status}.`);
    error.status = response.status;
    error.code = data.error?.code;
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
    "model": "deepseek/deepseek-v4.1-flash-1214",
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

// A link Rally mailed: "#/sign-in?token=...". The token is in the fragment, so
// it never reaches a server log.
async function openLink() {
  const link = location.hash.match(/^#\/sign-in\?token=([^&]+)/);
  if (!link) return false;
  history.replaceState(null, "", "/");
  try {
    const opened = await api("/sign-in/open", { body: { token: decodeURIComponent(link[1]), request: pending()?.request } });
    if (opened.token) await signedIn(opened);
    else {
      openedLink = decodeURIComponent(link[1]);
      openAuth("show");
    }
  } catch (error) {
    // Someone signed in may think this link was for the account they see.
    openAuth("ask", { error: account ? `${error.message} This browser is signed in as ${account.email}.` : error.message });
  }
  return true;
}

const here = () => location.pathname + location.hash;

function route() {
  // Settings pages were at "#/settings/<tab>" until 2026-12, and those links still open.
  const old = location.hash.match(/^#(\/settings\/\w+|\/$)/);
  if (old) history.replaceState(null, "", old[1]);
  const match = location.pathname.match(/^\/settings(?:\/([^/]+))?/);
  const tab = match ? (TABS.includes(match[1]) ? match[1] : "credits") : null;
  if (match && !account) {
    localStorage.setItem(NEXT, `/settings/${tab}`);
    openAuth("ask");
    history.replaceState(null, "", "/");
  }
  const inSettings = tab !== null && account !== null;
  $("landing").hidden = inSettings;
  document.documentElement.dataset.view = inSettings ? "settings" : "landing";
  $("settings").hidden = !inSettings;
  for (const link of document.querySelectorAll("[data-tab]")) {
    link.classList.toggle("on", link.dataset.tab === tab);
  }
  for (const panel of document.querySelectorAll("[data-panel]")) {
    panel.hidden = panel.dataset.panel !== tab;
  }
  if (routed === here()) return;
  routed = here();
  if (!inSettings && location.hash) {
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
  } else {
    window.scrollTo(0, 0);
  }
}

/** Opens a page of the console without loading the document again. */
function go(path) {
  if (path !== here()) history.pushState(null, "", path);
  else if (path === "/") window.scrollTo(0, 0);
  route();
  return refresh();
}

// Back, forward, and a new fragment, which a mailed link pasted into this tab is.
window.addEventListener("popstate", async () => {
  if (await openLink()) return;
  route();
  await refresh();
});

document.addEventListener("click", (event) => {
  const link = event.target.closest("a[href]");
  if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (link.origin !== location.origin || !/^\/(settings\/\w+)?$/.test(link.pathname)) return;
  // A section of the page already open is the browser's to scroll to.
  if (link.hash && link.pathname === location.pathname) return;
  event.preventDefault();
  go(link.pathname + link.hash);
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refresh();
});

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
  return { decision: "Addressing", compaction: "Compaction" }[row.detail.kind] ?? "Conversation";
}

function render() {
  showNav();
  if (!account) return;

  $("fee-percent").textContent = String(account.fee_percent);
  $("balance").textContent = cents.format(account.balance_usd);
  $("no-credit").hidden = account.balance_usd > 0;
  $("email").textContent = account.email;
  $("credits-email").textContent = account.email;

  const off = !account.purchase.available;
  $("purchase-off").hidden = account.purchase.available;
  for (const input of $("buy").querySelectorAll("button, input")) input.disabled = off;
  updateSum();

  const PAYMENTS = { purchase: "Credit purchase", fee: "Fee", refund: "Refund", dispute: "Disputed payment", dispute_won: "Dispute won", grant: "Credit from Juno" };
  const purchases = account.ledger.filter((row) => row.kind in PAYMENTS);
  const purchaseRows = $("purchases").querySelector("tbody");
  purchaseRows.replaceChildren();
  for (const row of purchases) {
    const tr = document.createElement("tr");
    tr.append(cell(day(row.created_at)), cell(PAYMENTS[row.kind], "wrap"), cell(cents.format(row.amount_usd), "number"));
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
    tr.append(cell(key.name, "wrap"), cell(`rk_live_…${key.hint}`, "mono"), cell(day(key.created_at)), status);
    const action = document.createElement("td");
    action.className = "number";
    if (key.revoked_at === null) {
      const revoke = document.createElement("button");
      revoke.className = "link danger";
      revoke.textContent = "Revoke";
      revoke.addEventListener("click", async () => {
        if (!confirm(`Revoke ${key.name}? Requests with it will be refused.`)) return;
        let failed = null;
        try {
          await api(`/keys/${encodeURIComponent(key.id)}`, { method: "DELETE" });
        } catch (error) {
          failed = error;
        }
        await refresh();
        // A lost answer may still have revoked it, so the list decides.
        if (failed && !account?.keys.find(({ id }) => id === key.id)?.revoked_at) {
          alert(`Rally did not confirm that ${key.name} is revoked, so it may still work. ${failed.message}`);
        }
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
      cell(row.detail.model ?? "", "mono wrap"),
      cell(describeUsage(row)),
      cell(count.format(row.detail.input_tokens ?? 0), "number"),
      cell(count.format(row.detail.output_tokens ?? 0), "number"),
      cell(row.detail.cost_missing && row.amount_usd === 0 ? "Not reported" : precise.format(Math.abs(row.amount_usd)), "number"),
    );
    usageRows.append(tr);
  }
  $("activity-total").textContent = precise.format(Math.abs(total));
  $("activity").hidden = usage.length === 0;
  $("no-activity").hidden = usage.length > 0;
}

async function load() {
  const token = localStorage.getItem(TOKEN);
  const read = ++lastRead;
  let loaded = null;
  try {
    loaded = await api("/account");
  } catch (error) {
    if (error.status !== 401) {
      if (read < lastShown) return;
      throw error;
    }
  }
  // Another tab changed who is signed in meanwhile, so this answer is not theirs.
  if (localStorage.getItem(TOKEN) !== token) return load();
  if (read < lastShown) return;
  lastShown = read;
  if (!loaded) localStorage.removeItem(TOKEN);
  account = loaded;
  // A newer read may have failed already, and its notice still holds.
  if (read === lastRead) $("out-of-date").hidden = true;
  render();
  route();
}

/** Reads the account again for the settings page on screen, and says so there if that fails. */
async function refresh() {
  if (!account || $("settings").hidden) return;
  try {
    await load();
  } catch (error) {
    console.error(error);
    $("out-of-date").hidden = false;
  }
}

// --- Sign in ---------------------------------------------------------------

const AUTH_STEPS = {
  ask: { title: "Sign in or sign up", submit: "Mail me a link" },
  sent: { title: "Check your inbox", submit: "Sign in" },
  show: { title: "Finish in the other browser", submit: "Show my code" },
  shown: { title: "Your sign-in code" },
};

let authStep = "ask";
// The mailed link this browser opened without having asked for it.
let openedLink = "";

const pending = () => JSON.parse(localStorage.getItem(PENDING) ?? "null");

function switchLink(label, step) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "link";
  button.textContent = label;
  button.addEventListener("click", () => openAuth(step));
  return button;
}

function openAuth(step, { code = "", error = "" } = {}) {
  if (step === "sent" && !pending()) return openAuth("ask", { error: "This sign-in has ended. Ask for a new link." });
  authStep = step;
  const form = $("auth");
  const sentTo = pending()?.email;
  $("auth-title").textContent = AUTH_STEPS[step].title;
  $("auth-submit").textContent = AUTH_STEPS[step].submit ?? "";
  $("auth-submit").hidden = step === "shown";
  $("auth-error").textContent = error;
  $("auth-email").hidden = step !== "ask";
  form.elements.email.disabled = step !== "ask";
  $("auth-terms").hidden = step !== "ask" && step !== "show";
  $("auth-code").hidden = step !== "sent";
  form.elements.code.disabled = step !== "sent";
  form.elements.code.value = "";
  $("auth-shown").hidden = step !== "shown";
  $("auth-shown").textContent = `${code.slice(0, 3)} ${code.slice(3)}`;
  $("auth-note").textContent = {
    ask: "",
    sent: `Rally mailed a link to ${sentTo}. Open it in this browser and you are signed in. If it opens somewhere else, type the code it shows here.`,
    show: "You asked to sign in from another browser, or through an agent. Show the code to finish there. It gives full use of the Rally account for this email, its keys and credit included. If you did not ask, close this page.",
    shown: "Type this code in the browser where you asked to sign in, or give it to the agent you asked to sign in for you. Give it to no one else.",
  }[step];
  if (step === "sent") $("auth-switch").replaceChildren(switchLink("Send another link", "ask"));
  else if (step === "show" || step === "shown") $("auth-switch").replaceChildren(switchLink("Sign in on this browser instead", "ask"));
  else $("auth-switch").replaceChildren(...(sentTo ? [switchLink("Enter a code", "sent")] : []));
  if (!$("auth-dialog").open) $("auth-dialog").showModal();
  if (step === "ask") form.elements.email.focus();
  if (step === "sent") form.elements.code.focus();
  if (step === "show") $("auth-submit").focus();
  if (step === "shown") $("auth-shown").focus();
}

/** To where the person was headed. Reads no account, since it was read a moment ago. */
function goOn() {
  history.pushState(null, "", localStorage.getItem(NEXT) ?? "/settings/credits");
  route();
}

/** Keeps a finished sign-in and goes on to where the person was headed. */
async function signedIn({ token, created }) {
  // A new account's next step is buying credits. Written before the token,
  // whose change tells this browser's other tabs to follow to the same place.
  if (created) localStorage.setItem(NEXT, "/settings/credits");
  localStorage.setItem(TOKEN, token);
  localStorage.removeItem(PENDING);
  try {
    await load();
  } catch {
    throw new Error("You are signed in, but the console did not load. Reload the page.");
  }
  $("auth-dialog").close();
  goOn();
}

// Another tab of this browser signed in or out. Show the same account here,
// since every request reads the shared token, and go on if this tab waited.
window.addEventListener("storage", async (event) => {
  if (event.key !== TOKEN) return;
  const waiting = $("auth-dialog").open;
  try {
    await load();
  } catch {
    account = null;
    render();
    route();
    openAuth("ask", { error: "Another tab changed who is signed in, and the console did not load. Reload the page." });
    return;
  }
  if (!waiting || !account) return;
  $("auth-dialog").close();
  goOn();
});

for (const button of document.querySelectorAll("[data-open]")) {
  button.addEventListener("click", () => {
    if (account) {
      go("/settings/keys");
      return;
    }
    localStorage.setItem(NEXT, "/settings/keys");
    openAuth("ask");
  });
}

for (const button of document.querySelectorAll("[data-close]")) {
  button.addEventListener("click", () => button.closest("dialog").close());
}

$("auth").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  $("auth-error").textContent = "";
  $("auth-submit").disabled = true;
  try {
    if (authStep === "sent" && !pending()) {
      // Another tab ended this sign-in, or it worked and the console did not load.
      if (localStorage.getItem(TOKEN)) location.reload();
      else openAuth("sent");
      return;
    }
    if (authStep === "ask") {
      const email = form.get("email");
      const asked = await api("/sign-in", { body: { email, request: pending()?.request } });
      localStorage.setItem(PENDING, JSON.stringify({ request: asked.request, email }));
      if ($("auth-dialog").open) openAuth("sent");
    } else if (authStep === "show") {
      openAuth("shown", await api("/sign-in/show-code", { body: { token: openedLink } }));
    } else {
      await signedIn(await api("/sign-in/code", { body: { request: pending()?.request, code: form.get("code") } }));
      event.target.reset();
    }
  } catch (error) {
    // A sign-in out of guesses, or too old, needs a new link.
    if (error.code === "sign_in_ended") {
      localStorage.removeItem(PENDING);
      openAuth("ask", { error: error.message });
    } else if (error.code === "link_invalid") {
      openAuth("ask", { error: error.message });
    } else {
      $("auth-error").textContent = error.message;
    }
  } finally {
    $("auth-submit").disabled = false;
  }
});

for (const [id, path] of [["sign-out", "/logout"], ["sign-out-everywhere", "/logout/everywhere"]]) {
  $(id).addEventListener("click", async () => {
    let ended = true;
    try {
      await api(path, { method: "POST" });
    } catch (error) {
      // Leaving this browser works regardless. Ending the others has to be true.
      ended = path === "/logout";
      if (!ended && error.status !== 401) return alert(error.message);
    }
    localStorage.removeItem(TOKEN);
    localStorage.removeItem(NEXT);
    account = null;
    render();
    go("/");
    if (!ended) openAuth("ask", { error: "This browser's sign-in had already ended, so no other was. Sign in again to end the others." });
  });
}

// --- Keys ------------------------------------------------------------------

$("create-key").addEventListener("click", () => {
  $("new-key-error").textContent = "";
  $("new-key").hidden = false;
  $("new-key-shown").hidden = true;
  $("key-dialog").showModal();
});

$("new-key").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = new FormData(event.target).get("name");
  $("new-key-error").textContent = "";
  // A second click would make a second key.
  event.submitter.disabled = true;
  let created;
  try {
    created = await api("/keys", { body: { name } });
  } catch (error) {
    // With no answer the key may exist, and nobody can see its value now.
    $("new-key-error").textContent = error.status
      ? error.message
      : `Rally did not confirm the key was made. If it is in your list, revoke it and make another. ${error.message}`;
    if (error.status !== 401) await refresh();
    return;
  } finally {
    event.submitter.disabled = false;
  }
  $("new-key-value").textContent = created.key;
  $("new-key").hidden = true;
  $("new-key-shown").hidden = false;
  event.target.reset();
  await refresh();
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
  $("sum").textContent = `${cents.format(amount)} plus any sales tax, worked out at checkout. Fee ${cents.format(kept)}. You get ${cents.format(amount - kept)} in credits.`;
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

if (location.search) history.replaceState(null, "", here());
let loadFailed = false;
try {
  if (localStorage.getItem(TOKEN)) await load();
} catch {
  loadFailed = true;
}
if (!account) {
  render();
  route();
}
if (!(await openLink()) && loadFailed) openAuth("ask", { error: "The console did not load. Reload the page." });
