// The Rally console: plain browser JavaScript over the platform's /console/api
// routes. The sign-in token lives in localStorage and goes out as a bearer.

const TOKEN = "rally_console_token";
const $ = (id) => document.getElementById(id);
const cents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
const when = (ms) => new Date(ms).toLocaleString();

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

function show(signedIn) {
  $("signed-in").hidden = !signedIn;
  $("signed-out").hidden = signedIn;
  $("sign-out").hidden = !signedIn;
  if (!signedIn) $("who").textContent = "";
}

function describe(row) {
  if (row.kind === "purchase") return "Credit purchase";
  if (row.kind === "fee") return "Purchase fee";
  if (row.kind === "usage") {
    const tokens = `${row.detail.input_tokens ?? 0} in, ${row.detail.output_tokens ?? 0} out`;
    return `${row.detail.kind === "decision" ? "Addressing" : "Model"}: ${row.detail.model} (${tokens})`;
  }
  return row.kind;
}

function cell(text, className) {
  const td = document.createElement("td");
  td.textContent = text;
  if (className) td.className = className;
  return td;
}

async function load() {
  let account;
  try {
    account = await api("/account");
  } catch (error) {
    if (error.status === 401) {
      localStorage.removeItem(TOKEN);
      show(false);
      return;
    }
    throw error;
  }
  show(true);
  $("who").textContent = account.email;
  $("balance").textContent = cents.format(account.balance_usd);
  $("no-credit").hidden = account.balance_usd > 0;
  $("fee").textContent = `Rally keeps ${account.fee_percent}% of each purchase. Model calls are charged at provider cost.`;

  const off = !account.purchase.available;
  $("purchase-off").hidden = !off;
  $("purchase-off").textContent = off
    ? "Purchases are unavailable right now because payments are not set up on this deployment. Keys and usage still work."
    : "";
  for (const input of $("buy").elements) input.disabled = off;

  const active = account.keys.filter((key) => key.revoked_at === null);
  $("no-key").hidden = active.length > 0;
  const keys = $("keys").querySelector("tbody");
  keys.replaceChildren();
  for (const key of account.keys) {
    const row = document.createElement("tr");
    row.append(cell(key.name), cell(`…${key.hint}`), cell(when(key.created_at)));
    const action = document.createElement("td");
    if (key.revoked_at === null) {
      const revoke = document.createElement("button");
      revoke.className = "link";
      revoke.textContent = "Revoke";
      revoke.addEventListener("click", async () => {
        if (!confirm(`Revoke ${key.name}? Requests with it will be refused.`)) return;
        await api(`/keys/${encodeURIComponent(key.id)}`, { method: "DELETE" });
        await load();
      });
      action.append(revoke);
    } else {
      action.textContent = "Revoked";
      action.className = "hint";
    }
    row.append(action);
    keys.append(row);
  }
  $("keys").hidden = account.keys.length === 0;

  const ledger = $("ledger").querySelector("tbody");
  ledger.replaceChildren();
  for (const entry of account.ledger) {
    const row = document.createElement("tr");
    row.append(cell(when(entry.created_at)), cell(describe(entry)), cell(dollars.format(entry.amount_usd), "number"));
    ledger.append(row);
  }
  $("ledger").hidden = account.ledger.length === 0;
  $("no-activity").hidden = account.ledger.length > 0;
}

$("auth").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  const action = event.submitter?.dataset.action ?? "login";
  $("auth-error").textContent = "";
  try {
    const { token } = await api(`/${action}`, { body: { email: form.get("email"), password: form.get("password") } });
    localStorage.setItem(TOKEN, token);
    await load();
  } catch (error) {
    $("auth-error").textContent = error.message;
  }
});

$("sign-out").addEventListener("click", async () => {
  await api("/logout", { method: "POST" }).catch(() => undefined);
  localStorage.removeItem(TOKEN);
  show(false);
});

$("new-key").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = new FormData(event.target).get("name");
  const created = await api("/keys", { body: { name } });
  $("new-key-value").textContent = created.key;
  $("new-key-shown").hidden = false;
  event.target.reset();
  await load();
});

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

$("first-request").textContent = `curl ${location.origin}/v1/responses \\
  -H "Authorization: Bearer $RALLY_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "openai/gpt-4o-mini", "input": "Hello"}'`;

if (new URLSearchParams(location.search).get("purchase") === "done") {
  history.replaceState(null, "", "/");
}
if (localStorage.getItem(TOKEN)) await load();
else show(false);
