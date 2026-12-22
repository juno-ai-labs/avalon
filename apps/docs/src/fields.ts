/**
 * What each API field means, in Markdown, by its path in the OpenAPI
 * document. A field is looked up by its whole path (`CreateSession.items`)
 * and then by ever shorter tails (`items`), so one entry covers a shape used
 * in several requests. The build fails on a field with no entry here and on
 * an entry no field uses.
 */
export const FIELDS: Record<string, string> = {
  // Responses
  model: "Any [OpenRouter](https://openrouter.ai/models) model id, provider first.",
  "CompactRequest.model": "The model that writes the summary. Any OpenRouter model id.",
  "ResponsesRequest.input": "The conversation so far: a string, or a list of [items](/docs/api/items). A person's message carries `author`, one of the request's participants.",
  "CompactRequest.input": "The transcript to shorten: a string, or a list of [items](/docs/api/items). It may already hold a `compaction` item made by Rally.",
  instructions: "The agent's system instructions.",
  "CompactRequest.instructions": "The agent's instructions, so the summary keeps what they make relevant.",
  stream: "Answer with server-sent events as the model writes. See [Streaming](/docs/streaming).",
  store: "Only `false` is accepted: this endpoint keeps nothing. Use a [session](/docs/sessions) to have Rally keep the conversation.",
  previous_response_id: "Only `null` is accepted, for the same reason. Send the transcript in `input`.",
  prompt_cache_key: "Passed to the model's provider.",

  // People
  participants: "The people in the conversation. Every `author` must be one of them.",
  "participants.id": "Your id for this person. Unique in the conversation, and any string except `.` and `..`.",
  "participants.name": "The name the agent and the others know them by.",
  "participants.instructions": "This person's own instructions. They apply only when the agent acts for them.",
  "participants.metadata": "Your own data. Returned as given, never shown to the model.",
  "ResponsesRequest.participants.tools": "This person's own [function tools](/docs/api/tools). The agent uses them only for this person.",
  "CompactRequest.participants.tools": "This person's own [function tools](/docs/api/tools).",
  "participants.tools": "This person's own [tools](/docs/api/tools): functions, and MCP servers with their token. The agent uses them only for this person.",
  "tools.type": "The kind of tool: `function`, or in a session also `mcp` and `rally:code`. Each kind has its own fields: see [Tools](/docs/api/tools).",
  "PutParticipant.name": "The name the agent and the others know them by.",
  "PutParticipant.instructions": "This person's own instructions. They apply only when the agent acts for them.",
  "PutParticipant.tools": "This person's own [tools](/docs/api/tools). Replaces every tool and token they had.",
  "PutParticipant.metadata": "Your own data. Returned as given, never shown to the model.",

  // Tools and addressing
  "ResponsesRequest.tools": "Tools the agent shares with everyone. Only [function tools](/docs/api/tools) here; MCP and Code Mode need a session.",
  addressing: "How Rally decides whether a message is for the agent. See [Addressing](/docs/addressing).",
  "addressing.mode": "`auto` decides per message, `always` answers every message, `never` answers none. Left out, it is `auto` with two or more participants and `always` otherwise.",
  "addressing.model": "The OpenRouter decision model that judges messages. Left out, the server's default.",
  "addressing.agent_name": "What people call the agent, so \"Atlas, pull the numbers\" reads as addressed to it.",

  // Sessions
  agent: "The agent in the session.",
  "UpdateSession.agent": "Replaces the whole agent, its tools and their tokens included.",
  "agent.tools": "Tools the agent shares with everyone: [functions, MCP servers and Code Mode](/docs/api/tools).",
  items: "[Items](/docs/api/items) that seed the transcript, for a conversation that started somewhere else.",
  "items.type": "The item's kind. Left out, it is a `message`.",
  budget: "What this session may spend, in US dollars. Checked after each model call, so the last one can go a little past it. Left out, there is no limit.",
  "UpdateSession.budget": "A new limit, or `null` to remove it. Raising it can start a turn that was waiting.",
  "budget.limit": "US dollars. Zero or more.",
  metadata: "Your own data about the session. Returned as given.",
  "UpdateSession.metadata": "Replaces the session's metadata.",
  session_id: "The session's id, `sess_...`.",
  participant_id: "The id you gave this person.",

  // Events
  events: "One or more events, handled in order.",
  "session.input.message": "Something a person said, or a prompt from your backend.",
  "session.input.message.id": "Your id for this event. Rally stores an id once, so a retry with the same id is safe.",
  "session.input.message.type": "Always `session.input.message`.",
  "session.input.message.author": "The participant who wrote it. Leave it out for a prompt from your own system.",
  "session.input.message.content": "The text, or a list of Responses content parts.",
  "session.input.message.reply": "Overrides the agent's addressing mode for this message.",
  "session.input.message.delivery": "`queue` waits for the running turn. `steer` joins the author's running turn at its next step. Left out, it is `queue`.",
  "session.input.tool_result": "The result of a function call the session handed you.",
  "session.input.tool_result.id": "Your id for this event. Rally stores an id once.",
  "session.input.tool_result.type": "Always `session.input.tool_result`.",
  "session.input.tool_result.call_id": "The `call_id` of the call this answers.",
  "session.input.tool_result.output": "What the function returned: text, or a list of content parts.",
  "session.input.tool_result.is_error": "Set it when the function failed, so the model reads the output as an error.",
  "session.input.respond": "Asks the agent to answer now, after it stayed quiet.",
  "session.input.respond.id": "Your id for this event. Rally stores an id once.",
  "session.input.respond.type": "Always `session.input.respond`.",
  "session.input.respond.message_id": "The message to answer. Left out, the newest one from a person.",
  "session.input.cancel": "Stops a turn.",
  "session.input.cancel.id": "Your id for this event. Rally stores an id once.",
  "session.input.cancel.type": "Always `session.input.cancel`.",
  "session.input.cancel.turn_id": "The turn to stop. Left out, the one that holds the session.",
  after: "Return events with a `sequence` above this. Left out, from the start.",
  limit: "Events per page. `has_more` says whether more follow.",
};
