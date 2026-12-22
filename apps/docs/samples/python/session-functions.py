from rally import Rally
from rally.types import FunctionCall, ItemDoneEvent

client = Rally()

session = client.sessions.create(
    agent={
        "model": "deepseek/deepseek-v4.1-flash-1214",
        "addressing": {"agent_name": "Atlas"},
        "tools": [{"type": "function", "name": "create_ticket", "description": "Files a ticket."}],
    },
    participants=[{"id": "p_maya", "name": "Maya"}, {"id": "p_theo", "name": "Theo"}],
)

events = client.sessions.events.create(
    session.id,
    events=[
        {
            "type": "session.input.message",
            "author": "p_maya",
            "content": "Atlas, file a ticket for the demo.",
        }
    ],
)

while True:
    items = [event.item for event in events if isinstance(event, ItemDoneEvent)]
    results = []
    for call in items:
        if isinstance(call, FunctionCall):
            print(f"Running {call.name} for {call.on_behalf_of}")
            results.append(
                {
                    "type": "session.input.tool_result",
                    "call_id": call.call_id,
                    "output": "Filed as TICKET-42",
                }
            )
    if not results:
        break
    # Posting the last result resumes the turn, which may ask for more calls.
    events = client.sessions.events.create(session.id, events=results)

print(items[-1])
