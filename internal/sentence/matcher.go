package sentence

import (
	"sort"
	"strings"
)

type SentenceMatch struct {
	OldSentenceID string
	NewSentenceID string
	OldText       string
	NewText       string
	Similarity    float64
	MatchType     string // exact | high/moderate/low-similarity | deletion-nearest | positional-fallback
}

type SentenceDiff struct {
	Added     []string          // new-commit-only, in document order
	Deleted   []string          // old-commit-only, in document order
	Unchanged map[string]string // old id → new id (exact)
	OldTexts  map[string]string
	NewTexts  map[string]string
	// Document order of every id (the matcher's tie-break and its output
	// order: nothing here may follow Go's map order).
	OldOrder, NewOrder []string
	oldPos, newPos     map[string]int
}

// ComputeSimilarity returns 1 − wordLevenshtein(norm1, norm2) / maxLen.
// Using a word tokenization avoids over-penalizing minor edits within words.
// similarityTokens breaks command syntax open BEFORE normalizing: without
// it, "&meta{chapter-align}{center}" normalizes to ONE glued word, so any
// arg change scored 0.0 similarity and the pairing fell to the ordinal
// fallback — which is how suggestions ended up carried onto unrelated
// sentences ("So, anyway…" wearing an edit of the hush sentence).
var similarityTokens = strings.NewReplacer("{", " ", "}", " ", "#", " ", "&", " ", "-", " ")

func ComputeSimilarity(text1, text2 string) float64 {
	norm1 := NormalizeText(similarityTokens.Replace(text1))
	norm2 := NormalizeText(similarityTokens.Replace(text2))

	words1 := strings.Fields(norm1)
	words2 := strings.Fields(norm2)

	if len(words1) == 0 && len(words2) == 0 {
		return 1.0
	}
	if len(words1) == 0 || len(words2) == 0 {
		return 0.0
	}

	distance := levenshteinDistance(words1, words2)
	maxLen := max(len(words1), len(words2))

	similarity := 1.0 - (float64(distance) / float64(maxLen))

	return similarity
}

func levenshteinDistance(words1, words2 []string) int {
	m := len(words1)
	n := len(words2)

	d := make([][]int, m+1)
	for i := range d {
		d[i] = make([]int, n+1)
	}

	for i := 0; i <= m; i++ {
		d[i][0] = i
	}
	for j := 0; j <= n; j++ {
		d[0][j] = j
	}

	for i := 1; i <= m; i++ {
		for j := 1; j <= n; j++ {
			cost := 1
			if words1[i-1] == words2[j-1] {
				cost = 0
			}

			d[i][j] = min3(
				d[i-1][j]+1,      // deletion
				d[i][j-1]+1,      // insertion
				d[i-1][j-1]+cost, // substitution
			)
		}
	}

	return d[m][n]
}

func min3(a, b, c int) int {
	if a < b {
		if a < c {
			return a
		}
		return c
	}
	if b < c {
		return b
	}
	return c
}

func max(a, b int) int {
	if a > b {
		return a
	}
	return b
}

// ComputeSentenceDiff: added (new-only), deleted (old-only), and exact
// matches (pairs with identical normalized text).
//
// oldOrder/newOrder carry the document order of the IDs so duplicate texts
// pair first↔first, second↔second. Building the per-norm lists from map
// iteration made those pairings random per run, which let note and
// previous_sentence_id chains hop between identical sentences on every
// migration. Pass nil to fall back to sorted-ID order (still deterministic,
// but not ordinal-aware).
func ComputeSentenceDiff(oldSentences, newSentences map[string]string, oldOrder, newOrder []string) *SentenceDiff {
	diff := &SentenceDiff{
		Unchanged: make(map[string]string),
		OldTexts:  oldSentences,
		NewTexts:  newSentences,
		OldOrder:  orderedIDs(oldSentences, oldOrder),
		NewOrder:  orderedIDs(newSentences, newOrder),
		oldPos:    map[string]int{},
		newPos:    map[string]int{},
	}
	for i, id := range diff.OldOrder {
		diff.oldPos[id] = i
	}
	for i, id := range diff.NewOrder {
		diff.newPos[id] = i
	}

	// Normalized text → []id in document order, for exact matching.
	oldNormalized := make(map[string][]string)
	for _, id := range diff.OldOrder {
		norm := NormalizeText(oldSentences[id])
		oldNormalized[norm] = append(oldNormalized[norm], id)
	}

	newNormalized := make(map[string][]string)
	for _, id := range diff.NewOrder {
		norm := NormalizeText(newSentences[id])
		newNormalized[norm] = append(newNormalized[norm], id)
	}

	matchedNew := make(map[string]bool)
	matchedOld := make(map[string]bool)

	for norm, oldIDs := range oldNormalized {
		if newIDs, exists := newNormalized[norm]; exists {
			minLen := min(len(oldIDs), len(newIDs))
			for i := 0; i < minLen; i++ {
				diff.Unchanged[oldIDs[i]] = newIDs[i]
				matchedOld[oldIDs[i]] = true
				matchedNew[newIDs[i]] = true
			}
		}
	}

	for _, id := range diff.OldOrder {
		if !matchedOld[id] {
			diff.Deleted = append(diff.Deleted, id)
		}
	}

	for _, id := range diff.NewOrder {
		if !matchedNew[id] {
			diff.Added = append(diff.Added, id)
		}
	}

	return diff
}

