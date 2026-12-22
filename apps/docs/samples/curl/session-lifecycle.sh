. "$(dirname "$0")/_setup.sh"
SESSION_ID=$(new_session '{"agent":{"model":"m"},"participants":[{"id":"p_maya","name":"Maya"}]}')
# docs:start retrieve
curl "$RALLY_BASE_URL/v1/sessions/$SESSION_ID" \
  -H "Authorization: Bearer $RALLY_API_KEY"
# docs:end

# docs:start update
curl "$RALLY_BASE_URL/v1/sessions/$SESSION_ID" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"budget": {"limit": 5}, "metadata": {"team": "growth"}}'
# docs:end

# docs:start put-participant
curl -X PUT "$RALLY_BASE_URL/v1/sessions/$SESSION_ID/participants/p_ines" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "Ines"}'
# docs:end

# docs:start remove-participant
curl -X DELETE "$RALLY_BASE_URL/v1/sessions/$SESSION_ID/participants/p_ines" \
  -H "Authorization: Bearer $RALLY_API_KEY"
# docs:end

# docs:start list
curl "$RALLY_BASE_URL/v1/sessions/$SESSION_ID/events?after=0&limit=100" \
  -H "Authorization: Bearer $RALLY_API_KEY"
# docs:end

# docs:start delete
curl -X DELETE "$RALLY_BASE_URL/v1/sessions/$SESSION_ID" \
  -H "Authorization: Bearer $RALLY_API_KEY"
# docs:end
