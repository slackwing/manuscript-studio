package perm

import (
	"strings"
	"testing"
)

// Every action roles.json grants has a constant, and every constant is
// granted by some role — the two cannot drift apart.
func TestActionConstantsMatchRolesJSON(t *testing.T) {
	inJSON := map[string]bool{}
	for _, actions := range parsed.Roles {
		for _, a := range actions {
			if !strings.HasPrefix(a, "manage-role-") {
				inJSON[a] = true
			}
		}
	}
	consts := map[string]bool{}
	for _, a := range AllActions {
		consts[a] = true
		if !inJSON[a] {
			t.Errorf("constant %q is granted by no role in roles.json", a)
		}
	}
	for a := range inJSON {
		if !consts[a] {
			t.Errorf("roles.json grants %q but perm has no constant for it", a)
		}
	}
}
