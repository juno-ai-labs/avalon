. "$(dirname "$0")/_setup.sh"
SESSION_ID=$(new_session '{"agent":{"model":"m"},"participants":[{"id":"p_maya","name":"Maya"},{"id":"p_theo","name":"Theo"}]}')
# docs:start create
curl "$RALLY_BASE_URL/v1/sessions" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "agent": {
      "model": "deepseek/deepseek-v4.1-flash-1214",
      "instructions": "You help a small team plan their week.",
      "addressing": {"agent_name": "Atlas"}
    },
    "participants": [
      {"id": "p_maya", "name": "Maya"},
      {"id": "p_theo", "name": "Theo"}
    ]
  }'
# docs:end

# docs:start message
curl "$RALLY_BASE_URL/v1/sessions/$SESSION_ID/events" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "events": [{
      "type": "session.input.message",
      "author": "p_maya",
      "content": "Atlas, what should we do first?"
    }]
  }'
# docs:end
