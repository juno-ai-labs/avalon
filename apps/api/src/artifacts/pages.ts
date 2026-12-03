/**
 * The pages the artifact serving Worker serves itself.
 *
 * Rally's own HTML, on an artifact's origin, and deliberately tiny: they are
 * served to people who are not yet authorized, or whose page has just broken,
 * and neither is a moment to be loading anything. They carry no script beyond
 * the few lines the redeem bootstrap and Safari's access window cannot do
 * without, no external asset, and no
 * information about what exists behind the URL.
 */

function page(title: string, body: string, extraHead = ""): string {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>${extraHead}
<style>
  :root { color-scheme: light dark; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center;
    font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
    background: Canvas; color: CanvasText; padding: 2rem;
  }
  main { max-width: 28rem; text-align: center; }
  h1 { font-size: 1.05rem; font-weight: 600; margin: 0 0 0.5rem; }
  p { margin: 0; opacity: 0.75; }
</style>
</head><body><main>${body}</main></body></html>`;
}

/**
 * What anyone without Rally-minted access sees.
 *
 * **It says nothing about what is here**, which is the point rather than
 * terseness for its own sake: knowing a URL grants nothing is the house rule
 * for every resource identifier, and a page that distinguished "no such
 * artifact" from "you may not see this one" would turn the URL space into an
 * oracle. A stranger, a viewer whose visibility ended, and a typo all get this.
 */
export function neutralPage(): string {
  return page(
    "Rally",
    "<h1>Open this from Rally</h1>"
    + "<p>This page is part of a Rally Canvas. Open it from the Canvas to view it.</p>",
  );
}

/** What a viewer sees when the model's own server code threw. */
export function plainErrorPage(message: string): string {
  return page("Rally", `<h1>Something went wrong</h1><p>${escapeHtml(message)}</p>`);
}

/** A plain button for the two pages a person taps through in Safari. */
const BUTTON_STYLE = `<style>
  button {
    margin-top: 1rem; font: inherit; font-weight: 600; padding: 0.5rem 1.25rem;
    border-radius: 8px; border: 1px solid currentColor; background: CanvasText; color: Canvas;
    cursor: pointer;
  }
  [hidden] { display: none; }
  #n { margin-top: 0.5rem; }
</style>`;

/**
 * The bootstrap that turns a fragment into a cookie.
 *
 * **The access code arrives in `location.hash`, which a browser never sends to
 * a server.** That is the whole reason this page exists rather than the code
 * riding a query parameter: Cloudflare records whole URLs into the invocation
 * log, the Logpush export, and trace spans, and no redaction in this repository
 * reaches them. Single-use redemption bounds replay, but it cannot keep a
 * secret out of a log, so it is not on its own a compliance story.
 *
 * The page reads the fragment, clears it from the address bar before anything
 * else can observe it, and `POST`s the code in a request body. The endpoint it
 * posts to never serves artifact content, so no artifact document is ever
 * loaded at a location that held the code.
 *
 * **In a frame, it first checks the frame can keep a cookie**, because a
 * redeemed code whose cookie the browser then drops is spent for nothing.
 * Safari blocks every third-party cookie, so a browser client's framed site
 * would open signed out. The check is a probe cookie written and read back in
 * the page, so Chrome and Firefox post at once with no request added. Where
 * the probe is dropped, the page asks for storage access: silently if the
 * browser already granted it, otherwise behind a Continue tap, since
 * `requestStorageAccess` needs one. If Safari refuses without asking (it wants
 * the site used as a top-level page first), the page asks the app around the
 * frame to open `accessPath` as a window; the app chooses where that window
 * goes, not this page. The code waits in this page meanwhile, so a person who
 * takes longer than its lifetime opens the site again from Rally. See
 * `docs/canvas-artifact-access.md`.
 */
export function redeemBootstrapPage(redeemPath: string, accessWindowMessage: string): string {
  return page(
    "Rally",
    '<div id="w"><h1>Opening…</h1><p>One moment.</p></div>'
    + '<div id="a" hidden><h1>Continue to this site</h1>'
    + "<p>Your browser asks before a site in Rally can keep you signed in.</p>"
    + '<button id="b" type="button">Continue</button></div>'
    + '<div id="s" hidden><h1>One more step</h1>'
    + "<p>Your browser needs you to visit this site once on its own first.</p>"
    + '<button id="o" type="button">Open it</button>'
    + '<p id="n" hidden>Choose Done on the page that opened, then come back and choose Continue. '
    + "If nothing opened, allow pop-ups for Rally and try again.</p></div>"
    + `<form id="f" method="POST" action="${redeemPath}"><input type="hidden" name="code" id="c"><input type="hidden" name="return" id="r"></form>`
    + `<script>
(function () {
  var code = location.hash.slice(1);
  // Where to land after redemption. Only a path; the redeem endpoint reduces
  // it to one on this site whatever it holds.
  var back = new URLSearchParams(location.search).get("return");
  // Clear it from the address bar before the POST, so a screenshot or a
  // shoulder-read of the URL bar never holds a live code.
  history.replaceState(null, "", location.pathname);
  if (!code) { location.replace("/"); return; }
  document.getElementById("c").value = code;
  if (back) document.getElementById("r").value = back;
  var form = document.getElementById("f");
  function redeem() { form.submit(); }
  if (window.top === window) { redeem(); return; }
  var probe = "__rally_probe=1";
  var attributes = "; Path=/; Secure; SameSite=None; Partitioned";
  document.cookie = probe + attributes + "; Max-Age=60";
  var kept = document.cookie.indexOf(probe) !== -1;
  document.cookie = "__rally_probe=" + attributes + "; Max-Age=0";
  // A browser with no Storage Access API has nothing better to offer.
  if (kept || !document.requestStorageAccess) { redeem(); return; }
  function show(id) {
    ["w", "a", "s"].forEach(function (each) { document.getElementById(each).hidden = each !== id; });
  }
  document.requestStorageAccess().then(redeem, function () { show("a"); });
  // A refusal here is either Safari wanting a visit first or the person
  // choosing Don't Allow, which the page cannot tell apart: the next step is
  // offered, never taken for them.
  document.getElementById("b").onclick = function () {
    document.requestStorageAccess().then(redeem, function () { show("s"); });
  };
  // Posted inside this click, so the app's window.open runs while the
  // person's tap still counts. Only the type crosses: the app opens its own
  // fixed URL, and loads this frame again from a fresh code when it is back.
  document.getElementById("o").onclick = function () {
    window.parent.postMessage({ type: ${JSON.stringify(accessWindowMessage)} }, "*");
    document.getElementById("n").hidden = false;
  };
})();
</script>`,
    BUTTON_STYLE,
  );
}

/**
 * Safari's one-time window. Opened top-level by the Rally app when Safari
 * refused a frame storage access without asking: tapping Done here is the
 * top-level use of the artifact domain Safari wants first. It names nothing
 * about any artifact and is the same page on every host.
 */
export function storageAccessPage(): string {
  return page(
    "Rally",
    "<h1>Almost there</h1>"
    + "<p>Choose Done, then go back to the site in Rally and choose Continue.</p>"
    + '<button id="d" type="button">Done</button>'
    + '<p id="x" hidden>You can close this page.</p>'
    + `<script>
document.getElementById("d").onclick = function () {
  window.close();
  document.getElementById("x").hidden = false;
};
</script>`,
    BUTTON_STYLE,
  );
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