// distance between an old and a new sentence's document positions (an
// unknown position counts as far).
func (d *SentenceDiff) distance(oldID, newID string) int {
	o, okO := d.oldPos[oldID]
	n, okN := d.newPos[newID]
	if !okO || !okN {
		return 1 << 30
	}
	if o > n {
		return o - n
	}
	return n - o
}

// orderedIDs returns every key of texts exactly once: first the ids listed
// in order (skipping unknowns), then any stragglers in sorted order so a
// stale/partial order slice can never drop a sentence from matching.
func orderedIDs(texts map[string]string, order []string) []string {
	ids := make([]string, 0, len(texts))
	seen := make(map[string]bool, len(texts))
	for _, id := range order {
		if _, ok := texts[id]; ok && !seen[id] {
			ids = append(ids, id)
			seen[id] = true
		}
	}
	if len(ids) < len(texts) {
		rest := make([]string, 0, len(texts)-len(ids))
		for id := range texts {
			if !seen[id] {
				rest = append(rest, id)
			}
		}
		sort.Strings(rest)
		ids = append(ids, rest...)
	}
	return ids
}

// ComputeMigrationMap produces old→new SentenceMatches with MatchType set by
// similarity thresholds; low-similarity deletions get MatchType="deletion-nearest"
// and empty NewSentenceID for the caller's ordinal-based fallback.
func ComputeMigrationMap(diff *SentenceDiff) []SentenceMatch {
	var matches []SentenceMatch

	// Exact pairs in old document order (a map range would reorder the
	// matches every run).
	for _, oldID := range diff.OldOrder {
		newID, ok := diff.Unchanged[oldID]
		if !ok {
			continue
		}
		matches = append(matches, SentenceMatch{
			OldSentenceID: oldID,
			NewSentenceID: newID,
			OldText:       diff.OldTexts[oldID],
			NewText:       diff.NewTexts[newID],
			Similarity:    1.0,
			MatchType:     "exact",
		})
	}

	for _, oldID := range diff.Deleted {
		oldText := diff.OldTexts[oldID]
		bestMatch := ""
		bestSimilarity := 0.0

		bestDist := 0
		for _, newID := range diff.Added {
			newText := diff.NewTexts[newID]
			similarity := ComputeSimilarity(oldText, newText)
			// A tie goes to the candidate nearest in document position.
			dist := diff.distance(oldID, newID)
			if similarity > bestSimilarity || (similarity == bestSimilarity && bestMatch != "" && dist < bestDist) {
				bestSimilarity = similarity
				bestMatch = newID
				bestDist = dist
			}
		}

		matchType := "positional-fallback"
		if bestSimilarity >= 0.80 {
			matchType = "high-similarity"
		} else if bestSimilarity >= 0.60 {
			matchType = "moderate-similarity"
		} else if bestSimilarity >= 0.40 {
			matchType = "low-similarity"
		} else {
			matchType = "deletion-nearest"
			bestMatch = ""
		}

		if bestMatch != "" {
			matches = append(matches, SentenceMatch{
				OldSentenceID: oldID,
				NewSentenceID: bestMatch,
				OldText:       oldText,
				NewText:       diff.NewTexts[bestMatch],
				Similarity:    bestSimilarity,
				MatchType:     matchType,
			})
		} else {
			matches = append(matches, SentenceMatch{
				OldSentenceID: oldID,
				NewSentenceID: "",
				OldText:       oldText,
				NewText:       "",
				Similarity:    0.10,
				MatchType:     "deletion-nearest",
			})
		}
	}

	return matches
}
