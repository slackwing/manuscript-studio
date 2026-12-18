// Package search finds a phrase across everything a writer keeps — notes,
// pads, sketch variations, the manuscript — and shapes each hit for the
// search page. The matching rule lives here and only here: the browser
// never re-implements it, it receives offsets.
package search

import (
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/slackwing/manuscript-studio/internal/problem"
)

// MaxQueryLen bounds a query (runes).
const MaxQueryLen = 200

// Query is a compiled search. The phrase matches exactly, word for word and
// in order, with three allowances: case is ignored, any run of whitespace in
// the query matches any run in the text (a phrase may wrap a line), and
// straight and curly quotes are interchangeable (pads and notes curl them,
// the manuscript keeps them straight).
type Query struct {
	Text string // the phrase, whitespace collapsed
	re   *regexp.Regexp
}

func Compile(q string) (*Query, error) {
	words := strings.Fields(q)
	if len(words) == 0 {
		return nil, problem.Invalidf("Type something to search for.")
	}
	if utf8.RuneCountInString(q) > MaxQueryLen {
		return nil, problem.Invalidf("A search is at most %d characters.", MaxQueryLen)
	}
	parts := make([]string, len(words))
	for i, w := range words {
		parts[i] = foldQuotes(regexp.QuoteMeta(w))
	}
	return &Query{
		Text: strings.Join(words, " "),
		re:   regexp.MustCompile(`(?i)` + strings.Join(parts, `\s+`)),
	}, nil
}

func foldQuotes(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch r {
		case '\'', '‘', '’':
			b.WriteString(`['‘’]`)
		case '"', '“', '”':
			b.WriteString(`["“”]`)
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// Find returns every non-overlapping match in text as byte offsets
// [start, end), in order.
func (q *Query) Find(text string) [][2]int {
	idx := q.re.FindAllStringIndex(text, -1)
	out := make([][2]int, len(idx))
	for i, m := range idx {
		out[i] = [2]int{m[0], m[1]}
	}
	return out
}

// UTF16Len is the length of s in UTF-16 code units — the unit of a
// JavaScript string offset, which is what the browser receives.
func UTF16Len(s string) int {
	n := 0
	for _, r := range s {
		if r >= 0x10000 {
			n += 2
		} else {
			n++
		}
	}
	return n
}
