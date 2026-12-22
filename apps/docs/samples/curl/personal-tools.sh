. "$(dirname "$0")/_setup.sh"
SESSION_ID=$(new_session '{"agent":{"model":"m"},"participants":[{"id":"p_maya","name":"Maya","tools":[{"type":"mcp","server_label":"calendar","server_url":"https://mcp.example.com/calendar","authorization":"token"}]},{"id":"p_theo","name":"Theo"}]}')
# docs:start
# 1. Maya brings her calendar and her token.
curl "$RALLY_BASE_URL/v1/sessions" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "agent": {"model": "deepseek/deepseek-v4.1-flash-1214", "addressing": {"agent_name": "Atlas"}},
    "participants": [
      {"id": "p_maya", "name": "Maya", "tools": [{
        "type": "mcp",
        "server_label": "calendar",
        "server_url": "https://mcp.example.com/calendar",
        "authorization": "'"$MAYA_CALENDAR_TOKEN"'"
      }]},
      {"id": "p_theo", "name": "Theo"}
    ]
  }'

# 2. Maya asks: Rally runs the tool with her token.
curl "$RALLY_BASE_URL/v1/sessions/$SESSION_ID/events" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"events": [{"type": "session.input.message", "author": "p_maya",
       "content": "Atlas, what is on my calendar today?"}]}'

# 3. Theo asks: the call is refused, and the answer names Maya.
curl "$RALLY_BASE_URL/v1/sessions/$SESSION_ID/events" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"events": [{"type": "session.input.message", "author": "p_theo",
       "content": "Atlas, what is on Maya'"'"'s calendar?"}]}'
# docs:end
