. "$(dirname "$0")/_setup.sh"
SESSION_ID=$(new_session '{"agent":{"model":"m","tools":[{"type":"function","name":"create_ticket"}]},"participants":[{"id":"p_maya","name":"Maya"}]}')
# docs:start
# 1. The turn hands you a function_call and waits. Its events end with
#    session.requires_action.
curl "$RALLY_BASE_URL/v1/sessions/$SESSION_ID/events" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"events": [{"type": "session.input.message", "author": "p_maya",
       "content": "Atlas, file a ticket for the demo."}]}' | tee turn.json

# 2. Post the result. The turn resumes in this request.
# docs:end
CALL_ID=$(sed -E 's/.*"call_id":"([^"]+)".*/\1/' turn.json); rm turn.json
# docs:start
curl "$RALLY_BASE_URL/v1/sessions/$SESSION_ID/events" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"events": [{"type": "session.input.tool_result", "call_id": "'"$CALL_ID"'",
       "output": "Filed as TICKET-42"}]}'
# docs:end
