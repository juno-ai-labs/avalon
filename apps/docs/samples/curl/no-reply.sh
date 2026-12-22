curl "$RALLY_BASE_URL/v1/responses" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek/deepseek-v4.1-flash-1214",
    "participants": [
      {"id": "p_maya", "name": "Maya"},
      {"id": "p_theo", "name": "Theo"}
    ],
    "addressing": {"agent_name": "Atlas"},
    "input": [{"role": "user", "author": "p_maya", "content": "Theo, did the launch email go out?"}]
  }'
