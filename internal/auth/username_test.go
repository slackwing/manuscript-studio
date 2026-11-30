package auth

import "testing"

// One username rule for sign-up and the admin API (2–32 chars, lowercase
// letters/digits/-/_, starting with a letter or digit).
func TestValidateUsername(t *testing.T) {
	for _, ok := range []string{"andrew", "admin", "mu2test4", "a1", "test-user-1796034759045517856", "x_y-z", "0abc", "abcdefghijklmnopqrstuvwxyz012345"} {
		if err := ValidateUsername(ok); err != nil {
			t.Errorf("ValidateUsername(%q) = %v, want ok", ok, err)
		}
	}
	for _, bad := range []string{"", "a", "Andrew", "-lead", "_lead", "has space", "dot.name", "abcdefghijklmnopqrstuvwxyz0123456", "émile"} {
		if err := ValidateUsername(bad); err == nil {
			t.Errorf("ValidateUsername(%q) = nil, want refused", bad)
		}
	}
}
