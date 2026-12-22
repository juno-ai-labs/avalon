import Rally from "@juno-ai-labs/rally";

const rally = new Rally();
const { id: sessionId } = await rally.sessions.create({
  agent: { model: "deepseek/deepseek-v4.1-flash-1214" },
  participants: [{ id: "p_maya", name: "Maya" }],
});

// docs:start retrieve
const session = await rally.sessions.retrieve(sessionId);
console.log(session.status, session.usage.cost);
// docs:end

// docs:start update
const updated = await rally.sessions.update(sessionId, {
  budget: { limit: 5 },
  metadata: { team: "growth" },
});
console.log("budget:", updated.budget?.limit);
// docs:end

// docs:start put-participant
const ines = await rally.sessions.participants.put(sessionId, "p_ines", { name: "Ines" });
console.log("joined:", ines.name);
// docs:end

// docs:start remove-participant
const left = await rally.sessions.participants.delete(sessionId, "p_ines");
console.log("removed:", left.deleted);
// docs:end

// docs:start list
let after = 0;
for (;;) {
  const page = await rally.sessions.events.list(sessionId, { after, limit: 100 });
  for (const event of page.data) console.log(event.sequence, event.type);
  after = page.last_sequence;
  if (!page.has_more) break;
}
// docs:end

// docs:start delete
const deleted = await rally.sessions.delete(sessionId);
console.log("deleted:", deleted.deleted);
// docs:end
