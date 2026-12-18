package search

import (
	"regexp"
	"strings"
	"unicode"
)

// A hit's surroundings on a result card: up to ContextLines lines of text
// on each side of the match's own line, at most ContextWords words a side.
// Blank lines don't count and don't show; a line is trimmed except where it
// touches the match.
const (
	ContextLines = 3
	ContextWords = 40
)

// Snippet is a match with its context. Cut* says more text lies beyond
// (the card shows an ellipsis there).
type Snippet struct {
	Before    string `json:"before"`
	Match     string `json:"match"`
	After     string `json:"after"`
	CutBefore bool   `json:"cut_before"`
	CutAfter  bool   `json:"cut_after"`
}

// Snip cuts the snippet for text[start:end] (byte offsets).
func Snip(text string, start, end int) Snippet {
	before, cutBefore := lead(text[:start])
	after, cutAfter := trail(text[end:])
	return Snippet{Before: before, Match: text[start:end], After: after, CutBefore: cutBefore, CutAfter: cutAfter}
}

var wordRe = regexp.MustCompile(`\S+`)

// lead: the text before a match — the rest of its line plus up to
// ContextLines non-blank lines above, keeping the last ContextWords words.
func lead(s string) (string, bool) {
	lines := strings.Split(s, "\n")
	own := strings.TrimLeftFunc(lines[len(lines)-1], unicode.IsSpace)
	var kept []string
	cut := false
	for i := len(lines) - 2; i >= 0; i-- {
		l := strings.TrimSpace(lines[i])
		if l == "" {
			continue
		}
		if len(kept) == ContextLines {
			cut = true
			break
		}
		kept = append(kept, l)
	}
	var b strings.Builder
	for i := len(kept) - 1; i >= 0; i-- {
		b.WriteString(kept[i])
		b.WriteByte('\n')
	}
	b.WriteString(own)
	out := b.String()
	if w := wordRe.FindAllStringIndex(out, -1); len(w) > ContextWords {
		out, cut = out[w[len(w)-ContextWords][0]:], true
	}
	return out, cut
}

// trail: the mirror of lead, after a match.
func trail(s string) (string, bool) {
	lines := strings.Split(s, "\n")
	own := strings.TrimRightFunc(lines[0], unicode.IsSpace)
	var b strings.Builder
	b.WriteString(own)
	n, cut := 0, false
	for _, line := range lines[1:] {
		l := strings.TrimSpace(line)
		if l == "" {
			continue
		}
		if n == ContextLines {
			cut = true
			break
		}
		b.WriteByte('\n')
		b.WriteString(l)
		n++
	}
	out := b.String()
	if w := wordRe.FindAllStringIndex(out, -1); len(w) > ContextWords {
		out, cut = out[:w[ContextWords-1][1]], true
	}
	return out, cut
}
