package scratchpad

import (
	"encoding/json"
	"testing"
)

const testDoc = `{
  "type": "doc",
  "content": [
    {"type": "paragraph", "content": [{"type": "text", "text": "notes"}]},
    {"type": "sketch", "attrs": {"variationId": 41}},
    {"type": "bullet_list", "content": [
      {"type": "list_item", "content": [
        {"type": "sketch", "attrs": {"variationId": 42}}
      ]}
    ]},
    {"type": "sketch", "attrs": {"variationId": 0}},
    {"type": "snippet", "attrs": {"variationId": 43}}
  ]
}`

func TestExtractVariationIDs(t *testing.T) {
	ids, err := ExtractVariationIDs(json.RawMessage(testDoc))
	if err != nil {
		t.Fatal(err)
	}
	if len(ids) != 3 || ids[0] != 41 || ids[1] != 42 || ids[2] != 43 {
		t.Fatalf("expected [41 42 43] (nested included, legacy 'snippet' type included, malformed dropped), got %v", ids)
	}
}

func TestSummary(t *testing.T) {
	preview, ids, err := Summary(json.RawMessage(testDoc), 20)
	if err != nil {
		t.Fatal(err)
	}
	if preview != "notes" {
		t.Errorf("preview wrong: %q", preview)
	}
	if len(ids) != 3 {
		t.Errorf("variation ids wrong: %v", ids)
	}
}

func TestTextBlocks(t *testing.T) {
	doc := json.RawMessage(`{"type":"doc","content":[
		{"type":"heading","attrs":{"level":1},"content":[{"type":"text","text":"Title"}]},
		{"type":"paragraph","content":[
			{"type":"text","text":"before "},
			{"type":"noteRef","attrs":{"noteId":3,"text":"noted run"}},
			{"type":"text","text":" after"},
			{"type":"hard_break"},
			{"type":"text","text":"next line","marks":[{"type":"em"}]}]},
		{"type":"sketch","attrs":{"variationId":9}},
		{"type":"noteBlock","attrs":{"noteId":4}},
		{"type":"paragraph"},
		{"type":"bullet_list","content":[{"type":"list_item","content":[
			{"type":"paragraph","content":[{"type":"text","text":"in a list"}]}]}]},
		{"type":"table","content":[{"type":"table_row","content":[{"type":"table_cell","content":[
			{"type":"paragraph","content":[{"type":"text","text":"in a cell"}]}]}]}]}
	]}`)
	got, err := TextBlocks(doc)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"Title", "before noted run after\nnext line", "", "in a list", "in a cell"}
	if len(got) != len(want) {
		t.Fatalf("got %q want %q", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("block %d: got %q want %q", i, got[i], want[i])
		}
	}
}
