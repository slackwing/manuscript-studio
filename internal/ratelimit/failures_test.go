package ratelimit

import (
	"testing"
	"time"
)

func TestFailuresBlockAfterBurstAndCountOnlyFailures(t *testing.T) {
	f := NewFailures(3, time.Hour)
	for i := 0; i < 3; i++ {
		if blocked, _ := f.Blocked("u:alice", "ip:1"); blocked {
			t.Fatalf("blocked after %d failures, want 3 allowed", i)
		}
		f.Fail("u:alice", "ip:1")
	}
	blocked, wait := f.Blocked("u:alice", "ip:1")
	if !blocked || wait <= 0 || wait > time.Hour {
		t.Fatalf("after the burst: blocked=%v wait=%v, want blocked with a wait ≤ 1h", blocked, wait)
	}
	// Checking spends nothing, and other keys are independent.
	for i := 0; i < 10; i++ {
		f.Blocked("u:bob")
	}
	if blocked, _ := f.Blocked("u:bob", "ip:2"); blocked {
		t.Fatalf("a key with no failures must not be blocked")
	}
	// Any blocked key blocks the attempt (a fresh IP does not unblock alice).
	if blocked, _ := f.Blocked("u:alice", "ip:3"); !blocked {
		t.Fatalf("an exhausted account key must block on any IP")
	}
}

func TestFailuresRefill(t *testing.T) {
	f := NewFailures(1, 20*time.Millisecond)
	f.Fail("k")
	if blocked, _ := f.Blocked("k"); !blocked {
		t.Fatalf("one failure with burst 1 must block")
	}
	time.Sleep(30 * time.Millisecond)
	if blocked, _ := f.Blocked("k"); blocked {
		t.Fatalf("a refilled key must not be blocked")
	}
}
