# --retry covers 408, 429 and 5xx answers, and honors Retry-After.
curl --retry 2 --max-time 120 "$RALLY_BASE_URL/v1/responses" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "deepseek/deepseek-v4.1-flash-1214", "input": "Say hello."}'
