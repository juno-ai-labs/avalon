# 1. The answer holds a function_call item with on_behalf_of: "p_theo".
curl "$RALLY_BASE_URL/v1/responses" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek/deepseek-v4.1-flash-1214",
    "participants": [{"id": "p_maya", "name": "Maya"}, {"id": "p_theo", "name": "Theo"}],
    "addressing": {"agent_name": "Atlas"},
    "tools": [{"type": "function", "name": "read_calendar", "description": "Reads the asker'"'"'s calendar for today."}],
    "input": [{"role": "user", "author": "p_theo", "content": "Atlas, am I free at noon?"}]
  }'

# 2. Run it as Theo, then send the call back unchanged with its output.
curl "$RALLY_BASE_URL/v1/responses" \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek/deepseek-v4.1-flash-1214",
    "participants": [{"id": "p_maya", "name": "Maya"}, {"id": "p_theo", "name": "Theo"}],
    "addressing": {"agent_name": "Atlas"},
    "tools": [{"type": "function", "name": "read_calendar", "description": "Reads the asker'"'"'s calendar for today."}],
    "input": [
      {"role": "user", "author": "p_theo", "content": "Atlas, am I free at noon?"},
      {"type": "function_call", "id": "fc_01", "call_id": "call_1", "name": "read_calendar",
       "arguments": "{}", "status": "completed", "on_behalf_of": "p_theo"},
      {"type": "function_call_output", "call_id": "call_1", "output": "p_theo is free from 12:00 to 13:30"}
    ]
  }'
