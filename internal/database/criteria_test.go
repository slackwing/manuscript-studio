package database

import (
	"testing"

	"github.com/slackwing/manuscript-studio/internal/models"
)

func sp(s string) *string { return &s }
func bp(b bool) *bool     { return &b }
func ip(i int) *int       { return &i }

// noteFrom: a fresh note the way the board's "+" would make it from a
// prescription — the defaults, then every prescribed value applied.
func noteFrom(p Prescription) HomeNote {
	n := HomeNote{Color: "yellow", Priority: "none", TaskType: "", Impact: "n/a"}
	if p.Color != nil {
		n.Color = *p.Color
	}
	if p.Priority != nil {
		n.Priority = *p.Priority
	}
	if p.TaskType != nil {
		n.TaskType = *p.TaskType
	}
	if p.Impact != nil {
		n.Impact = *p.Impact
	}
	if p.Blocked != nil {
		n.Blocked = *p.Blocked
	}
	for _, t := range p.Tags {
		n.Tags = append(n.Tags, models.Tag{TagName: t})
	}
	n.ManuscriptID = p.ManuscriptID
	return n
}

// The law: a note built from c.Prescribe() satisfies c.Matches — for every
// selector alone and in combination.
func TestCriteriaPrescribeSatisfiesMatches(t *testing.T) {
	cases := map[string]Criteria{
		"empty":    {},
		"type":     {TaskType: sp("hone")},
		"priority": {Priority: sp("must")},
		"impact":   {Impact: sp("chapter")},
		"color":    {Color: sp("green")},
		"blocked":  {Blocked: bp(true)},
		"tags":     {Tags: []string{"mantra", "Keep"}},
		"scope":    {ManuscriptIDs: []int{7, 9}},
		"all":      {TaskType: sp("hone"), Priority: sp("should"), Impact: sp("novel"), Color: sp("blue"), Blocked: bp(false), Tags: []string{"a", "b"}, ManuscriptIDs: []int{3}},
	}
	for name, c := range cases {
		n := noteFrom(c.Prescribe())
		if !c.Matches(n) {
			t.Errorf("%s: a note from Prescribe() must Match: criteria %+v, note %+v", name, c, n)
		}
	}
	// And a default note matches ONLY the empty criteria.
	blank := noteFrom(Prescription{})
	for name, c := range cases {
		if name != "empty" && c.Matches(blank) {
			t.Errorf("%s: a default note must not match", name)
		}
	}
}

func TestCriteriaMatchesSemantics(t *testing.T) {
	n := HomeNote{Color: "green", Priority: "must", TaskType: "hone", Impact: "chapter", Blocked: true,
		Tags: []models.Tag{{TagName: "Mantra"}, {TagName: "focus"}}, PlacedManuscriptID: ip(4)}
	if !(Criteria{Tags: []string{"mantra"}}).Matches(n) {
		t.Errorf("tags compare case-insensitively")
	}
	if (Criteria{Tags: []string{"mantra", "missing"}}).Matches(n) {
		t.Errorf("ALL tags are required")
	}
	if !(Criteria{ManuscriptIDs: []int{4}}).Matches(n) {
		t.Errorf("a placed note's book counts as its manuscript")
	}
	stamped := n
	stamped.ManuscriptID = ip(9)
	if (Criteria{ManuscriptIDs: []int{4}}).Matches(stamped) {
		t.Errorf("the stamp wins over the placement")
	}
	if (Criteria{ManuscriptIDs: []int{4}}).Matches(HomeNote{}) {
		t.Errorf("a note with no manuscript is outside any scope")
	}
	if (Criteria{Blocked: bp(false)}).Matches(n) || !(Criteria{Blocked: bp(true)}).Matches(n) {
		t.Errorf("blocked is a tri-state selector")
	}
}

func TestCriteriaAnd(t *testing.T) {
	scope := Criteria{ManuscriptIDs: []int{1, 2, 3}, Tags: []string{"x"}}
	rule := Criteria{Priority: sp("must"), Tags: []string{"X", "y"}, ManuscriptIDs: []int{2, 3, 4}}
	got := scope.And(rule)
	if got.Priority == nil || *got.Priority != "must" {
		t.Errorf("the other's selector wins: %+v", got)
	}
	if len(got.Tags) != 2 || got.Tags[0] != "x" || got.Tags[1] != "y" {
		t.Errorf("tags union, case-insensitive: %v", got.Tags)
	}
	if len(got.ManuscriptIDs) != 2 || got.ManuscriptIDs[0] != 2 || got.ManuscriptIDs[1] != 3 {
		t.Errorf("scopes intersect: %v", got.ManuscriptIDs)
	}
	if g := (Criteria{}).And(rule); len(g.ManuscriptIDs) != 3 {
		t.Errorf("an empty scope is 'any' — the other's scope stands: %v", g.ManuscriptIDs)
	}
	// Prescribing the conjunction satisfies both sides.
	n := noteFrom(got.Prescribe())
	if !scope.Matches(n) || !rule.Matches(n) {
		t.Errorf("a note from (a∧b).Prescribe() must satisfy a and b: %+v", n)
	}
}

func TestBoardCriteriaAndPick(t *testing.T) {
	mantras := &Board{System: "mantras", ManuscriptIDs: []int{5}}
	if m := BoardCriteria(mantras, nil); len(m) != 1 || len(m[0].Tags) != 1 || m[0].Tags[0] != MantraTag || len(m[0].ManuscriptIDs) != 1 {
		t.Errorf("a system board: its fixed pick inside the board's scope: %+v", m)
	}
	plain := &Board{ManuscriptIDs: []int{8}}
	if m := BoardCriteria(plain, nil); len(m) != 1 || m[0].TaskType != nil || len(m[0].ManuscriptIDs) != 1 {
		t.Errorf("no rules: the scope alone: %+v", m)
	}
	p := BoardCriteria(plain, nil)[0].Prescribe()
	if p.ManuscriptID == nil || *p.ManuscriptID != 8 {
		t.Errorf("a scoped board stamps its first manuscript: %+v", p)
	}

	// Rules in board order; the "+" takes the first with quota left.
	rules := []DailyRule{
		{Priority: sp("must"), MaxPerDay: 1},
		{Tags: []string{"later"}, MaxPerDay: -1},
	}
	b := &Board{}
	pick, ok := BoardPick(b, rules, nil)
	if !ok || pick.Priority == nil || *pick.Priority != "must" {
		t.Errorf("empty board: the first rule: %+v %v", pick, ok)
	}
	full := []HomeNote{{Priority: "must", Color: "yellow"}} // the capped rule is spent
	pick, ok = BoardPick(b, rules, full)
	if !ok || len(pick.Tags) != 1 || pick.Tags[0] != "later" {
		t.Errorf("first rule full → the next with quota: %+v %v", pick, ok)
	}
	capped := []DailyRule{{Priority: sp("must"), MaxPerDay: 1}}
	pick, ok = BoardPick(b, capped, full)
	if ok || pick.Priority == nil {
		t.Errorf("every rule full → the first anyway, flagged: %+v %v", pick, ok)
	}
	// ApplyBoardRules and BoardPick agree on what the board would show.
	n := noteFrom(pick.Prescribe())
	shown := ApplyBoardRules(capped, append(full, n))
	if len(shown) != 1 {
		t.Errorf("the capped rule hides the newcomer exactly as BoardPick warned: %d shown", len(shown))
	}
}
