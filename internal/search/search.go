package search

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/models"
	"github.com/slackwing/manuscript-studio/internal/scratchpad"
	"github.com/slackwing/manuscript-studio/internal/sentence"
)

// Caps on one search — a common word would otherwise return thousands.
// Results are sorted first, so the cut keeps the newest.
const (
	MaxNoteHits = 200
	MaxCards    = 300
)

// Store is what a search reads (*database.DB).
type Store interface {
	ListNotesForSearch(ctx context.Context, username string) ([]database.HomeNote, error)
	ListScratchpadsWithDocs(ctx context.Context, userID string) ([]models.Scratchpad, error)
	ListVariationsForSearch(ctx context.Context, username string) ([]database.SearchVariation, error)
	GetLatestMigration(ctx context.Context, manuscriptID int) (*models.Migration, error)
	GetSentencesByMigration(ctx context.Context, migrationID int) ([]models.Sentence, error)
	SentenceOrigins(ctx context.Context, sentenceIDs []string) (map[string]time.Time, error)
}

// Manuscript is one book the caller may read, as they know it.
type Manuscript struct {
	ID    int
	Title string
}

type Input struct {
	Username    string
	Query       string
	Manuscripts []Manuscript // only these are searched: the caller decides who may see what
}

// NoteHit is one occurrence in a note's body. A note with three occurrences
// is three hits — the page shows the note three times. Start/End are
// UTF-16 offsets into the body.
type NoteHit struct {
	Note       database.HomeNote
	Start, End int
}

// Card kinds.
const (
	KindManuscript = "manuscript"
	KindPad        = "pad"
	KindSketch     = "sketch"
)

// Card is one occurrence in a pad, a sketch variation or a manuscript.
type Card struct {
	Kind      string    `json:"kind"`
	Title     string    `json:"title"`
	CreatedAt time.Time `json:"created_at"`
	// manuscript: the book and the sentence the match starts in.
	ManuscriptID int    `json:"manuscript_id,omitempty"`
	SentenceID   string `json:"sentence_id,omitempty"`
	// pad and sketch: the pad (a sketch's is where its widget lives; 0 when
	// it lives nowhere).
	ScratchpadID int `json:"scratchpad_id,omitempty"`
	// pad: which textblock (scratchpad.TextBlocks), and where in it.
	// sketch: where in the variation's text. UTF-16 offsets.
	Block  int `json:"block"`
	Offset int `json:"offset"`
	// sketch: which variation, and its text's length (UTF-16) — the page
	// scales Offset onto the rendered preview.
	TextLength  int    `json:"text_length,omitempty"`
	VariationID int    `json:"variation_id,omitempty"`
	SketchID    string `json:"sketch_id,omitempty"`
	Ordinal     int    `json:"ordinal,omitempty"`
	State       string `json:"state,omitempty"`
	Snippet
}

type Result struct {
	Query     string
	Notes     []NoteHit
	Cards     []Card
	Truncated bool
}

// Run searches everything of the caller's. Notes come newest created
// first; cards newest created first across kinds (a pad's or variation's
// own creation, a sentence's first writing), a container's hits in reading
// order.
func Run(ctx context.Context, st Store, in Input) (*Result, error) {
	q, err := Compile(in.Query)
	if err != nil {
		return nil, err
	}
	res := &Result{Query: q.Text}
	if res.Notes, err = noteHits(ctx, st, q, in.Username); err != nil {
		return nil, err
	}
	var cards []Card
	for _, find := range []func() ([]Card, error){
		func() ([]Card, error) { return padCards(ctx, st, q, in.Username) },
		func() ([]Card, error) { return sketchCards(ctx, st, q, in.Username) },
		func() ([]Card, error) { return manuscriptCards(ctx, st, q, in.Manuscripts) },
	} {
		c, err := find()
		if err != nil {
			return nil, err
		}
		cards = append(cards, c...)
	}
	sort.SliceStable(cards, func(i, j int) bool { return cards[i].CreatedAt.After(cards[j].CreatedAt) })
	if len(res.Notes) > MaxNoteHits {
		res.Notes, res.Truncated = res.Notes[:MaxNoteHits], true
	}
	if len(cards) > MaxCards {
		cards, res.Truncated = cards[:MaxCards], true
	}
	res.Cards = cards
	return res, nil
}

