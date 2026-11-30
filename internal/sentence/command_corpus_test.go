package sentence

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

// The &-command grammar's shared corpus: the browser's WriteSysCommand.parse
// runs the same cases (tests/test-command-corpus-units.js), so the two parsers
// cannot drift apart (they had: Go did not know &footnote).
func TestParseCommand_SharedCorpus(t *testing.T) {
	raw, err := os.ReadFile("../../tests/fixtures/command-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	type parsed struct {
		Kind    string   `json:"kind"`
		Slug    string   `json:"slug"`
		Slugs   []string `json:"slugs"`
		Args    []string `json:"args"`
		Raw     string   `json:"raw"`
		Unknown bool     `json:"unknown"`
	}
	var corpus struct {
		Cases []struct {
			Input string  `json:"input"`
			Want  *parsed `json:"want"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &corpus); err != nil {
		t.Fatal(err)
	}
	if len(corpus.Cases) == 0 {
		t.Fatal("empty corpus")
	}
	for _, c := range corpus.Cases {
		cmd, ok := ParseCommand(c.Input)
		var got *parsed
		if ok {
			got = &parsed{Kind: string(cmd.Kind), Slug: cmd.Slug, Slugs: cmd.Slugs, Args: cmd.Args, Raw: cmd.Raw, Unknown: cmd.Unknown}
			if got.Slugs == nil {
				got.Slugs = []string{}
			}
			if got.Args == nil {
				got.Args = []string{}
			}
		}
		if !reflect.DeepEqual(got, c.Want) {
			g, _ := json.Marshal(got)
			w, _ := json.Marshal(c.Want)
			t.Errorf("ParseCommand(%q) = %s, want %s", c.Input, g, w)
		}
	}
}

// A footnote alone on its sentence was accepted while Go parsed it as an
// unknown command; knowing it must not start failing migrations.
func TestValidateSentenceText_LoneFootnoteStillValid(t *testing.T) {
	for _, s := range []string{"&footnote{A note alone.}", "Prose with a note.&footnote{Here.}"} {
		if err := ValidateSentenceText(s); err != nil {
			t.Errorf("ValidateSentenceText(%q) = %v, want nil", s, err)
		}
	}
	if err := ValidateSentenceText("&reference#ch1{see}"); err == nil {
		t.Error("a lone &reference (inline-only, not tolerated) should still be refused")
	}
}
