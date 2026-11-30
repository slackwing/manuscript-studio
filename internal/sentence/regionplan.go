package sentence

import "strings"

// EffSentence is a sentence as the reader sees it: its committed text, or
// the planner's user's suggestion for it.
type EffSentence struct {
	ID, Text string
}

// RegionPlacePlan plans placing text into the region a sketch's anchors
// mark (&sketch#id / &anchor#id … &end#id) in the manuscript's effective
// sentences: one suggestion per changed sentence — unchanged omitted,
// removed as "", additions attached in order — aligned with the migration
// pipeline's marker-aware segmentation. status is "ok", or
// "unsupported-layout" for shapes it does not handle (inline legacy
// anchors, newline-joined composed openers), which the client plans itself.
func RegionPlacePlan(sents []EffSentence, sketchID, text string) (status string, plan []PlaceEdit) {
	// Locate the region anchors in effective text. An opener/end may be a
	// WHOLE sentence (block form — anchors on their own lines, the
	// post-push shape) or ride INLINE inside a prose sentence: a
	// mid-paragraph region start ("&sketch#x{} prose…", 2026-08-22 inline
	// starts) or a pre-push composed suggestion carrying prose + "\n&end".
	isAnchor := func(text string, wantEnd bool) bool {
		trimmed := strings.TrimSpace(text)
		cmd, ok := ParseCommand(trimmed)
		if !ok || cmd.Raw != trimmed || cmd.Slug != sketchID {
			return false
		}
		if wantEnd {
			return cmd.Kind == CmdEnd
		}
		return cmd.Kind == CmdAnchor || cmd.Kind == CmdSketch
	}
	// joinOf normalizes the whitespace between a region command and its
	// neighboring prose — the join must survive re-placement byte-shape
	// intact (an inline " " start stays inline; an own-line "\n"/"\n\t"
	// stays its own line).
	joinOf := func(ws string) string {
		switch {
		case strings.Contains(ws, "\n\t"):
			return "\n\t"
		case strings.Contains(ws, "\n\n"):
			return "\n\n"
		case strings.Contains(ws, "\n"):
			return "\n"
		default:
			return " "
		}
	}
	// leadingOpener: text begins with this region's opener command followed
	// by more content → (rest-after-opener, opener raw, original join, true).
	leadingOpener := func(text string) (string, string, string, bool) {
		trimmed := strings.TrimSpace(text)
		cmd, ok := ParseCommand(trimmed)
		if !ok || cmd.Slug != sketchID || (cmd.Kind != CmdAnchor && cmd.Kind != CmdSketch) {
			return "", "", "", false
		}
		if len(trimmed) <= len(cmd.Raw) {
			return "", "", "", false
		}
		after := trimmed[len(cmd.Raw):]
		rest := strings.TrimLeft(after, " \t\n")
		join := joinOf(after[:len(after)-len(rest)])
		return rest, cmd.Raw, join, true
	}
	openIdx, endIdx := -1, -1
	openInline := false
	openCmdRaw, openRest, openJoin := "", "", " "
	for i := range sents {
		text := sents[i].Text
		if openIdx < 0 {
			if isAnchor(text, false) {
				openIdx = i
				continue
			}
			if rest, raw, join, ok := leadingOpener(text); ok {
				openIdx, openInline, openCmdRaw, openRest, openJoin = i, true, raw, rest, join
			}
			continue
		}
		if isAnchor(text, true) {
			endIdx = i
			break
		}
	}
	if openIdx < 0 || endIdx < 0 {
		return "unsupported-layout", nil
	}
	var interior []PlaceOld
	if openInline && openRest != "" {
		interior = append(interior, PlaceOld{ID: sents[openIdx].ID, Text: openRest})
	}
	for i := openIdx + 1; i < endIdx; i++ {
		interior = append(interior, PlaceOld{ID: sents[i].ID, Text: sents[i].Text})
	}
	if len(interior) == 0 {
		return "unsupported-layout", nil
	}
	plan = PlacePlan(interior, text)
	// Re-attach an inline opener to its planned text: the region command is
	// structure, not content — a plan must never eat it.
	if openInline {
		openID := sents[openIdx].ID
		for k := range plan {
			if plan[k].SentenceID == openID {
				t := strings.TrimSpace(plan[k].Text)
				if t == "" {
					plan[k].Text = openCmdRaw
				} else {
					plan[k].Text = openCmdRaw + openJoin + t
				}
			}
		}
	}
	return "ok", plan
}
