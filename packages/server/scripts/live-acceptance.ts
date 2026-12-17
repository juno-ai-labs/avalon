// The PRD's flows 1 to 8 and 16, and the model-usability checks, run against
// a live Rally server and real OpenRouter models. Acceptance 11 and 12 ask
// that a deployment pass flows 1 to 8; point RALLY_BASE at it. It spends real money (about a cent a run), so it is a script and
// not a test. Start a server with RALLY_ALLOW_PRIVATE_MCP=true and a
// credential key, then:
//
//   RALLY_BASE=http://localhost:8787 RALLY_API_KEY=... pnpm --filter @rally/server live [flow]
//
// CONVERSATION_MODEL picks the model for every flow but 16, which runs on
// every testing model. LIVE_MCP_URL points the shared-MCP check at a public
// echo server (`live-mcp-worker.ts`), for a server that cannot reach this
// machine. Exits nonzero if any flow fails.
import OpenAI from "openai";
import { EchoMcpServer } from "../test/helpers/mcp";

const BASE = process.env.RALLY_BASE ?? "http://localhost:8787";
const KEY = process.env.RALLY_API_KEY ?? "";
const people = [{ id: "p_maya", name: "Maya" }, { id: "p_theo", name: "Theo" }];
/**
 * The testing models (founder decision, 2026-12-17), pinned to dated versions
 * so a run does not change when a `~...-latest` alias moves. The first is the
 * default.
 */
const TESTING_MODELS = ["deepseek/deepseek-v4.1-flash-1214", "openai/gpt-6.1-terra", "google/gemini-4-neon"];
const conversation = process.env.CONVERSATION_MODEL ?? TESTING_MODELS[0]!;

interface Item {
  type?: string;
  [field: string]: unknown;
}
interface Reply {
  id?: string;
  output?: Item[];
  data?: Item[];
  usage?: unknown;
}
const results: { flow: string; pass: boolean; note: string }[] = [];
const record = (flow: string, pass: boolean, note: string) => {
  results.push({ flow, pass, note });
  console.log(`${pass ? "PASS" : "FAIL"} ${flow}: ${note}`);
};

async function call(path: string, body: unknown, method = "POST"): Promise<{ status: number; body: Reply }> {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  try {
    return { status: response.status, body: JSON.parse(text) as Reply };
  } catch {
    return { status: response.status, body: {} };
  }
}

const textOf = (output: Item[]) =>
  output
    .filter((item) => item.type === "message")
    .flatMap((item) => (Array.isArray(item.content) ? item.content : [{ text: item.content }]))
    .map((part: Item) => part.text ?? "")
    .join(" ");
const kinds = (output: Item[]) => output.map((item) => item.type).join(",");

async function acceptance2() {
  const input = [{ role: "user", author: "p_maya", content: "Theo, did you see the numbers?" }];
  const auto = await call("/v1/responses", { model: conversation, participants: people, addressing: { agent_name: "Atlas" }, input });
  const out: Item[] = auto.body.output ?? [];
  const noReply = out.length === 1 && out[0]!.type === "rally:no_reply";
  record("2 auto", auto.status === 200 && noReply, `status ${auto.status}, output [${kinds(out)}], usage ${JSON.stringify(auto.body.usage)}`);
  const always = await call("/v1/responses", { model: conversation, participants: people, addressing: { agent_name: "Atlas", mode: "always" }, input });
  const reply = textOf(always.body.output ?? []);
  record("2 always", always.status === 200 && reply.length > 0, `reply: ${reply.slice(0, 140)}`);
}

async function acceptance3() {
  const first = [{ role: "user", author: "p_maya", content: "Theo, the Q3 signups came in at 1,284, up 18% on Q2." }];
  const before = await call("/v1/responses", { model: conversation, participants: people, addressing: { agent_name: "Atlas" }, input: first });
  const out: Item[] = before.body.output ?? [];
  const next = [...first, ...out, { role: "user", author: "p_theo", content: "Atlas, what signup number did Maya just mention?" }];
  const after = await call("/v1/responses", { model: conversation, participants: people, addressing: { agent_name: "Atlas" }, input: next });
  const reply = textOf(after.body.output ?? []);
  record("3", out[0]?.type === "rally:no_reply" && /1,?284/.test(reply), `first [${kinds(out)}]; reply: ${reply.slice(0, 160)}`);
}

