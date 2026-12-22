from rally import Rally
from rally.types import FunctionCall

client = Rally()


def read_calendar(participant_id):
    return f"{participant_id} is free from 12:00 to 13:30"


request = {
    "model": "deepseek/deepseek-v4.1-flash-1214",
    "participants": [
        {"id": "p_maya", "name": "Maya"},
        {"id": "p_theo", "name": "Theo"},
    ],
    "addressing": {"agent_name": "Atlas"},
    "tools": [
        {
            "type": "function",
            "name": "read_calendar",
            "description": "Reads the asker's calendar for today.",
        }
    ],
}
transcript = [{"role": "user", "author": "p_theo", "content": "Atlas, am I free at noon?"}]

response = client.responses.create(**request, input=transcript)
transcript += response.output

for item in response.output:
    if isinstance(item, FunctionCall):
        # Run the call as the person it acts for, never as whoever typed last.
        output = read_calendar(item.on_behalf_of)
        transcript.append({"type": "function_call_output", "call_id": item.call_id, "output": output})

response = client.responses.create(**request, input=transcript)
print(response.output_text)
