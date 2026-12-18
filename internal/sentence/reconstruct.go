package sentence

import (
	"strings"
	"unicode"
)

// IsStructuralText reports whether a sentence stands on its own line with no
// leading marker: a block &-command. These reconstruct with a blank-line gap
// before and after. (Markdown # headers are deprecated — a '#' sentence is
// ordinary content now.)
func IsStructuralText(text string) bool {
	return IsBlockCommandText(text)
}

// Reconstruct rebuilds the original .manuscript bytes from a sentence list.
// Inverse of TokenizeWithMarkers (in tokenizer.go). The round-trip
// (parse → reconstruct) must be byte-equal for any well-formed source.
//
// Reconstruction rule:
//   - A block-command sentence emits its text plus "\n", and a blank-line gap
//     is ensured both before (if there's prior content) and after (the next
//     content sentence starts on a fresh line, separated by a blank).
//   - A content sentence:
//   - If it carries a leading "\n\n" or "\n\t" marker, that marker is
//     emitted verbatim (provides the paragraph/section break).
//   - Otherwise it's appended directly. If the previous output ended
//     with a content character (not whitespace), a single space goes
//     between (continuation within a paragraph) — except at an EM-DASH
//     GLUE: the previous sentence ends on "—" or this one opens on "—"
//     ("said" + "—he sounded…—" + "Then" → "said—he sounded…—Then").
//     segman never cuts a boundary beside a dash mid-paragraph, so this
//     only ever joins suggested sentences; round trips are unchanged.
//   - The output ends with a trailing newline (matches typical source files).
func Reconstruct(sentences []string) string {
	return reconstruct(sentences, nil)
}

// ReconstructSpans is Reconstruct plus where each sentence landed: starts[i]
// is the byte offset in the text where sentence i's own bytes begin (its
// paragraph marker included; separators the rebuild adds are not). A byte
// at offset k belongs to the last sentence whose start is <= k.
func ReconstructSpans(sentences []string) (string, []int) {
	starts := make([]int, 0, len(sentences))
	return reconstruct(sentences, &starts), starts
}

func reconstruct(sentences []string, starts *[]int) string {
	var b strings.Builder
	at := func() {
		if starts != nil {
			*starts = append(*starts, b.Len())
		}
	}
	prevWasStructural := false // last emit was a block &-command
	prevWasContent := false    // last emit was a content sentence (vs. structural or nothing)
	prevText := ""             // the last content sentence emitted (em-dash glue)

	for _, s := range sentences {
		// A block &-command stands on its own line with a blank-line gap
		// before and after.
		if IsStructuralText(s) {
			if b.Len() > 0 {
				ensureTrailingBlankLine(&b)
			}
			at()
			b.WriteString(s)
			b.WriteByte('\n')
			prevWasStructural = true
			prevWasContent = false
			continue
		}

		switch {
		case strings.HasPrefix(s, MarkerSection):
			if prevWasStructural {
				// Structural line already ended with "\n"; one more newline
				// gives the blank-line gap, then the body sans marker.
				b.WriteByte('\n')
				at()
				b.WriteString(s[len(MarkerSection):])
			} else {
				at()
				b.WriteString(s)
			}
		case strings.HasPrefix(s, MarkerParagraph):
			at()
			b.WriteString(s)
		default:
			if prevWasStructural {
				b.WriteByte('\n')
				at()
				b.WriteString(s)
			} else if prevWasContent && !strings.HasPrefix(s, "\n") {
				// Continuation within a paragraph: one space, none at an
				// em-dash glue.
				if !EmDashGlue(prevText, s) {
					b.WriteByte(' ')
				}
				at()
				b.WriteString(s)
			} else {
				// Starts with its own separator (e.g. "\n&sketch#…{}" — the
				// own-line anchor form): no space, or it trails the previous
				// line.
				at()
				b.WriteString(s)
			}
		}
		prevWasStructural = false
		prevWasContent = true
		prevText = s
	}

	if b.Len() > 0 && !strings.HasSuffix(b.String(), "\n") {
		b.WriteByte('\n')
	}

	return b.String()
}

// ensureTrailingBlankLine guarantees the builder ends with exactly "\n\n"
// (one full line terminator + one blank line). Called before emitting a
// header so headers are always preceded by a blank-line gap.
func ensureTrailingBlankLine(b *strings.Builder) {
	s := b.String()
	switch {
	case strings.HasSuffix(s, "\n\n"):
		// already good
	case strings.HasSuffix(s, "\n"):
		b.WriteByte('\n')
	default:
		b.WriteString("\n\n")
	}
}

// EmDashGlue reports whether two consecutive sentences in one paragraph meet
// with NO space: the first ends on an em dash or the second opens on one,
// ignoring surrounding whitespace (Unicode, so an NBSP counts — the browser's
// trim() does). Twin of WriteSysCanonicalize.emDashGlue; both run
// tests/fixtures/emdash-glue-cases.json.
func EmDashGlue(prev, next string) bool {
	return strings.HasSuffix(strings.TrimRightFunc(prev, unicode.IsSpace), "—") ||
		strings.HasPrefix(strings.TrimLeftFunc(next, unicode.IsSpace), "—")
}
