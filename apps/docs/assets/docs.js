// The documentation site's behavior: theme, language tabs, copy buttons,
// search, the narrow-screen menu and the "on this page" list. Every page is
// complete without it.

const root = document.documentElement;
const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];

/* --- Theme, shared with the console --- */

function showTheme(choice) {
  root.style.colorScheme = { light: "light", dark: "dark" }[choice] ?? "light dark";
  for (const button of $$("[data-theme]")) button.setAttribute("aria-checked", String(button.dataset.theme === choice));
}

showTheme(localStorage.getItem("rally_theme") ?? "system");
for (const button of $$("[data-theme]")) {
  button.addEventListener("click", () => {
    localStorage.setItem("rally_theme", button.dataset.theme);
    showTheme(button.dataset.theme);
  });
}

/* --- Language: one choice for every sample on the site --- */

function showLanguage(language) {
  root.dataset.lang = language;
  for (const button of $$("[data-set-lang]")) button.setAttribute("aria-selected", String(button.dataset.setLang === language));
}

showLanguage(root.dataset.lang);
for (const button of $$("[data-set-lang]")) {
  button.addEventListener("click", () => {
    // Samples differ in length, so hold the one clicked where it is.
    const before = button.getBoundingClientRect().top;
    localStorage.setItem("rally_docs_lang", button.dataset.setLang);
    showLanguage(button.dataset.setLang);
    window.scrollBy({ top: button.getBoundingClientRect().top - before, behavior: "instant" });
  });
}

/* --- Copy --- */

async function copy(button, text) {
  const label = (button.dataset.label ??= button.textContent);
  try {
    await navigator.clipboard.writeText(await text);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Copy failed";
  }
  setTimeout(() => (button.textContent = label), 1600);
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if ("copy" in button.dataset) {
    const shown = $$("pre", button.closest(".codeblock")).find((pre) => pre.offsetParent !== null);
    copy(button, shown.textContent);
  } else if (button.dataset.copyText) {
    copy(button, button.dataset.copyText);
  } else if (button.dataset.copyPage) {
    copy(button, fetch(button.dataset.copyPage).then((response) => {
      if (!response.ok) throw new Error(`The page answered ${response.status}.`);
      return response.text();
    }));
  }
});

/* --- Menu on narrow screens --- */

const menu = document.querySelector("[data-menu]");
function showMenu(open) {
  document.body.classList.toggle("menu-open", open);
  menu.setAttribute("aria-expanded", String(open));
}
menu.addEventListener("click", () => showMenu(!document.body.classList.contains("menu-open")));
document.querySelector(".docs-body").addEventListener("click", (event) => {
  if (document.body.classList.contains("menu-open") && !event.target.closest(".sidebar")) showMenu(false);
});

const current = document.querySelector('.sidebar a[aria-current="page"]');
const sidebar = document.querySelector(".sidebar");
if (current && current.offsetTop > sidebar.clientHeight - 80) sidebar.scrollTop = current.offsetTop - sidebar.clientHeight / 2;

/* --- On this page --- */

const links = new Map($$(".toc a").map((link) => [decodeURIComponent(link.hash.slice(1)), link]));
if (links.size > 0) {
  const targets = [...links.keys()].map((id) => document.getElementById(id));
  const mark = () => {
    const atEnd = window.innerHeight + window.scrollY >= document.body.scrollHeight - 2;
    const now = atEnd && window.scrollY > 0 ? targets.at(-1) : (targets.findLast((target) => target.getBoundingClientRect().top < 160) ?? targets[0]);
    for (const [id, link] of links) link.classList.toggle("now", id === now.id);
  };
  addEventListener("scroll", mark, { passive: true });
  mark();
}

/* --- Search --- */

const dialog = document.getElementById("search");
const input = dialog.querySelector("input");
const results = dialog.querySelector(".results");
if (/Mac|iPhone|iPad/.test(navigator.platform)) for (const key of $$("[data-key]")) key.textContent = "⌘K";

let index;
function openSearch() {
  if (dialog.open) return;
  dialog.showModal();
  input.select();
  index ??= fetch("/docs/search.json")
    .then((response) => {
      if (!response.ok) throw new Error(`search.json answered ${response.status}`);
      return response.json();
    })
    .catch((error) => {
      index = undefined; // the next open tries again
      throw error;
    });
  search();
}

