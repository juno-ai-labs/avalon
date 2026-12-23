from rally import Rally

client = Rally()
session_id = client.sessions.create(
    agent={"model": "deepseek/deepseek-v4.1-flash-1214"}, participants=[{"id": "p_maya", "name": "Maya"}]
).id

# docs:start retrieve
session = client.sessions.retrieve(session_id)
print(session.status, session.usage.cost)
# docs:end

# docs:start update
updated = client.sessions.update(session_id, budget={"limit": 5}, metadata={"team": "growth"})
print("budget:", updated.budget.limit)
# docs:end

# docs:start put-participant
ines = client.sessions.participants.put(session_id, "p_ines", name="Ines")
print("joined:", ines.name)
# docs:end

# docs:start remove-participant
left = client.sessions.participants.delete(session_id, "p_ines")
print("removed:", left.deleted)
# docs:end

# docs:start list
page = client.sessions.events.list(session_id, after=0, limit=100)
for event in page.auto_paging_iter():
    print(event.sequence, event.type)
# docs:end

# docs:start delete
deleted = client.sessions.delete(session_id)
print("deleted:", deleted.deleted)
# docs:end
