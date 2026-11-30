package suggestion

import (
	"github.com/slackwing/manuscript-studio/internal/models"
	"github.com/slackwing/manuscript-studio/internal/sentence"
)

// Push scopes: whose acceptances a push applies.
const (
	ScopeAllAccepted = "all-accepted" // everyone's (the per-sentence winner)
	ScopeOwnAccepted = "own-accepted" // the pusher's own
)

// PushSet is what a push applies (SUGGESTION_REVIEW_RULES.md): accepted,
// not stale, on a FULLY REVIEWED sentence — every suggestion there (stale
// included) carries a verdict, so a sentence commits only once its whole
// group is decided; with ScopeOwnAccepted, the pusher's own only. One per
// sentence: pre-v3.2 data could hold several accepted, and the first wins
// — the others come back as dupes for the caller to report.
func PushSet(rows []models.SuggestedChange, scope, username string) (set []models.SuggestedChange, dupes []string) {
	unreviewed := map[string]bool{}
	for _, s := range rows {
		if s.ReviewStatus == nil {
			unreviewed[s.SentenceID] = true
		}
	}
	seen := map[string]bool{}
	for _, s := range rows {
		if s.Stale || s.ReviewStatus == nil || *s.ReviewStatus != models.ReviewAccepted {
			continue
		}
		if unreviewed[s.SentenceID] {
			continue // still pending — the group carries whole instead
		}
		if scope == ScopeOwnAccepted && s.UserID != username {
			continue
		}
		if seen[s.SentenceID] {
			dupes = append(dupes, s.SentenceID)
			continue
		}
		seen[s.SentenceID] = true
		set = append(set, s)
	}
	return set, dupes
}

// Rebuild is the manuscript a push writes: the migration's sentences in
// order, each replaced by its suggestion in set — the same per-sentence
// canonical form the page renders, so what you see is what you push (the
// first push reformats the whole file canonically, by design). results has
// one entry per suggestion; one whose sentence is no longer in the
// migration is skipped.
func Rebuild(sentences []models.Sentence, set []models.SuggestedChange) (content string, results []sentence.SuggestionApplyResult, applied, skipped int) {
	ordered := make([]string, 0, len(sentences))
	committed := make(map[string]string, len(sentences))
	for _, s := range sentences {
		ordered = append(ordered, s.SentenceID)
		committed[s.SentenceID] = s.Text
	}
	suggested := make(map[string]string, len(set))
	for _, s := range set {
		suggested[s.SentenceID] = s.Text
		if _, ok := committed[s.SentenceID]; ok {
			applied++
			results = append(results, sentence.SuggestionApplyResult{SentenceID: s.SentenceID, Applied: true})
		} else {
			skipped++
			results = append(results, sentence.SuggestionApplyResult{
				SentenceID: s.SentenceID, Applied: false, Reason: "sentence not present in latest migration",
			})
		}
	}
	return sentence.RebuildManuscript(ordered, committed, suggested), results, applied, skipped
}
