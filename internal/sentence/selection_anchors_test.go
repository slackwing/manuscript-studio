package sentence

import "testing"

func TestSelectionAnchors(t *testing.T) {
	cases := []struct {
		name, first, last   string
		same                bool
		wantFirst, wantLast string
	}{
		{"mid-paragraph, two sentences", "One here.", "Two there.", false, "&sketch#ab{} One here.", "Two there.\n&end#ab"},
		{"starts a paragraph", "\n\tNew paragraph.", "End of it.", false, "\n&sketch#ab{}\n\tNew paragraph.", "End of it.\n&end#ab"},
		{"starts a section", "\n\nAfter a break.", "Done.", false, "\n&sketch#ab{}\n\nAfter a break.", "Done.\n&end#ab"},
		{"one sentence", "Only this.", "Only this.", true, "&sketch#ab{} Only this.\n&end#ab", "&sketch#ab{} Only this.\n&end#ab"},
	}
	for _, c := range cases {
		f, l := SelectionAnchors("ab", c.first, c.last, c.same)
		if f != c.wantFirst || l != c.wantLast {
			t.Errorf("%s: got (%q, %q), want (%q, %q)", c.name, f, l, c.wantFirst, c.wantLast)
		}
	}
}
