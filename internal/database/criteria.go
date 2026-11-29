package database

import "strings"

// Criteria (2026-11-29): what a selector set asks of a note — the ONE
// vocabulary a board speaks in BOTH directions. A rule is Criteria
// (RuleCriteria); a board's manuscript scope is Criteria; a system board's
// pick is Criteria (MantrasCriteria). It has two dual operations:
//
//	Matches(n)   — does this note satisfy it?        (the filter: Apply*Rules)
//	Prescribe()  — the smallest patch that makes a   (the board's "+": a new
//	               fresh note satisfy it              note born on the board)
//
// The law, tested in criteria_test.go: a note built from c.Prescribe()
// satisfies c.Matches. Add a selector HERE (both operations) — never in a
// handler or on the client — and every board, the daily board and the "+"
// learn it together.
//
// Semantics: nil = "any" (no demand); set selectors AND together; Tags must
// ALL be on the note (names compared case-insensitively, as tags are
// typed); ManuscriptIDs = the note's manuscript (its stamp, else the book
// of its primary placement) must be one of them (empty = any).
type Criteria struct {
	TaskType      *string
	Priority      *string
	Impact        *string
	Color         *string
	Blocked       *bool
	Tags          []string
	ManuscriptIDs []int
}

// Prescription: the attributes a NEW note must carry to satisfy a Criteria.
// nil / empty = leave the note's own default (yellow, untyped, priority
// none, impact n/a, not blocked, no tags, no manuscript).
type Prescription struct {
	TaskType     *string  `json:"task_type,omitempty"`
	Priority     *string  `json:"priority,omitempty"`
	Impact       *string  `json:"impact,omitempty"`
	Color        *string  `json:"color,omitempty"`
	Blocked      *bool    `json:"blocked,omitempty"`
	Tags         []string `json:"tags,omitempty"`
	ManuscriptID *int     `json:"manuscript_id,omitempty"`
}

// MantrasCriteria: the Mantras system board's pick — every note tagged
// "mantra" (MantraTag).
var MantrasCriteria = Criteria{Tags: []string{MantraTag}}

// RuleCriteria: a rule's selectors as Criteria (its cap is not a selector —
// quota lives with the rule list, see ApplyBoardRules / BoardPick).
func RuleCriteria(r DailyRule) Criteria {
	return Criteria{TaskType: r.TaskType, Priority: r.Priority, Impact: r.Impact, Color: r.Color, Blocked: r.Blocked, Tags: append([]string(nil), r.Tags...)}
}

// noteManuscript: the manuscript a note counts under — its own stamp, else
// the book of its primary sentence placement (the SQL in ListBoardNotes
// says the same: COALESCE(n.manuscript_id, ps.manuscript_id)).
func noteManuscript(n HomeNote) *int {
	if n.ManuscriptID != nil {
		return n.ManuscriptID
	}
	return n.PlacedManuscriptID
}

