import type { AddressingDecision, AddressingMode, AddressingResult, Item } from "@rally/contracts";
import { contentText } from "./attribution";
import { isOutputItem, isUserMessage } from "./room";
import type { Upstream } from "./upstream";
import { readUsage } from "./upstream";

/** The decision model's context: the old product's numbers, carried over. */
const MAX_RECENT_MESSAGES = 10;
const MAX_RECENT_MESSAGE_CHARACTERS = 1_000;

/**
 * The four answers, with the meaning, inclusions and exclusions of the old
 * product's addressing question (`rally_should_act`, `people_only`,
 * `rally_and_people_should_act`, `no_clear_request`) under names that do not
 * mention Rally. OpenRouter's Decisions API takes each criterion as one
 * description string.
 */
const CRITERIA: Record<AddressingDecision, string> = {
  agent:
    "The agent should answer or perform work now. Includes: a direct request to the agent; a question or instruction whose implied addressee is the agent; a continuation asking the agent to proceed or revise. Excludes: quoted commands presented as content; a request directed only to a person; an acknowledgement, FYI, status report, or social reaction.",
  people:
    "The agent should not act; the message is for people or conversational only. Includes: a request or question directed only to a named person; human coordination; an acknowledgement, FYI, status report, or social reaction; follow-up questions in an established person-to-person exchange, which keep that human addressee until redirected to the agent. Excludes: an implied question or instruction to the agent.",
  both:
    "The agent and at least one person each receive an independent action. Includes: one action assigned to the agent and another assigned to a person. Excludes: the agent doing work about, for, or involving a person; a person merely mentioned in the agent's work.",
  unclear:
    "The intended actor cannot genuinely be determined. Includes: gibberish; an unresolvable fragment; conflicting evidence. Excludes: ordinary uncertainty; FYIs or reactions, which are people.",
};

export interface MessageToJudge {
  item: Item;
  index: number;
}

export interface AddressingOutcome {
  /** One decision per message judged, in order. */
  decisions: AddressingDecision[];
  /** Whether each message gets a reply. */
  replies: boolean[];
  source: AddressingResult["source"];
  model?: string;
  cost: number;
  /** The decision model reported no cost for the call (see `UpstreamUsage.cost_missing`). */
  costMissing: boolean;
  inputTokens: number;
  outputTokens: number;
}

export interface DecideInput {
  upstream: Upstream;
  mode: AddressingMode;
  model: string | undefined;
  agentName: string | undefined;
  participants: readonly { id: string; name: string }[];
  /** The whole transcript the messages sit in. */
  items: readonly Item[];
  messages: readonly MessageToJudge[];
  /**
   * The caller's signal. It does not cut the call short, which the upstream
   * charges for either way; a caller that has gone gets no fallback.
   */
  signal: AbortSignal;
}

/**
 * Decides, for each message, whether the agent is expected to act, in one
 * Decisions call with one question per message. A failed decision means the
 * agent replies (PRD key design decision 16).
 */
export async function decideAddressing(input: DecideInput): Promise<AddressingOutcome> {
  const none = { cost: 0, costMissing: false, inputTokens: 0, outputTokens: 0 };
  if (input.mode !== "auto" || input.messages.length === 0) {
    const reply = input.mode !== "never";
    return {
      decisions: input.messages.map(() => (reply ? "agent" : "people")),
      replies: input.messages.map(() => reply),
      source: "forced",
      ...none,
    };
  }
  const names = new Map(input.participants.map((participant) => [participant.id, participant.name]));
  const model = input.model ?? input.upstream.decisionModel;
  const firstIndex = input.messages[0]?.index ?? input.items.length;
  const recent = input.items
    .slice(0, firstIndex)
    .filter((item) => isUserMessage(item) || (item.type === "message" && item.role === "assistant"))
    .slice(-MAX_RECENT_MESSAGES)
    .map((item) => ({
      from: item.role === "assistant" ? "agent" : names.get(String(item.author)) ?? "someone",
      text: centerTruncate(contentText(item.content)),
    }));
  const state = {
    agent_name: input.agentName ?? null,
    people: input.participants.map((participant) => participant.name),
    recent_messages: recent,
    messages_to_judge: Object.fromEntries(
      input.messages.map((message, position) => [
        `message_${position}`,
        {
          from: names.get(String(message.item.author)) ?? "someone",
          text: centerTruncate(contentText(message.item.content)),
        },
      ]),
    ),
  };
  const questions = Object.fromEntries(
    input.messages.map((_, position) => [
      `message_${position}`,
      {
        type: "choice",
        instructions: `Who is expected to act on \`messages_to_judge.message_${position}.text\` now? Judge that message. Use \`recent_messages\` and the earlier messages to judge only to resolve references, the implied addressee, or a continuation. Choose exactly one actor pattern.`,
        criteria: CRITERIA,
      },
    ]),
  );
  try {
    const response = await input.upstream.decisions({ model, state, questions });
    const answers = (response.answers ?? {}) as Record<string, { type?: unknown; choice?: unknown }>;
    const usage = readUsage(response.usage);
    const decisions = input.messages.map((_, position): AddressingDecision => {
      const answer = answers[`message_${position}`];
      if (answer?.type === "choice" && typeof answer.choice === "string" && answer.choice in CRITERIA) {
        return answer.choice as AddressingDecision;
      }
      // A refusal or a missing answer is not an answer: reply (decision 16).
      return "agent";
    });
    const allAnswered = input.messages.every((_, position) => answers[`message_${position}`]?.type === "choice");
    return {
      decisions,
      replies: decisions.map((decision, position) => replies(decision, input.items, input.messages[position]!.index)),
      source: allAnswered ? "model" : "fallback",
      model: typeof response.model === "string" ? response.model : model,
      cost: usage.cost,
      costMissing: usage.cost_missing,
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
    };
  } catch (error) {
    if (input.signal.aborted) throw error;
    console.warn(JSON.stringify({
      event: "rally_addressing_fallback",
      reason: error instanceof Error ? error.name : "unknown",
      code: (error as { upstreamCode?: unknown }).upstreamCode ?? null,
    }));
    return {
      decisions: input.messages.map(() => "agent"),
      replies: input.messages.map(() => true),
      source: "fallback",
      model,
      ...none,
    };
  }
}

/** `unclear` replies only when the item before the message is the agent's own output. */
function replies(decision: AddressingDecision, items: readonly Item[], index: number): boolean {
  if (decision === "agent" || decision === "both") return true;
  if (decision === "people") return false;
  const before = items[index - 1];
  return before !== undefined && isOutputItem(before) && before.type !== "rally:no_reply";
}

function centerTruncate(value: string): string {
  const characters = Array.from(value);
  if (characters.length <= MAX_RECENT_MESSAGE_CHARACTERS) return value;
  const retained = MAX_RECENT_MESSAGE_CHARACTERS - 1;
  const prefix = Math.ceil(retained / 2);
  return `${characters.slice(0, prefix).join("")}…${characters.slice(characters.length - (retained - prefix)).join("")}`;
}
