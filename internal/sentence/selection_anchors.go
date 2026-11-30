package sentence

import "strings"

// SelectionAnchors wraps a selection of sentences (first … last, as the
// user sees them) in a sketch's region anchors, returning the new text of
// the first and the last sentence (equal ids: one text).
//
// The opener is label-less (`&sketch#id{}` — the empty braces keep it a
// command; the outline skips unlabeled anchors). A selection that starts a
// paragraph (its text leads with a "\n\n"/"\n\t" marker) puts the opener on
// its own line before the marker, so the paragraph break survives; a
// mid-paragraph start rides inline (command + space + prose). The end goes
// on its own line after the last sentence.
func SelectionAnchors(slug, first, last string, sameSentence bool) (firstText, lastText string) {
	opener := "&sketch#" + slug + "{}"
	joined := opener + " " + first
	if strings.HasPrefix(first, "\n\n") || strings.HasPrefix(first, "\n\t") {
		joined = "\n" + opener + first
	}
	end := "\n&end#" + slug
	if sameSentence {
		return joined + end, joined + end
	}
	return joined, last + end
}