// Matches: every SET selector must hold (AND).
func (c Criteria) Matches(n HomeNote) bool {
	if c.TaskType != nil && n.TaskType != *c.TaskType {
		return false
	}
	if c.Priority != nil && n.Priority != *c.Priority {
		return false
	}
	if c.Impact != nil && n.Impact != *c.Impact {
		return false
	}
	if c.Color != nil && n.Color != *c.Color {
		return false
	}
	if c.Blocked != nil && n.Blocked != *c.Blocked {
		return false
	}
	for _, want := range c.Tags {
		found := false
		for _, t := range n.Tags {
			if strings.EqualFold(t.TagName, want) {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	if len(c.ManuscriptIDs) > 0 {
		m := noteManuscript(n)
		if m == nil {
			return false
		}
		in := false
		for _, id := range c.ManuscriptIDs {
			if id == *m {
				in = true
				break
			}
		}
		if !in {
			return false
		}
	}
	return true
}

// Prescribe: the smallest patch that makes a fresh note satisfy c — each
// set selector becomes the note's value; the tags are all added; a scoped
// board stamps its FIRST manuscript (any of them would do; the first is the
// board's own order).
func (c Criteria) Prescribe() Prescription {
	p := Prescription{TaskType: c.TaskType, Priority: c.Priority, Impact: c.Impact, Color: c.Color, Blocked: c.Blocked}
	if len(c.Tags) > 0 {
		p.Tags = append([]string(nil), c.Tags...)
	}
	if len(c.ManuscriptIDs) > 0 {
		id := c.ManuscriptIDs[0]
		p.ManuscriptID = &id
	}
	return p
}

// And: the conjunction of two Criteria — the other's set selectors win
// where both set one (a rule inside a board: the rule is the narrower
// ask); tags union; the manuscript scope intersects (an empty side = any).
func (c Criteria) And(o Criteria) Criteria {
	out := c
	if o.TaskType != nil {
		out.TaskType = o.TaskType
	}
	if o.Priority != nil {
		out.Priority = o.Priority
	}
	if o.Impact != nil {
		out.Impact = o.Impact
	}
	if o.Color != nil {
		out.Color = o.Color
	}
	if o.Blocked != nil {
		out.Blocked = o.Blocked
	}
	out.Tags = append([]string(nil), c.Tags...)
	for _, t := range o.Tags {
		dup := false
		for _, have := range out.Tags {
			if strings.EqualFold(have, t) {
				dup = true
				break
			}
		}
		if !dup {
			out.Tags = append(out.Tags, t)
		}
	}
	switch {
	case len(c.ManuscriptIDs) == 0:
		out.ManuscriptIDs = append([]int(nil), o.ManuscriptIDs...)
	case len(o.ManuscriptIDs) == 0:
		out.ManuscriptIDs = append([]int(nil), c.ManuscriptIDs...)
	default:
		out.ManuscriptIDs = nil
		for _, a := range c.ManuscriptIDs {
			for _, b := range o.ManuscriptIDs {
				if a == b {
					out.ManuscriptIDs = append(out.ManuscriptIDs, a)
					break
				}
			}
		}
	}
	return out
}

// BoardCriteria: what a board shows, as a DISJUNCTION of Criteria in the
// board's own order — a note is on the board when any one matches it
// (subject to the rule's quota). The board's manuscript scope is in every
// member. A system board contributes its fixed pick; a board without
// rules shows everything in scope (one member: the scope alone).
func BoardCriteria(b *Board, rules []DailyRule) []Criteria {
	scope := Criteria{ManuscriptIDs: append([]int(nil), b.ManuscriptIDs...)}
	if b.System == "mantras" {
		return []Criteria{scope.And(MantrasCriteria)}
	}
	if len(rules) == 0 {
		return []Criteria{scope}
	}
	out := make([]Criteria, 0, len(rules))
	for _, r := range rules {
		out = append(out, scope.And(RuleCriteria(r)))
	}
	return out
}

// BoardPick: the Criteria a note born on the board should satisfy — the
// FIRST member of BoardCriteria whose rule still has quota given the
// notes the board shows now (a capped rule that is full would hide the
// newcomer). ok=false when every rule is full: the first member is
// returned anyway (the note is still made; the board just won't show it
// until something frees a slot).
func BoardPick(b *Board, rules []DailyRule, current []HomeNote) (Criteria, bool) {
	members := BoardCriteria(b, rules)
	if b.System != "" || len(rules) == 0 {
		return members[0], true
	}
	used := make([]int, len(rules))
	for _, n := range current {
		for i, r := range rules {
			if RuleCriteria(r).Matches(n) && (r.MaxPerDay < 0 || used[i] < r.MaxPerDay) {
				used[i]++
				break
			}
		}
	}
	for i, r := range rules {
		if r.MaxPerDay < 0 || used[i] < r.MaxPerDay {
			return members[i], true
		}
	}
	return members[0], false
}
