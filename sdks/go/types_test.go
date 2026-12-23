package rally_test

import (
	"encoding/json"
	"testing"

	rally "github.com/juno-ai-labs/avalon/sdks/go/v2"
)

func TestAnOutputItemIsSentBackWithEveryFieldItArrivedWith(t *testing.T) {
	// A function call made for no one in a conversation with participants:
	// Rally needs on_behalf_of back, null included.
	received := `{"type":"function_call","id":"fc_1","call_id":"c1","name":"f","arguments":"{}","status":"completed","on_behalf_of":null,"future_field":{"a":1}}`
	var item rally.OutputItem
	if err := json.Unmarshal([]byte(received), &item); err != nil {
		t.Fatal(err)
	}
	if item.OnBehalfOf != nil || item.CallID != "c1" || item.Name != "f" {
		t.Errorf("item = %+v", item)
	}
	sent, err := json.Marshal(rally.InputItems(item))
	if err != nil {
		t.Fatal(err)
	}
	if want := `[{"arguments":"{}","call_id":"c1","future_field":{"a":1},"id":"fc_1","name":"f","on_behalf_of":null,"status":"completed","type":"function_call"}]`; string(sent) != want {
		t.Errorf("sent %s, want %s", sent, want)
	}
}

func TestAChangeToAReceivedOutputItemIsSent(t *testing.T) {
	var item rally.OutputItem
	if err := json.Unmarshal([]byte(`{"type":"function_call","call_id":"c1","name":"f","arguments":"{}","on_behalf_of":null}`), &item); err != nil {
		t.Fatal(err)
	}
	item.Arguments = `{"edited":true}`
	item.OnBehalfOf = rally.Ptr("ann")
	sent, err := json.Marshal(item)
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"arguments":"{\"edited\":true}","call_id":"c1","name":"f","on_behalf_of":"ann","type":"function_call"}`; string(sent) != want {
		t.Errorf("sent %s, want %s", sent, want)
	}
}

func TestAnOutputItemBuiltByHandCanSendANullOnBehalfOf(t *testing.T) {
	sent, err := json.Marshal(rally.OutputItem{Type: "function_call", CallID: "c1", Name: "f", Arguments: "{}", Extra: map[string]any{"on_behalf_of": nil}})
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"arguments":"{}","call_id":"c1","name":"f","on_behalf_of":null,"type":"function_call"}`; string(sent) != want {
		t.Errorf("sent %s, want %s", sent, want)
	}
}

func TestAnOutputItemBuiltByHandSendsItsFields(t *testing.T) {
	sent, err := json.Marshal(rally.OutputItem{Type: "function_call", CallID: "c1", Name: "f", Arguments: "{}", OnBehalfOf: rally.Ptr("ann")})
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"type":"function_call","call_id":"c1","name":"f","arguments":"{}","on_behalf_of":"ann"}`; string(sent) != want {
		t.Errorf("sent %s, want %s", sent, want)
	}
}

func TestContentIsAStringOrParts(t *testing.T) {
	var fromString, fromParts, fromNull rally.Content
	if err := json.Unmarshal([]byte(`"hi"`), &fromString); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(`[{"type":"input_text","text":"hi"},{"type":"input_image","image_url":"https://example.com/a.png"}]`), &fromParts); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(`null`), &fromNull); err != nil {
		t.Fatal(err)
	}
	if fromString.Text != "hi" || fromString.Parts != nil || fromNull.Text != "" || fromNull.Parts != nil {
		t.Errorf("string, null = %+v, %+v", fromString, fromNull)
	}
	if len(fromParts.Parts) != 2 || fromParts.Parts[0].Text != "hi" || string(fromParts.Parts[1].Extra["image_url"].(json.RawMessage)) != `"https://example.com/a.png"` {
		t.Errorf("parts = %+v", fromParts)
	}
	again, err := json.Marshal(fromParts)
	if err != nil {
		t.Fatal(err)
	}
	if want := `[{"type":"input_text","text":"hi"},{"image_url":"https://example.com/a.png","type":"input_image"}]`; string(again) != want {
		t.Errorf("parts sent as %s, want %s", again, want)
	}
	if empty, _ := json.Marshal(rally.Text("")); string(empty) != `""` {
		t.Errorf("empty text sent as %s", empty)
	}
	if none, _ := json.Marshal(rally.Parts()); string(none) != `[]` {
		t.Errorf("no parts sent as %s", none)
	}
}

func TestAToolKeepsWhatItDoesNotName(t *testing.T) {
	var tool rally.Tool
	if err := json.Unmarshal([]byte(`{"type":"mcp","server_label":"calc","server_url":"https://mcp.example.com","allowed_tools":{"tool_names":["add"]},"require_approval":"never"}`), &tool); err != nil {
		t.Fatal(err)
	}
	if tool.ServerLabel != "calc" || len(tool.AllowedTools) != 1 || tool.AllowedTools[0] != "add" {
		t.Errorf("tool = %+v", tool)
	}
	if len(tool.Extra) != 1 || string(tool.Extra["require_approval"].(json.RawMessage)) != `"never"` {
		t.Errorf("extra = %v, want only require_approval", tool.Extra)
	}
	again, err := json.Marshal(tool)
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"allowed_tools":["add"],"require_approval":"never","server_label":"calc","server_url":"https://mcp.example.com","type":"mcp"}`; string(again) != want {
		t.Errorf("sent %s, want %s", again, want)
	}
}