func noteHits(ctx context.Context, st Store, q *Query, username string) ([]NoteHit, error) {
	notes, err := st.ListNotesForSearch(ctx, username)
	if err != nil {
		return nil, err
	}
	var out []NoteHit
	for _, n := range notes {
		if n.Body == nil {
			continue
		}
		body := *n.Body
		for _, m := range q.Find(body) {
			start := UTF16Len(body[:m[0]])
			out = append(out, NoteHit{Note: n, Start: start, End: start + UTF16Len(body[m[0]:m[1]])})
		}
	}
	return out, nil
}

func padCards(ctx context.Context, st Store, q *Query, username string) ([]Card, error) {
	pads, err := st.ListScratchpadsWithDocs(ctx, username)
	if err != nil {
		return nil, err
	}
	var out []Card
	for _, p := range pads {
		blocks, err := scratchpad.TextBlocks(p.Doc)
		if err != nil {
			continue // an unreadable doc has nothing to find; the pad still opens
		}
		// Context runs across blocks (the paragraphs around a hit); a match
		// stays inside one block.
		joined := strings.Join(blocks, "\n")
		at := 0
		for b, text := range blocks {
			for _, m := range q.Find(text) {
				c := Card{
					Kind: KindPad, Title: titleOr(p.Title), CreatedAt: p.CreatedAt, ScratchpadID: p.ScratchpadID,
					Block: b, Offset: UTF16Len(text[:m[0]]),
				}
				c.Snippet = Snip(joined, at+m[0], at+m[1])
				out = append(out, c)
			}
			at += len(text) + 1
		}
	}
	return out, nil
}

func sketchCards(ctx context.Context, st Store, q *Query, username string) ([]Card, error) {
	vs, err := st.ListVariationsForSearch(ctx, username)
	if err != nil {
		return nil, err
	}
	var out []Card
	for _, v := range vs {
		for _, m := range q.Find(v.Text) {
			c := Card{
				Kind: KindSketch, Title: v.PadTitle, CreatedAt: v.CreatedAt,
				Offset: UTF16Len(v.Text[:m[0]]), TextLength: UTF16Len(v.Text), VariationID: v.VariationID,
				SketchID: v.SketchID, Ordinal: v.Ordinal, State: v.State,
			}
			if v.ScratchpadID != nil {
				c.ScratchpadID = *v.ScratchpadID
				c.Title = titleOr(v.PadTitle)
			}
			c.Snippet = Snip(v.Text, m[0], m[1])
			out = append(out, c)
		}
	}
	return out, nil
}

// manuscriptCards searches each book's latest version as its file reads
// (sentence.ReconstructSpans), so a phrase may run across sentences; a card
// points at the sentence the match starts in.
func manuscriptCards(ctx context.Context, st Store, q *Query, books []Manuscript) ([]Card, error) {
	var out []Card
	var ids []string
	for _, bk := range books {
		mig, err := st.GetLatestMigration(ctx, bk.ID)
		if err != nil {
			return nil, err
		}
		if mig == nil {
			continue
		}
		rows, err := st.GetSentencesByMigration(ctx, mig.MigrationID)
		if err != nil {
			return nil, err
		}
		texts := make([]string, len(rows))
		for i, r := range rows {
			texts[i] = r.Text
		}
		text, starts := sentence.ReconstructSpans(texts)
		for _, m := range q.Find(text) {
			i := sort.Search(len(starts), func(k int) bool { return starts[k] > m[0] }) - 1
			if i < 0 {
				i = 0
			}
			c := Card{
				Kind: KindManuscript, Title: bk.Title, CreatedAt: rows[i].CreatedAt,
				ManuscriptID: bk.ID, SentenceID: rows[i].SentenceID,
			}
			c.Snippet = Snip(text, m[0], m[1])
			out = append(out, c)
			ids = append(ids, rows[i].SentenceID)
		}
	}
	origins, err := st.SentenceOrigins(ctx, ids)
	if err != nil {
		return nil, err
	}
	for i := range out {
		if t, ok := origins[out[i].SentenceID]; ok {
			out[i].CreatedAt = t
		}
	}
	return out, nil
}

func titleOr(t string) string {
	if strings.TrimSpace(t) == "" {
		return "Untitled"
	}
	return t
}
