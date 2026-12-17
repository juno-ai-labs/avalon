import { AGENT_NAME } from "@/lib/chat";
import { MODEL, TOOLS, failure, rally } from "@/lib/rally";

/** Starts a room: one Rally session with the agent and no one in it yet. */
export async function POST(): Promise<Response> {
  try {
    const session = await rally().sessions.create({
      agent: { model: MODEL, instructions: "Keep answers short.", addressing: { agent_name: AGENT_NAME }, tools: TOOLS },
    });
    return Response.json({ roomId: session.id });
  } catch (error) {
    return failure(error);
  }
}
