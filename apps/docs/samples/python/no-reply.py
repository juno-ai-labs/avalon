from rally import Rally
from rally.types import NoReply

client = Rally()

response = client.responses.create(
    model="deepseek/deepseek-v4.1-flash-1214",
    participants=[
        {"id": "p_maya", "name": "Maya"},
        {"id": "p_theo", "name": "Theo"},
    ],
    addressing={"agent_name": "Atlas"},
    input=[{"role": "user", "author": "p_maya", "content": "Theo, did the launch email go out?"}],
)

for item in response.output:
    if isinstance(item, NoReply):
        print("No reply:", item.reason)
