from rally import Rally
from rally.types import ResponseCompletedEvent, ResponseOutputTextDeltaEvent

client = Rally()

with client.responses.create(
    model="deepseek/deepseek-v4.1-flash-1214",
    input="Write a haiku about Postgres.",
    stream=True,
) as stream:
    for event in stream:
        if isinstance(event, ResponseOutputTextDeltaEvent):
            print(event.delta, end="", flush=True)
        elif isinstance(event, ResponseCompletedEvent) and event.response.usage:
            print("\ncost:", event.response.usage.cost)
