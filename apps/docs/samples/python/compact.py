from rally import Rally

client = Rally()
model = "deepseek/deepseek-v4.1-flash-1214"
participants = [{"id": "p_maya", "name": "Maya"}, {"id": "p_theo", "name": "Theo"}]

transcript = [
    {"role": "user", "author": "p_maya", "content": "Atlas, we ship on Friday."},
    {"role": "assistant", "content": "Noted: the release is on Friday."},
    {"role": "user", "author": "p_theo", "content": "Atlas, what is left to do?"},
]

compacted = client.responses.compact(model=model, participants=participants, input=transcript)
transcript = compacted.output  # one compaction item, then the unanswered messages

response = client.responses.create(model=model, participants=participants, input=transcript)
print(response.output_text)
