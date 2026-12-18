package search

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/models"
	"github.com/slackwing/manuscript-studio/internal/problem"
)

func mustCompile(t *testing.T, q string) *Query {
	t.Helper()
	c, err := Compile(q)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// The exact-phrase rule's shared corpus — web/js/search-phrase.js runs the
// same cases (tests/test-search-units.js).
func TestCompile_SharedCorpus(t *testing.T) {
	raw, err := os.ReadFile("../../tests/fixtures/search-phrase-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var corpus struct {
		Cases []struct {
			Q       string   `json:"q"`
			Text    string   `json:"text"`
			Matches []string `json:"matches"`
		} `json:"cases"`
		Invalid []string `json:"invalid"`
	}
	if err := json.Unmarshal(raw, &corpus); err != nil {
		t.Fatal(err)
	}
	if len(corpus.Cases) == 0 || len(corpus.Invalid) == 0 {
		t.Fatal("empty corpus")
	}
	for _, tc := range corpus.Cases {
		q := mustCompile(t, tc.Q)
		got := []string{}
		for _, m := range q.Find(tc.Text) {
			got = append(got, tc.Text[m[0]:m[1]])
		}
		if strings.Join(got, "|") != strings.Join(tc.Matches, "|") || len(got) != len(tc.Matches) {
			t.Errorf("%q in %q: got %q want %q", tc.Q, tc.Text, got, tc.Matches)
		}
	}
	for _, q := range corpus.Invalid {
		if _, err := Compile(q); err == nil {
			t.Errorf("Compile(%q) accepted", q)
		}
	}
}

func TestCompile_Refuses(t *testing.T) {
	for _, q := range []string{"", "   \n", strings.Repeat("x", MaxQueryLen+1)} {
		_, err := Compile(q)
		var pe *problem.Error
		if !errors.As(err, &pe) || pe.Kind != problem.Invalid {
			t.Errorf("Compile(%.10q): got %v, want an Invalid problem", q, err)
		}
	}
	if q := mustCompile(t, " a  b "); q.Text != "a b" {
		t.Errorf("Text = %q", q.Text)
	}
}

func TestUTF16Len(t *testing.T) {
	for s, want := range map[string]int{"": 0, "abc": 3, "é—": 2, "😀x": 3} {
		if got := UTF16Len(s); got != want {
			t.Errorf("UTF16Len(%q) = %d want %d", s, got, want)
		}
	}
}

func TestSnip(t *testing.T) {
	text := "one\n\n\ttwo\nthree\nfour\n  five ahead MATCH behind six  \nseven\n\n\neight\nnine\nten"
	i := strings.Index(text, "MATCH")
	s := Snip(text, i, i+5)
	want := Snippet{Before: "two\nthree\nfour\nfive ahead ", Match: "MATCH", After: " behind six\nseven\neight\nnine", CutBefore: true, CutAfter: true}
	if s != want {
		t.Errorf("got  %+v\nwant %+v", s, want)
	}
	// Few lines around: nothing is cut.
	s = Snip("a\nb MATCH c\nd", 4, 9)
	if s.Before != "a\nb " || s.After != " c\nd" || s.CutBefore || s.CutAfter {
		t.Errorf("short: %+v", s)
	}
	// One long line: the word cap cuts both sides.
	words := strings.Repeat("w ", 100)
	long := words + "MATCH " + words
	s = Snip(long, len(words), len(words)+5)
	if n := len(strings.Fields(s.Before)); n != ContextWords || !s.CutBefore {
		t.Errorf("before: %d words, cut %v", n, s.CutBefore)
	}
	if n := len(strings.Fields(s.After)); n != ContextWords || !s.CutAfter {
		t.Errorf("after: %d words, cut %v", n, s.CutAfter)
	}
	// A match at a line's start keeps the break before it.
	s = Snip("x\nMATCH", 2, 7)
	if s.Before != "x\n" {
		t.Errorf("line start: %q", s.Before)
	}
}

type fakeStore struct {
	notes     []database.HomeNote
	pads      []models.Scratchpad
	vars      []database.SearchVariation
	sentences map[int][]models.Sentence // manuscript id → its latest version
	origins   map[string]time.Time
}

func (f *fakeStore) ListNotesForSearch(context.Context, string) ([]database.HomeNote, error) {
	return f.notes, nil
}
func (f *fakeStore) ListScratchpadsWithDocs(context.Context, string) ([]models.Scratchpad, error) {
	return f.pads, nil
}
func (f *fakeStore) ListVariationsForSearch(context.Context, string) ([]database.SearchVariation, error) {
	return f.vars, nil
}
func (f *fakeStore) GetLatestMigration(_ context.Context, id int) (*models.Migration, error) {
	if _, ok := f.sentences[id]; !ok {
		return nil, nil
	}
	return &models.Migration{MigrationID: id}, nil
}
func (f *fakeStore) GetSentencesByMigration(_ context.Context, id int) ([]models.Sentence, error) {
	return f.sentences[id], nil
}
func (f *fakeStore) SentenceOrigins(_ context.Context, ids []string) (map[string]time.Time, error) {
	out := map[string]time.Time{}
	for _, id := range ids {
		if t, ok := f.origins[id]; ok {
			out[id] = t
		}
	}
	return out, nil
}

func day(d int) time.Time   { return time.Date(2026, 12, d, 0, 0, 0, 0, time.UTC) }
func strp(s string) *string { return &s }
func intp(i int) *int       { return &i }

func TestRun(t *testing.T) {
	doc := json.RawMessage(`{"type":"doc","content":[
		{"type":"paragraph","content":[{"type":"text","text":"Walk down Harbor Road."}]},
		{"type":"sketch","attrs":{"variationId":7}},
		{"type":"paragraph","content":[{"type":"text","text":"Then 😀 harbor road again."}]}]}`)
	st := &fakeStore{
		notes: []database.HomeNote{
			{NoteID: 2, Body: strp("é harbor road, and harbor road"), CreatedAt: day(9)},
			{NoteID: 1, Body: strp("nothing here"), CreatedAt: day(8)},
		},
		pads: []models.Scratchpad{{ScratchpadID: 5, Title: "", Doc: doc, CreatedAt: day(3)}},
		vars: []database.SearchVariation{
			{VariationID: 7, SketchID: "sk", Ordinal: 2, State: "draft", Text: "He crossed harbor road.", CreatedAt: day(6), ScratchpadID: intp(5), PadTitle: "Pad"},
			{VariationID: 8, SketchID: "sk2", Ordinal: 1, State: "draft", Text: "harbor road, homeless", CreatedAt: day(1)},
		},
		sentences: map[int][]models.Sentence{
			40: {
				{SentenceID: "s0", Text: "They met on harbor", CreatedAt: day(10)},
				{SentenceID: "s1", Text: "road at noon.", CreatedAt: day(10)},
				{SentenceID: "s2", Text: "\n\tLater, harbor road.", CreatedAt: day(10)},
			},
		},
		origins: map[string]time.Time{"s0": day(4), "s2": day(7)},
	}
	res, err := Run(context.Background(), st, Input{Username: "u", Query: "Harbor  Road", Manuscripts: []Manuscript{{ID: 40, Title: "Book"}, {ID: 41, Title: "Empty"}}})
	if err != nil {
		t.Fatal(err)
	}
	if res.Query != "Harbor Road" {
		t.Errorf("Query = %q", res.Query)
	}
	// One note, two occurrences → two hits, UTF-16 offsets.
	if len(res.Notes) != 2 || res.Notes[0].Note.NoteID != 2 || res.Notes[0].Start != 2 || res.Notes[0].End != 13 || res.Notes[1].Start != 19 {
		t.Errorf("notes: %+v", res.Notes)
	}
	var got []string
	for _, c := range res.Cards {
		got = append(got, c.Kind+":"+c.Title+":"+c.SentenceID+":"+c.Match)
	}
	want := []string{
		"manuscript:Book:s2:harbor road", // first written day 7
		"sketch:Pad::harbor road",        // day 6
		"manuscript:Book:s0:harbor road", // day 4 — runs across two sentences: the card is the first one's
		"pad:Untitled::Harbor Road",      // day 3, reading order within the pad
		"pad:Untitled::harbor road",
		"sketch:::harbor road", // day 1, a sketch with no pad
	}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Errorf("cards:\n got %q\nwant %q", got, want)
	}
	for _, c := range res.Cards {
		switch {
		case c.Kind == KindPad && c.Match == "Harbor Road" && (c.Block != 0 || c.Offset != 10):
			t.Errorf("pad hit 1 at block %d offset %d", c.Block, c.Offset)
		case c.Kind == KindPad && c.Match == "harbor road" && (c.Block != 1 || c.Offset != 8):
			t.Errorf("pad hit 2 at block %d offset %d (😀 is 2 UTF-16 units)", c.Block, c.Offset)
		case c.Kind == KindPad && c.Match == "harbor road" && c.Before != "Walk down Harbor Road.\nThen 😀 ":
			t.Errorf("pad context crosses blocks: %q", c.Before)
		case c.Kind == KindSketch && c.VariationID == 7 && (c.ScratchpadID != 5 || c.Offset != 11 || c.Ordinal != 2 || c.TextLength != 23):
			t.Errorf("sketch card: %+v", c)
		}
	}
	if res.Truncated {
		t.Error("truncated")
	}
}

func TestRun_CapsKeepTheNewest(t *testing.T) {
	var notes []database.HomeNote
	for i := 0; i < MaxNoteHits/2+1; i++ {
		notes = append(notes, database.HomeNote{NoteID: i, Body: strp("x x"), CreatedAt: day(1)})
	}
	res, err := Run(context.Background(), &fakeStore{notes: notes}, Input{Query: "x"})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Notes) != MaxNoteHits || !res.Truncated || res.Notes[0].Note.NoteID != 0 {
		t.Errorf("%d hits, truncated %v", len(res.Notes), res.Truncated)
	}
}
