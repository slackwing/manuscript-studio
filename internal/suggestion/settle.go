// Package suggestion holds the suggestion review rules that do not need a
// database: what "already applied" means and what a migration does to a
// sentence's suggestion group (SUGGESTION_REVIEW_RULES.md). The store loads
// the input and applies the decision; the rules are table-tested here.
package suggestion

import (
	"sort"
	"strings"

	"github.com/slackwing/manuscript-studio/internal/models"
)

// Key is what "already applied" compares: the author's characters EXACTLY —
// punctuation, case, *emphasis* — with only whitespace (and so the \n\t /
// \n\n structural markers) normalized. It used to drop punctuation and case:
// an accepted edit that only added a comma, an ellipsis or italics then
// looked identical to the unchanged sentence, and its group was retired
// (deleted) at the next migration (owner's report, 2026-10-18 — three edits
// lost at one re-segmentation). Missing an applied edit is harmless (a
// diff-less row until reviewed); deleting an unapplied one loses the
// author's work.
func Key(text string) string {
	return strings.Join(strings.Fields(text), " ")
}

// Window is how many committed sentences on each side of its own a
// suggestion may span and still count as applied. A large multi-sentence
// rewrite resegments into many committed sentences (a real 500-character
// rewrite split into 9 — the 2026-09-09 zombie-suggestion incident); 3
// missed it, and the un-consummated row would have re-applied and duplicated
// the passage on the next push. Push provenance is the primary detector; the
// window serves edits applied outside the studio.
const Window = 12

// Row is one suggestion on a sentence of the migration being settled.
type Row struct {
	ID         int
	SentenceID string
	UserID     string
	Text       string
	Status     *string // nil = unreviewed
	Stale      bool    // its sentence's text changed underneath it
	PushedIn   string  // push commit that carried it; "" = none
}

// SettleInput is the migration as settle sees it.
type SettleInput struct {
	Order []string          // the migration's sentence ids in document order
	Texts map[string]string // committed text by sentence id
	Rows  []Row
	// AppliedCommits: push commits verified to be ancestors of the migrated
	// commit. A row stamped with one is applied by construction — the only
	// way an applied deletion (empty text) or a rewrite that resegmented
	// past the window is recognizable. Nil when there is no provenance
	// (external commits, squash merges).
	AppliedCommits map[string]bool
}

// Unaccepted is a broken acceptance being reset, with what history records.
type Unaccepted struct {
	Row       Row
	Committed string // the sentence's committed text now
}

// SettleDecision is what to write; both lists in document order.
type SettleDecision struct {
	Retire    []int // suggestion ids to delete (consummated groups)
	Unaccepts []Unaccepted
}

// Settle applies the post-carry group rules, per sentence, over ALL of its
// suggestion rows (stale included):
//
//	A. CONSUMMATION — every row carries a verdict, and an accepted row is
//	   applied (or none was accepted at all): the whole group is retired.
//	   The verdicts live on in suggestion_review_event; carrying dead
//	   rejections forever kept them haunting the tour.
//	B. BROKEN ACCEPTANCE — an accepted row arrived stale and is NOT applied:
//	   the acceptance no longer describes reality, so it resets to
//	   unreviewed and the reset is logged ('unaccepted', reviewer
//	   'migration').
//	C. Anything else carries untouched. A group with ANY unreviewed row
//	   survives WHOLE — applied rows included, which render diff-less under
//	   the suggestion underline until reviewed.
func Settle(in SettleInput) SettleDecision {
	ordered := make([]string, len(in.Order))
	pos := make(map[string]int, len(in.Order))
	for i, id := range in.Order {
		ordered[i] = in.Texts[id]
		pos[id] = i
	}

	groups := map[string][]Row{}
	for _, r := range in.Rows {
		groups[r.SentenceID] = append(groups[r.SentenceID], r)
	}
	sentenceIDs := make([]string, 0, len(groups))
	for id, g := range groups {
		sentenceIDs = append(sentenceIDs, id)
		sort.Slice(g, func(a, b int) bool { return g[a].ID < g[b].ID })
	}
	// Document order; sentences outside the order (none in practice) last,
	// by id — the writes and history events come out the same every run.
	sort.Slice(sentenceIDs, func(a, b int) bool {
		pa, oka := pos[sentenceIDs[a]]
		pb, okb := pos[sentenceIDs[b]]
		if oka != okb {
			return oka
		}
		if oka && pa != pb {
			return pa < pb
		}
		return sentenceIDs[a] < sentenceIDs[b]
	})

	var d SettleDecision
	for _, sid := range sentenceIDs {
		g := groups[sid]
		applied := make([]bool, len(g))
		fullyReviewed, hasAccepted, acceptedApplied := true, false, false
		for i, r := range g {
			applied[i] = isApplied(r, in, ordered, pos)
			if r.Status == nil {
				fullyReviewed = false
				continue
			}
			if *r.Status == models.ReviewAccepted {
				hasAccepted = true
				if applied[i] {
					acceptedApplied = true
				}
			}
		}
		if fullyReviewed && (acceptedApplied || !hasAccepted) {
			for _, r := range g {
				d.Retire = append(d.Retire, r.ID)
			}
			continue
		}
		for i, r := range g {
			if r.Status != nil && *r.Status == models.ReviewAccepted && r.Stale && !applied[i] {
				d.Unaccepts = append(d.Unaccepts, Unaccepted{Row: r, Committed: in.Texts[sid]})
			}
		}
	}
	return d
}

// isApplied: the row's text is already in the committed document — by push
// provenance, as its own sentence, or as a contiguous run of committed
// sentences that includes its own (within Window each side).
func isApplied(r Row, in SettleInput, ordered []string, pos map[string]int) bool {
	if r.PushedIn != "" && in.AppliedCommits[r.PushedIn] {
		return true
	}
	key := Key(r.Text)
	if key == Key(in.Texts[r.SentenceID]) {
		return true
	}
	if key == "" { // an empty suggestion carries nothing to compare
		return false
	}
	j, ok := pos[r.SentenceID]
	if !ok {
		return false
	}
	for start := max(0, j-Window); start <= j; start++ {
		for end := j; end <= min(len(ordered)-1, j+Window); end++ {
			if start == j && end == j {
				continue // the own-sentence match is above
			}
			if Key(strings.Join(ordered[start:end+1], "\n")) == key {
				return true
			}
		}
	}
	return false
}
