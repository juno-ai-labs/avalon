import os

from rally import Rally
from rally.types import ItemDoneEvent, McpCall, RefusedCall

client = Rally()

session = client.sessions.create(
    agent={
        "model": "deepseek/deepseek-v4.1-flash-1214",
        "addressing": {"agent_name": "Atlas"},
    },
    participants=[
        {
            "id": "p_maya",
            "name": "Maya",
            "tools": [
                {
                    "type": "mcp",
                    "server_label": "calendar",
                    "server_url": "https://mcp.example.com/calendar",
                    "authorization": os.environ["MAYA_CALENDAR_TOKEN"],
                }
            ],
        },
        {"id": "p_theo", "name": "Theo"},
    ],
)


def ask(author, content):
    events = client.sessions.events.create(
        session.id,
        events=[{"type": "session.input.message", "author": author, "content": content}],
    )
    for event in events:
        if not isinstance(event, ItemDoneEvent):
            continue
        if isinstance(event.item, McpCall):
            print(f"{event.item.name} ran for {event.item.on_behalf_of}")
        elif isinstance(event.item, RefusedCall):
            print(f"Refused: {event.item.code}")


ask("p_maya", "Atlas, what is on my calendar today?")  # runs with Maya's token
ask("p_theo", "Atlas, what is on Maya's calendar?")  # refused: the tool is Maya's
