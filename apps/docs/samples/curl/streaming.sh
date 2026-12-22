curl -N "$RALLY_BASE_URL/v1/responses" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek/deepseek-v4.1-flash-1214",
    "input": "Write a haiku about Postgres.",
    "stream": true
  }'