func TestASessionReadsItsAgentAndKeepsUnknownFields(t *testing.T) {
	data := `{"id":"sess_1","object":"session","status":"idle","agent":{"model":"m","temperature":0,"top_k":4,"tools":[{"type":"function","name":"f"}]},"participants":[{"id":"ann","object":"session.participant","name":"Ann","tools":[],"metadata":{}}],"budget":{"limit":5,"used":0.25},"usage":{"cost":0.25,"by_participant":{"ann":0.25}},"last_sequence":7,"metadata":{"k":"v"},"created_at":1797491320,"region":"eu"}`
	var session rally.Session
	if err := json.Unmarshal([]byte(data), &session); err != nil {
		t.Fatal(err)
	}
	agent := session.Agent
	if agent.Model != "m" || agent.Temperature == nil || *agent.Temperature != 0 || len(agent.Tools) != 1 || string(agent.Extra["top_k"].(json.RawMessage)) != "4" || len(agent.Extra) != 1 {
		t.Errorf("agent = %+v", agent)
	}
	if session.Budget == nil || session.Budget.Used != 0.25 || session.Usage.ByParticipant["ann"] != 0.25 || session.LastSequence != 7 {
		t.Errorf("session = %+v", session)
	}
	if p := session.Participants[0]; p.ID != "ann" || string(p.Extra["object"].(json.RawMessage)) != `"session.participant"` {
		t.Errorf("participant = %+v", p)
	}
	if string(session.Raw) != data {
		t.Errorf("Raw = %s", session.Raw)
	}
}

func TestSessionEventsReadBothFormsOfCallIDs(t *testing.T) {
	var waiting, interrupted rally.SessionEvent
	if err := json.Unmarshal([]byte(`{"type":"session.requires_action","turn_id":"turn_1","call_ids":[{"call_id":"c1","expires_at":1797491389}]}`), &waiting); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(`{"type":"session.turn.interrupted","turn_id":"turn_1","call_ids":["c1","c2"],"usage":{"cost":0.1,"input_tokens":1,"output_tokens":2,"participant":null}}`), &interrupted); err != nil {
		t.Fatal(err)
	}
	if len(waiting.CallIDs) != 1 || waiting.CallIDs[0] != (rally.WaitingCall{CallID: "c1", ExpiresAt: 1797491389}) {
		t.Errorf("waiting = %+v", waiting.CallIDs)
	}
	if len(interrupted.CallIDs) != 2 || interrupted.CallIDs[1] != (rally.WaitingCall{CallID: "c2"}) || interrupted.Usage.OutputTokens != 2 || interrupted.Usage.Participant != nil {
		t.Errorf("interrupted = %+v %+v", interrupted.CallIDs, interrupted.Usage)
	}
}

func TestClientEventsSendTheirType(t *testing.T) {
	sent, err := json.Marshal(rally.EventNewParams{Events: []rally.ClientEvent{
		rally.MessageEvent{Author: "ann", Content: rally.Text("hi"), Reply: "never", Delivery: "steer", Extra: map[string]any{"x": 1}},
		rally.ToolResultEvent{CallID: "c1", Output: rally.Text(""), IsError: true},
	}})
	if err != nil {
		t.Fatal(err)
	}
	want := `{"events":[{"author":"ann","content":"hi","delivery":"steer","reply":"never","type":"session.input.message","x":1},{"type":"session.input.tool_result","call_id":"c1","output":"","is_error":true}]}`
	if string(sent) != want {
		t.Errorf("sent %s\nwant %s", sent, want)
	}
}

func TestAParticipantPutIsWrittenWithItsEvents(t *testing.T) {
	received := `{"id":"ann","object":"session.participant","name":"Ann","events":[{"id":"evt_1","sequence":3,"type":"session.participant.joined","participant_id":"ann"}]}`
	var put rally.ParticipantPut
	if err := json.Unmarshal([]byte(received), &put); err != nil {
		t.Fatal(err)
	}
	sent, err := json.Marshal(put)
	if err != nil {
		t.Fatal(err)
	}
	var back struct {
		ID     string `json:"id"`
		Object string `json:"object"`
		Name   string `json:"name"`
		Events []struct {
			ID            string `json:"id"`
			Sequence      int64  `json:"sequence"`
			Type          string `json:"type"`
			ParticipantID string `json:"participant_id"`
		} `json:"events"`
	}
	if err := json.Unmarshal(sent, &back); err != nil {
		t.Fatal(err)
	}
	if back.ID != "ann" || back.Object != "session.participant" || back.Name != "Ann" || len(back.Events) != 1 ||
		back.Events[0].ID != "evt_1" || back.Events[0].Sequence != 3 || back.Events[0].Type != "session.participant.joined" || back.Events[0].ParticipantID != "ann" {
		t.Errorf("json.Marshal = %s, want the participant and its one event", sent)
	}
}