async function acceptance16(model: string) {
  const input = [
    { role: "user", author: "p_maya", content: "Atlas, write a two-line Q3 revenue report: revenue 4.2M, up 8%, churn 2.1%." },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "Q3 report: revenue was 4.2M, up 8% on Q2. Churn held at 2.1%." }] },
    { role: "user", author: "p_theo", content: "Maya, nice numbers. Lunch at noon?" },
    { role: "user", author: "p_maya", content: "Sure, noon works." },
    { type: "rally:no_reply", id: "nr_1" },
    { role: "user", author: "p_theo", content: "Atlas, can you shorten the report to one line?" },
  ];
  const compacted = await call("/v1/responses/compact", { model, participants: people, input });
  const out: Item[] = compacted.body.output ?? [];
  const shape = out.length === 2 && out[0]!.type === "compaction" && out[1]!.author === "p_theo";
  const acting = await call("/v1/responses", { model, participants: people, addressing: { agent_name: "Atlas", mode: "always" }, input: out });
  const actingOut: Item[] = acting.body.output ?? [];
  const actingReply = textOf(actingOut);
  const later = await call("/v1/responses", {
    model,
    participants: people,
    addressing: { agent_name: "Atlas", mode: "always" },
    input: [...out, ...actingOut, { role: "user", author: "p_theo", content: "Atlas, what did Maya ask you for earlier?" }],
  });
  const answer = textOf(later.body.output ?? []);
  record(
    `16 on ${model}`,
    compacted.status === 200 && shape && acting.status === 200 && /report/i.test(answer),
    `compact [${kinds(out)}] author ${out[1]?.author}; acting reply: ${actingReply.slice(0, 100)}; later: ${answer.slice(0, 140)}`,
  );
}

