. "$(dirname "$0")/_setup.sh"
SESSION_ID=$(new_session '{"agent":{"model":"m"},"participants":[{"id":"p_theo","name":"Theo"}]}')
# docs:start
curl -N "$RALLY_BASE_URL/v1/sessions/$SESSION_ID/events" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: text/event-stream" \
  -d '{"events": [{"type": "session.input.message", "author": "p_theo",
       "content": "Atlas, summarize the plan."}]}'
# docs:end
