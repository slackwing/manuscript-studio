package auth

import "testing"

// Server.Shutdown stops the session store's expiry sweep; a second Close
// (a test's cleanup after it) must not panic on the closed channel.
func TestSessionStore_CloseTwice(t *testing.T) {
	s := NewSessionStore(nil) // the sweep's first tick is 15 minutes away
	s.Close()
	s.Close()
	select {
	case <-s.stop:
	default:
		t.Error("stop channel still open after Close")
	}
}
