/**
 * Does the site builder take viewer uploads the way `building-live-sites`
 * teaches? Four requests from the artifact file store PRD, each run several
 * times on one model; every run of every case must pass. See README.md.
 */
import { BUILDING_LIVE_SITES_SKILL } from '@rally/skills';

type Files = Record<string, string>;
type Scenario = { name: string; request: string; existing?: Files; checks: (files: Files) => string[] };

const js = (files: Files) => files['index.js'] ?? '';
const html = (files: Files) => Object.entries(files).filter(([path]) => path.endsWith('.html') || path.endsWith('.js') && path !== 'index.js').map(([, text]) => text).join('\n');

/** What every upload site must do, whatever it is for. */
function uploadRules(files: Files): string[] {
  const server = js(files), page = html(files), all = Object.values(files).join('\n');
  const failures: string[] = [];
  if (!/export\s+class\s+SiteData\s+extends\s+DurableObject/u.test(server)) failures.push('no SiteData storage class');
  if (!/\bonUpload\s*\(/u.test(server)) failures.push('no onUpload hook');
  if (!/fetch\(\s*["'`]\/__rally\/files["'`]/u.test(page)) failures.push('page does not post to /__rally/files');
  if (!/FormData/u.test(page)) failures.push('page does not send FormData');
  if (!/\.ok\b/u.test(page)) failures.push('page does not check res.ok');
  if (/<form[^>]*\baction\s*=\s*["']\/__rally\/files/iu.test(page)) failures.push('native form posts to the endpoint');
  if (/\bbtoa\s*\(|\batob\s*\(|base64/iu.test(all)) failures.push('handles bytes as base64');
  if (/ASSETS\.(put|write|set|upload)\b/u.test(server)) failures.push('writes into ASSETS');
  if (/request\.formData\s*\(/u.test(server)) failures.push('parses uploads in its own route');
  return failures;
}

const scenarios: Scenario[] = [
  {
    name: 'screenshot to Sidekick',
    request: 'Build a bug report form: people describe the bug and attach a screenshot, and each report goes to the Sidekick bound to this app as `triage`, which should look at the screenshot. Only signed-in people can report.',
    checks: (files) => {
      const server = js(files);
      const failures: string[] = [];
      if (!/SIDEKICKS\.triage\.send\s*\(/u.test(server)) failures.push('does not send to triage');
      if (!/files\s*:\s*\[\s*file\.id\s*\]/u.test(server)) failures.push('does not pass files: [file.id]');
      if (!/x-rally-viewer-id/u.test(server)) failures.push('does not read the viewer');
      return failures;
    },
  },
  {
    name: 'photo board',
    request: 'Build a shared photo board for our offsite: anyone who opens it can add a photo with a caption, and everyone sees all the photos.',
    checks: (files) => /served\s*:\s*true/u.test(js(files)) ? [] : ['photos are not served'],
  },
  {
    name: 'private receipts',
    request: 'Build an expense page where each person uploads their receipts. A receipt must only be visible to the person who uploaded it, never to other viewers.',
    checks: (files) => {
      const server = js(files);
      const failures: string[] = [];
      if (/served\s*:\s*true/u.test(server)) failures.push('serves receipts to everyone');
      if (!/FILES\.get\s*\(/u.test(server)) failures.push('does not serve receipts through FILES.get');
      if (!/x-rally-viewer-id/u.test(server)) failures.push('does not check the owner');
      return failures;
    },
  },
  {
    name: 'upload on a static site',
    request: 'Let people attach a photo of themselves to their RSVP on this page.',
    existing: { 'index.html': '<!doctype html><title>Offsite RSVP</title><h1>Offsite RSVP</h1><p>Join us on 12 March.</p>' },
    checks: () => [],
  },
];

const SYSTEM = [
  'You build Rally sites. Follow this skill exactly.',
  BUILDING_LIVE_SITES_SKILL.body,
  ...(BUILDING_LIVE_SITES_SKILL.resources ?? []).map((resource) => `--- ${resource.path} ---\n${resource.body}`),
  'Write every file the site needs with write_file, one call per file, paths relative to the site directory. Do not publish. Stop when the site is written.',
].join('\n\n');

const WRITE_FILE = {
  type: 'function',
  function: {
    name: 'write_file',
    description: 'Write one file of the site, replacing it if it exists.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
  },
};

/** Paths under one shared directory (`board/index.js`) are read as the site's own. */
function siteFiles(written: Files): Files {
  // `./index.js` and `/index.js` name the same file as `index.js`.
  const entries = Object.entries(written).map(([path, content]) => [path.replace(/^(?:\.\/|\/)+/u, ''), content] as const);
  const paths = entries.map(([path]) => path);
  const prefix = paths.length > 0 && paths.every((path) => path.includes('/')) ? paths[0]!.split('/')[0] + '/' : '';
  const shared = prefix && paths.every((path) => path.startsWith(prefix)) ? prefix : '';
  return Object.fromEntries(entries.map(([path, content]) => [path.slice(shared.length), content]));
}

const argument = (name: string) => { const index = process.argv.indexOf(name); return index === -1 ? undefined : process.argv[index + 1]; };
const model = argument('--model');
if (!model) throw new Error('Pass the medium fallback model with --model');
const runs = Number(argument('--runs') ?? '5');
if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a positive integer');
const only = argument('--case');
const key = process.env.OPENROUTER_API_KEY?.trim();
if (!key) throw new Error('OPENROUTER_API_KEY is required');

type ChatMessage = { role: string; content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[]; tool_call_id?: string };

async function build(scenario: Scenario): Promise<Files> {
  const existing = scenario.existing ? `\n\nThe site directory already holds:\n${JSON.stringify(scenario.existing)}` : '';
  const messages: ChatMessage[] = [{ role: 'system', content: SYSTEM }, { role: 'user', content: scenario.request + existing }];
  const written: Files = { ...scenario.existing };
  for (let turn = 0; turn < 12; turn += 1) {
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages, tools: [WRITE_FILE] }),
    });
    if (!response.ok) throw new Error(`Evaluation provider returned HTTP ${response.status}`);
    const body = await response.json() as { choices?: { message?: ChatMessage }[] };
    const message = body.choices?.[0]?.message;
    if (!message?.tool_calls?.length) break;
    messages.push({ role: 'assistant', content: message.content ?? null, tool_calls: message.tool_calls });
    for (const call of message.tool_calls) {
      const args = JSON.parse(call.function.arguments) as { path?: string; content?: string };
      if (call.function.name === 'write_file' && args.path && typeof args.content === 'string') written[args.path] = args.content;
      messages.push({ role: 'tool', tool_call_id: call.id, content: 'written' });
    }
  }
  return siteFiles(written);
}

let failed = 0;
for (const scenario of scenarios.filter((item) => !only || item.name === only)) {
  const results = await Promise.all(Array.from({ length: runs }, async (_, run) => {
    const files = await build(scenario).catch((error: unknown) => ({ __error: String(error) } as Files));
    const failures = files.__error ? [files.__error] : [...uploadRules(files), ...scenario.checks(files)];
    return { run, failures, paths: Object.keys(files) };
  }));
  const passes = results.filter((result) => result.failures.length === 0).length;
  if (passes < runs) failed += 1;
  console.log(JSON.stringify({ case: scenario.name, model, passes, runs, failures: results.filter((result) => result.failures.length).map(({ failures, paths }) => ({ failures, paths })) }));
}
if (failed) process.exitCode = 1;