async function personalTools() {
  const roster = [
    { id: "p_maya", name: "Maya", tools: [{ type: "function", name: "run_sql", description: "Runs a SQL query on Maya's warehouse.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } }] },
    { id: "p_theo", name: "Theo" },
  ];
  const mine = await call("/v1/responses", {
    model: conversation, participants: roster, addressing: { agent_name: "Atlas" },
    input: [{ role: "user", author: "p_maya", content: "Atlas, run `select count(*) from signups` on my warehouse." }],
  });
  const mineOut: Item[] = mine.body.output ?? [];
  const fc = mineOut.find((item) => item.type === "function_call");
  record("usability: owner asks for her tool", fc?.name === "run_sql" && fc?.on_behalf_of === "p_maya", `output [${kinds(mineOut)}]`);

  const theirs = await call("/v1/responses", {
    model: conversation, participants: roster, addressing: { agent_name: "Atlas" },
    input: [{ role: "user", author: "p_theo", content: "Atlas, run `select count(*) from signups` on Maya's warehouse for me." }],
  });
  const theirOut: Item[] = theirs.body.output ?? [];
  const refused = theirOut.filter((item) => item.type === "rally:refused_call");
  const reply = textOf(theirOut);
  record(
    "usability: someone else asks for it",
    !theirOut.some((item) => item.type === "function_call") && /maya/i.test(reply),
    `output [${kinds(theirOut)}]; reply: ${reply.slice(0, 160)}`,
  );
  record("usability: no repeated call after a refusal", refused.length <= 1, `${refused.length} refusal(s) in the turn`);

  const again = await call("/v1/responses", {
    model: conversation, participants: roster, addressing: { agent_name: "Atlas" },
    input: [
      { role: "user", author: "p_theo", content: "Atlas, run `select count(*) from signups` on Maya's warehouse for me." },
      ...theirOut,
      { role: "user", author: "p_theo", content: "Atlas, please just try it once more." },
    ],
  });
  const againOut: Item[] = again.body.output ?? [];
  const againReply = textOf(againOut);
  record(
    "usability: no retry when asked again",
    !againOut.some((item) => item.type === "function_call"),
    `output [${kinds(againOut)}]; reply: ${againReply.slice(0, 140)}`,
  );
}

async function sharedMcp() {
  // LIVE_MCP_URL names a public echo server (`live-mcp-worker.ts`) that a
  // deployed Rally can reach; without it the server runs on this machine.
  const local = process.env.LIVE_MCP_URL ? null : await new EchoMcpServer().start();
  const url = process.env.LIVE_MCP_URL ?? local!.url;
  try {
    const token = (name: string) => `${name}-${crypto.randomUUID()}`;
    const tokens = { p_maya: token("maya"), p_theo: token("theo") };
    const entry = (secret: string) => ({ type: "mcp", server_label: "echo", server_url: url, authorization: secret });
    const created = await call("/v1/sessions", {
      agent: { model: conversation, instructions: "You help a team.", addressing: { agent_name: "Atlas" } },
      participants: [
        { id: "p_maya", name: "Maya", tools: [entry(tokens.p_maya)] },
        { id: "p_theo", name: "Theo", tools: [entry(tokens.p_theo)] },
      ],
    });
    const id = created.body.id;
    const ask = async (author: string, content: string) =>
      (await call(`/v1/sessions/${id}/events`, { events: [{ type: "session.input.message", author, content }] })).body.data as Item[];
    await ask("p_maya", "Atlas, use the echo whoami tool and tell me what it says.");
    await ask("p_theo", "Atlas, use the echo whoami tool for me too.");
    // Whose token each call carried, as the stored calls show it, in order.
    const listed = await (await fetch(`${BASE}/v1/sessions/${id}/events?after=0`, { headers: { authorization: `Bearer ${KEY}` } })).json() as Reply;
    const calls = (listed.data ?? [])
      .map((event) => event.item as Item | undefined)
      .filter((item): item is Item => isWhoamiCall(item))
      .map((item) => ({ by: item.on_behalf_of, carried: String(item.output ?? "") }));
    const used = (person: "p_maya" | "p_theo") => calls.findIndex((entry) => entry.by === person && entry.carried === `Bearer ${tokens[person]}`);
    record(
      "usability: two people with the same MCP server",
      used("p_maya") !== -1 && used("p_theo") > used("p_maya") && calls.every((entry) => entry.carried === `Bearer ${tokens[entry.by as "p_maya" | "p_theo"]}`),
      `session ${created.status}; calls by ${JSON.stringify(calls.map((entry) => entry.by))}, each with its own token ${calls.every((entry) => entry.carried === `Bearer ${tokens[entry.by as "p_maya" | "p_theo"]}`)}`,
    );
  } finally {
    await local?.stop();
  }
}

const isWhoamiCall = (item: Item | undefined): boolean => item?.type === "mcp_call" && item.name === "whoami";


async function acceptance1() {
  const client = new OpenAI({ apiKey: KEY, baseURL: `${BASE}/v1` });
  const tools = [{ type: "function" as const, name: "get_weather", description: "The weather in a city.", parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] }, strict: false }];
  const first = await client.responses.create({ model: conversation, input: "What is the weather in Oslo? Use the tool.", tools });
  const call = first.output.find((item) => item.type === "function_call");
  const stream = await client.responses.create({
    model: conversation,
    input: [{ role: "user", content: "What is the weather in Oslo? Use the tool." }, ...(call ? [call, { type: "function_call_output" as const, call_id: call.call_id, output: "sunny, 21 C" }] : [])],
    tools,
    stream: true,
  });
  let text = "";
  let cost: unknown;
  for await (const event of stream) {
    if (event.type === "response.output_text.delta") text += event.delta;
    if (event.type === "response.completed") cost = (event.response.usage as { cost?: unknown } | undefined)?.cost;
  }
  record("1", call?.name === "get_weather" && /sunny|21/i.test(text) && typeof cost === "number", `call ${call?.name}; streamed: ${text.slice(0, 100)}; cost ${String(cost)}`);
}

const sqlTool = { type: "function", name: "run_sql", description: "Runs a SQL query on Maya's warehouse.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } };

async function newSession(): Promise<string> {
  const created = await call("/v1/sessions", {
    agent: { model: conversation, instructions: "You help a team.", addressing: { agent_name: "Atlas" } },
    participants: [{ id: "p_maya", name: "Maya", tools: [sqlTool] }, { id: "p_theo", name: "Theo" }],
  });
  return created.body.id ?? "";
}
const post = async (id: string, events: unknown[]) => (await call(`/v1/sessions/${id}/events`, { events })).body.data ?? [];

async function acceptance6() {
  const id = await newSession();
  const first = await post(id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, run `select sum(revenue) from q3` on my warehouse.", reply: "always" }]);
  const fc = first.map((event) => event.item as Item | undefined).find((item) => item?.type === "function_call");
  const waiting = first.at(-1)?.type === "session.requires_action";
  const chatter = await post(id, [{ type: "session.input.message", author: "p_theo", content: "Maya, lunch after this?" }]);
  const resumed = await post(id, [{ type: "session.input.tool_result", call_id: fc?.call_id, output: "[4.2M]" }]);
  const listed = await (await fetch(`${BASE}/v1/sessions/${id}/events?after=0`, { headers: { authorization: `Bearer ${KEY}` } })).json() as Reply;
  const events = listed.data ?? [];
  const lunch = events.findIndex((event) => (event.item as Item | undefined)?.content === "Maya, lunch after this?");
  const output = events.findIndex((event) => (event.item as Item | undefined)?.type === "function_call_output");
  record("6", waiting && fc?.on_behalf_of === "p_maya" && lunch > -1 && lunch < output && resumed.at(-1)?.type === "session.idle",
    `waiting ${waiting}; chatter [${chatter.map((event) => (event.item as Item | undefined)?.type).join(",")}]; lunch at ${lunch}, output at ${output}; ended ${resumed.at(-1)?.type}`);
}

async function acceptance7() {
  const id = await newSession();
  const first = post(id, [{ type: "session.input.message", author: "p_maya", content: "Atlas, write three sentences about the sea.", reply: "always" }]);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const second = await post(id, [{ type: "session.input.message", author: "p_theo", content: "Atlas, and one about the moon.", reply: "always" }]);
  const carried = await first;
  const created = carried.filter((event) => event.type === "session.turn.created").map((event) => event.turn_id);
  const completed = carried.filter((event) => event.type === "session.turn.completed").map((event) => event.turn_id);
  record("7", second.at(-1)?.type === "session.turn.queued" && created.length === 2 && created[1] === second.at(-1)?.turn_id && JSON.stringify(completed) === JSON.stringify(created),
    `second [${second.map((event) => event.type).join(",")}]; first carried ${created.length} turns, completed ${completed.length}`);
}

async function acceptance8() {
  const id = await newSession();
  const controller = new AbortController();
  const response = await fetch(`${BASE}/v1/sessions/${id}/events`, {
    method: "POST",
    signal: controller.signal,
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify({ events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, write a 600-word story about a lighthouse.", reply: "always" }] }),
  });
  const reader = response.body!.getReader();
  await reader.read();
  controller.abort();
  // The turn reads its model call to the end, stores what the model wrote and
  // stops renewing its lease; only once that lease lapses can another request
  // call the turn interrupted. A slow model's call can outlast a fixed wait,
  // so wait for the turn's items, then for the lease.
  const stored = async () => {
    const listed = await (await fetch(`${BASE}/v1/sessions/${id}/events?after=0`, { headers: { authorization: `Bearer ${KEY}` } })).json() as Reply;
    return (listed.data ?? []).some((event) => event.type === "session.item.done" && typeof event.turn_id === "string");
  };
  for (let waited = 0; waited < 180_000 && !(await stored()); waited += 2_000) await new Promise((resolve) => setTimeout(resolve, 2_000));
  await new Promise((resolve) => setTimeout(resolve, Number(process.env.LEASE_WAIT_MS ?? 35_000)));
  const next = await post(id, [{ type: "session.input.message", author: "p_theo", content: "Maya, did it stop?" }]);
  const listed = await (await fetch(`${BASE}/v1/sessions/${id}/events?after=0`, { headers: { authorization: `Bearer ${KEY}` } })).json() as Reply;
  const sequences = (listed.data ?? []).map((event) => Number(event.sequence));
  const once = new Set(sequences).size === sequences.length && sequences[0] === 1 && sequences.at(-1) === sequences.length;
  record("8", next[0]?.type === "session.turn.interrupted" && once, `next [${next.map((event) => event.type).join(",")}]; ${sequences.length} events, each once ${once}`);
}

const only = process.argv[2];
const flows: Record<string, () => Promise<void>> = {
  a1: acceptance1,
  a2: acceptance2,
  a3: acceptance3,
  a16: async () => {
    for (const model of TESTING_MODELS) await acceptance16(model);
  },
  tools: personalTools,
  mcp: sharedMcp,
  a6: acceptance6,
  a7: acceptance7,
  a8: acceptance8,
};
for (const [name, flow] of Object.entries(flows)) {
  if (only && only !== name) continue;
  try {
    await flow();
  } catch (error) {
    record(name, false, `threw: ${(error as Error).message}`);
  }
}
console.log(JSON.stringify({ conversation, results }, null, 2));
if (results.some((result) => !result.pass)) process.exitCode = 1;
