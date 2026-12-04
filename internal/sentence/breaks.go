package sentence

import "strings"

// CarryBreaks applies deletions to a migration's sentences and keeps their
// paragraph breaks. committed and effective are parallel, in document order,
// both canonical: the committed text and what the sentence becomes (its
// suggestion, or the committed text again). A sentence whose effective text
// is blank is DELETED and comes back "".
//
// A paragraph's break lives on its FIRST sentence (the leading \n\t / \n\n),
// so deleting that sentence used to delete the break too: the rest of the
// paragraph ran on into the previous one (owner's report, 2026-12-04 — three
// opening sentences deleted, the fourth joined the paragraph above). Deleting
// sentences never joins paragraphs now. A deleted sentence's break passes to
// the next surviving sentence:
//   - same paragraph (no break of its own): it opens the paragraph instead;
//   - the next paragraph (its own break): the stronger break wins, so a
//     wholly deleted scene-opening paragraph keeps its section break;
//   - a block command or the end: the break goes — blocks bring their own.
//
// Joining two paragraphs is still an edit away: remove the break from a
// paragraph's first sentence (it stays, without its \n\t).
func CarryBreaks(committed, effective []string) []string {
	out := make([]string, len(effective))
	pending := ""
	for i, eff := range effective {
		if strings.TrimSpace(eff) == "" {
			if i < len(committed) {
				pending = strongerBreak(pending, LeadingBreak(committed[i]))
			}
			continue
		}
		out[i] = eff
		if pending == "" {
			continue
		}
		switch own := LeadingBreak(eff); {
		case IsStructuralText(eff):
		case own != "":
			out[i] = strongerBreak(pending, own) + eff[len(own):]
		case strings.HasPrefix(eff, "\n"):
			// The own-line anchor form ("\n&anchor{x}\nprose"): its bare
			// newline becomes the carried break.
			out[i] = Canonicalize(pending + strings.TrimLeft(eff, "\n"))
		default:
			out[i] = pending + eff
		}
		pending = ""
	}
	return out
}

// LeadingBreak is text's leading structural marker: MarkerSection,
// MarkerParagraph, or "".
func LeadingBreak(text string) string {
	switch {
	case strings.HasPrefix(text, MarkerSection):
		return MarkerSection
	case strings.HasPrefix(text, MarkerParagraph):
		return MarkerParagraph
	}
	return ""
}

// strongerBreak: a section break outranks a paragraph break outranks none.
func strongerBreak(a, b string) string {
	if a == MarkerSection || b == MarkerSection {
		return MarkerSection
	}
	if a == MarkerParagraph || b == MarkerParagraph {
		return MarkerParagraph
	}
	return ""
}
