curl "$RALLY_BASE_URL/v1/responses/compact" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek/deepseek-v4.1-flash-1214",
    "participants": [{"id": "p_maya", "name": "Maya"}, {"id": "p_theo", "name": "Theo"}],
    "input": [
      {"role": "user", "author": "p_maya", "content": "Atlas, we ship on Friday."},
      {"role": "assistant", "content": "Noted: the release is on Friday."},
      {"role": "user", "author": "p_theo", "content": "Atlas, what is left to do?"}
    ]
  }'
