# Sourced by the samples that need a session. Never shown in the docs.
session_id() {
  sed -E 's/^\{"id":"([^"]+)".*/\1/'
}
new_session() {
  curl -s "$RALLY_BASE_URL/v1/sessions" -H "Authorization: Bearer $RALLY_API_KEY" -H "Content-Type: application/json" \
    -d "$1" | session_id
}
