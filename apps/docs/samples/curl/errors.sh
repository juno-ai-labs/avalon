curl -i "$RALLY_BASE_URL/v1/responses" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "", "input": "Hello"}'
