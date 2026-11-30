package sentence

import "testing"

func TestRegionPlacePlan_BlockAnchors(t *testing.T) {
	sents := []EffSentence{
		{"s0", "Before the region."},
		{"s1", "&sketch#k1{}"},
		{"s2", "The old first line."},
		{"s3", "The old second line."},
		{"s4", "&end#k1"},
		{"s5", "After the region."},
	}
	status, plan := RegionPlacePlan(sents, "k1", "The old first line. A new second line.")
	if status != "ok" {
		t.Fatalf("status %q", status)
	}
	got := map[string]string{}
	for _, e := range plan {
		got[e.SentenceID] = e.Text
	}
	if _, touched := got["s2"]; touched {
		t.Errorf("an unchanged sentence was planned: %v", plan)
	}
	if got["s3"] == "" || got["s3"] == "The old second line." {
		t.Errorf("the changed sentence was not replaced: %v", plan)
	}
	for _, id := range []string{"s0", "s1", "s4", "s5"} {
		if _, touched := got[id]; touched {
			t.Errorf("%s (outside the region or an anchor) was planned: %v", id, plan)
		}
	}
}

func TestRegionPlacePlan_InlineOpenerIsKept(t *testing.T) {
	sents := []EffSentence{
		{"s1", "&sketch#k2{} The old inline start."},
		{"s2", "&end#k2"},
	}
	status, plan := RegionPlacePlan(sents, "k2", "A brand new start.")
	if status != "ok" {
		t.Fatalf("status %q", status)
	}
	for _, e := range plan {
		if e.SentenceID == "s1" && e.Text != "&sketch#k2{} A brand new start." {
			t.Errorf("the inline opener was not re-attached: %q", e.Text)
		}
	}
}

func TestRegionPlacePlan_Unsupported(t *testing.T) {
	cases := map[string][]EffSentence{
		"no end":       {{"s1", "&sketch#k3{}"}, {"s2", "Text."}},
		"other sketch": {{"s1", "&sketch#zz{}"}, {"s2", "Text."}, {"s3", "&end#zz"}},
		"empty region": {{"s1", "&sketch#k3{}"}, {"s2", "&end#k3"}},
	}
	for name, sents := range cases {
		if status, _ := RegionPlacePlan(sents, "k3", "New."); status != "unsupported-layout" {
			t.Errorf("%s: status %q, want unsupported-layout", name, status)
		}
	}
}
