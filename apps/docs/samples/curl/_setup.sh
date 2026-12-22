# Sourced by the samples that need a session. Never shown in the docs.
new_session() {
  curl -s "$RALLY_BASE_URL/v1/sessions" -H "Authorization: Bearer $RALLY_API_KEY" -H "Content-Type: application/json" \
    -d "$1" | sed -E 's/^\{"id":"([^"]+)".*/\1/'
}
