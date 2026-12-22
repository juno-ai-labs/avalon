from rally import Rally

client = Rally()
session = client.sessions.create(
    agent={"model": "deepseek/deepseek-v4.1-flash-1214"}, participants=[{"id": "p_theo", "name": "Theo"}]
)

# docs:start
from rally.types import TurnCompletedEvent, TurnOutputTextDeltaEvent

with client.sessions.events.create(
    session.id,
    events=[
        {
            "type": "session.input.message",
            "author": "p_theo",
            "content": "Atlas, summarize the plan.",
        }
    ],
    stream=True,
) as stream:
    for event in stream:
        if isinstance(event, TurnOutputTextDeltaEvent):
            print(event.delta, end="", flush=True)
        elif isinstance(event, TurnCompletedEvent):
            print("\ncost:", event.usage.cost)
# docs:end
