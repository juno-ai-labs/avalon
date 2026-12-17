import { failure, rally } from "@/lib/rally";

/**
 * Posts a person's message. If Rally decides it is for the agent, the agent's
 * turn runs inside this request, so it answers when the turn is done; every
 * browser in the room, this one included, reads the reply from the events
 * route.
 */
export async function POST(request: Request, { params }: { params: Promise<{ roomId: string }> }): Promise<Response> {
  const { roomId } = await params;
  const { participantId, text } = (await request.json()) as { participantId?: unknown; text?: unknown };
  if (typeof participantId !== "string" || typeof text !== "string" || text.trim() === "") {
    return Response.json({ error: "Give a participantId and some text." }, { status: 400 });
  }
  try {
    await rally().sessions.events.create(roomId, {
      events: [{ type: "session.input.message", author: participantId, content: text }],
    });
    return new Response(null, { status: 204 });
  } catch (error) {
    return failure(error);
  }
}
