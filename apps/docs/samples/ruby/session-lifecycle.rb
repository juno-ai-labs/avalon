require "rally"

rally = Rally::Client.new
session_id = rally.sessions.create(agent: { model: "deepseek/deepseek-v4.1-flash-1214" }, participants: [{ id: "p_maya", name: "Maya" }]).id

# docs:start retrieve
session = rally.sessions.retrieve(session_id)
puts "#{session.status} #{session.usage.cost}"
# docs:end

# docs:start update
updated = rally.sessions.update(session_id, budget: { limit: 5 }, metadata: { team: "growth" })
puts "budget: #{updated.budget.limit}"
# docs:end

# docs:start put-participant
ines = rally.sessions.participants.put(session_id, "p_ines", name: "Ines")
puts "joined: #{ines.name}"
# docs:end

# docs:start remove-participant
left = rally.sessions.participants.delete(session_id, "p_ines")
puts "removed: #{left.deleted}"
# docs:end

# docs:start list
after = 0
loop do
  page = rally.sessions.events.list(session_id, after: after, limit: 100)
  page.each { |event| puts "#{event.sequence} #{event.type}" }
  after = page.last_sequence
  break unless page.has_more
end
# docs:end

# docs:start delete
deleted = rally.sessions.delete(session_id)
puts "deleted: #{deleted.deleted}"
# docs:end
