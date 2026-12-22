import type { RoomUpdate } from "@/lib/chat";
import { chatMessages, failure, rally } from "@/lib/rally";

/** What happened in the room after a sequence number: new messages, and whether the agent is busy. */
export async function GET(request: Request, { params }: { params: Promise<{ roomId: string }> }): Promise<Response> {
  const { roomId } = await params;
  const after = Number(new URL(request.url).searchParams.get("after") ?? 0);
  try {
    const [session, page] = await Promise.all([
      rally().sessions.retrieve(roomId),
      rally().sessions.events.list(roomId, { after, limit: 100 }),
    ]);
    const names = new Map(session.participants.map((participant) => [participant.id, participant.name]));
    const update: RoomUpdate = {
      messages: chatMessages(page.data, names),
      after: page.data.length > 0 ? page.last_sequence : after,
      busy: session.status === "in_progress",
    };
    return Response.json(update);
  } catch (error) {
    return failure(error);
  }
}
