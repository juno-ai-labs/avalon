import { failure, rally } from "@/lib/rally";

/**
 * Adds a person to the room. A real app would take the person from its own
 * sign-in and give them their own tools here; this example takes a name.
 */
export async function POST(request: Request, { params }: { params: Promise<{ roomId: string }> }): Promise<Response> {
  const { roomId } = await params;
  const { name } = (await request.json()) as { name?: unknown };
  if (typeof name !== "string" || name.trim() === "") return Response.json({ error: "Give a name." }, { status: 400 });
  const participantId = `p_${crypto.randomUUID().slice(0, 8)}`;
  try {
    await rally().sessions.participants.put(roomId, participantId, { name: name.trim() });
    return Response.json({ participantId, name: name.trim() });
  } catch (error) {
    return failure(error);
  }
}
