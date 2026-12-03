package sentence

import (
	"strings"
	"testing"
)

// &zone (web/js/quality.js, docs/specs/ZONES_PLAN.md) is a generic command
// to the server — nothing here knows it. These pin how the forms an author
// writes segment and rebuild: the page finds a zone by its command standing
// as its own sentence (or inline in one), and a push must write the file
// back byte for byte.
func TestZoneFormsSegmentAndRoundTrip(t *testing.T) {
	tk := NewTokenizer()
	cases := []struct {
		name, src, zone string
	}{
		{"own line between paragraphs",
			"First paragraph ends here.\n\n&zone{2,3,1}{Notes, with. Punctuation!}\n\tThe next one starts.\n",
			"&zone{2,3,1}{Notes, with. Punctuation!}"},
		{"own line, section break after",
			"First paragraph ends here.\n\n&zone{2,2,1}\n\nA new section.\n",
			"&zone{2,2,1}"},
		{"leading a paragraph's first line",
			"First paragraph ends here.\n\t&zone{0,1,0} The next one starts.\n",
			"&zone{0,1,0}"},
		{"between two sentences",
			"One sentence ends. &zone{1,0,0} Another begins.\n",
			"&zone{1,0,0}"},
		{"after a chapter heading",
			"&chapter#one{1}{One}\n\n&zone{3,3,1}\n\nIt began.\n",
			"&zone{3,3,1}"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			sentences := tk.TokenizeWithMarkers(c.src)
			found := false
			for i, s := range sentences {
				if err := ValidateSentenceText(s); err != nil {
					t.Errorf("sentence %d invalid: %v", i, err)
				}
				body := strings.TrimPrefix(strings.TrimPrefix(s, MarkerSection), MarkerParagraph)
				if body == c.zone {
					found = true
				}
				if strings.Contains(s, "&zone") && body != c.zone {
					t.Errorf("the zone shares sentence %d: %q", i, s)
				}
			}
			if !found {
				t.Errorf("no sentence is the zone alone: %q", sentences)
			}
			if got := Reconstruct(sentences); got != c.src {
				t.Errorf("round trip changed the file:\n  src: %q\n  got: %q", c.src, got)
			}
			if CountProseWords(c.zone) != 0 {
				t.Errorf("a zone counts words: %d", CountProseWords(c.zone))
			}
		})
	}
}
