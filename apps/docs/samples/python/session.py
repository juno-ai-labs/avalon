# docs:start create
from rally import Rally

client = Rally()

session = client.sessions.create(
    agent={
        "model": "deepseek/deepseek-v4.1-flash-1214",
        "instructions": "You help a small team plan their week.",
        "addressing": {"agent_name": "Atlas"},
    },
    participants=[
        {"id": "p_maya", "name": "Maya"},
        {"id": "p_theo", "name": "Theo"},
    ],
)

print(session.id)
# docs:end

# docs:start message
from rally.types import ItemDoneEvent, Message

events = client.sessions.events.create(
    session.id,
    events=[
        {
            "type": "session.input.message",
            "author": "p_maya",
            "content": "Atlas, what should we do first?",
        }
    ],
)

for event in events:
    if isinstance(event, ItemDoneEvent) and isinstance(event.item, Message):
        if event.item.role == "assistant":
            print(event.item.content)
# docs:end