const words = (text) => text.toLowerCase().split(/[^\p{L}\p{N}_:.]+/u).filter(Boolean);

/** Every word has to be in the entry; a title counts for more than a heading, and that for more than the text. */
function score(entry, terms) {
  const page = entry.page.toLowerCase();
  const heading = entry.heading.toLowerCase();
  const text = entry.text.toLowerCase();
  let total = 0;
  for (const term of terms) {
    let points = 0;
    if (page.startsWith(term)) points += entry.heading ? 5 : 14;
    else if (page.includes(term)) points += entry.heading ? 4 : 9;
    if (heading.startsWith(term)) points += 10;
    else if (heading.includes(term)) points += 7;
    if (text.includes(term)) points += 2;
    if (points === 0) return 0;
    total += points;
  }
  return total;
}

async function search() {
  const terms = words(input.value);
  const entries = await index;
  const found = terms.length === 0
    ? entries.filter((entry) => ["/docs/quickstart", "/docs/addressing", "/docs/sessions", "/docs/api", "/docs/self-hosting"].includes(entry.url))
    : entries.map((entry) => ({ entry, points: score(entry, terms) })).filter(({ points }) => points > 0).sort((a, b) => b.points - a.points).slice(0, 12).map(({ entry }) => entry);
  results.replaceChildren(...found.map((entry, position) => {
    const link = document.createElement("a");
    link.href = entry.url;
    link.id = `result-${position}`;
    link.setAttribute("role", "option");
    const title = document.createElement("strong");
    title.append(...marked(entry.heading || entry.page, terms));
    const place = document.createElement("small");
    place.textContent = entry.heading ? `${entry.section} / ${entry.page}` : entry.section;
    const text = document.createElement("span");
    text.append(...marked(excerpt(entry.text, terms), terms));
    link.append(place, title, text);
    return link;
  }));
  select(0);
  if (found.length === 0) {
    const none = document.createElement("p");
    none.textContent = `Nothing found for "${input.value}".`;
    results.append(none);
  }
}

/** Focus stays in the input, so it names the chosen result for a screen reader. */
function select(chosen) {
  const options = $$("a", results);
  options.forEach((option, position) => option.setAttribute("aria-selected", String(position === chosen)));
  if (options[chosen]) input.setAttribute("aria-activedescendant", options[chosen].id);
  else input.removeAttribute("aria-activedescendant");
}

function excerpt(text, terms) {
  const at = Math.max(0, ...terms.map((term) => text.toLowerCase().indexOf(term)).filter((place) => place >= 0).slice(0, 1));
  const start = at < 50 ? 0 : text.indexOf(" ", at - 40) + 1;
  return `${start > 0 ? "… " : ""}${text.slice(start, start + 130)}${text.length > start + 130 ? " …" : ""}`;
}

function marked(text, terms) {
  if (terms.length === 0) return [text];
  const pattern = new RegExp(`(${terms.map((term) => term.replace(/[.]/g, "\\.")).join("|")})`, "gi");
  return text.split(pattern).map((part, position) => {
    if (position % 2 === 0) return part;
    const mark = document.createElement("mark");
    mark.textContent = part;
    return mark;
  });
}

input.addEventListener("input", search);
dialog.addEventListener("click", (event) => {
  if (event.target === dialog || event.target.closest("[data-close], .results a")) dialog.close();
});
dialog.addEventListener("keydown", (event) => {
  // While an input method composes, these keys choose its candidates. 229 is how older Safari says so.
  if (event.isComposing || event.keyCode === 229) return;
  const options = $$("a", results);
  const at = options.findIndex((option) => option.getAttribute("aria-selected") === "true");
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (options.length === 0) return;
    const next = (at + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
    select(next);
    options[next].scrollIntoView({ block: "nearest" });
  } else if (event.key === "Enter" && event.target === input && options[at]) {
    event.preventDefault();
    options[at].click();
  }
});
for (const button of $$("[data-search]")) button.addEventListener("click", openSearch);
document.addEventListener("keydown", (event) => {
  const typing = event.target.closest?.("input, textarea, [contenteditable]");
  if ((event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) || (event.key === "/" && !typing)) {
    event.preventDefault();
    openSearch();
  }
});
