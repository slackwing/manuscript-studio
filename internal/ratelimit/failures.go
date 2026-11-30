package ratelimit

import (
	"math"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// Failures throttles repeated FAILURES per key — wrong passwords, bad invite
// codes. Each failure spends a token from the key's bucket; a key whose
// bucket is empty is blocked until a token refills. Successes cost nothing,
// so legitimate use (a test suite that logs in hundreds of times) is never
// throttled, while guessing is.
type Failures struct {
	mu        sync.Mutex
	burst     int
	refill    time.Duration
	buckets   map[string]*bucket
	lastSweep time.Time
}

// NewFailures allows burst failures per key, then one more per refill.
func NewFailures(burst int, refill time.Duration) *Failures {
	if burst < 1 {
		burst = 1
	}
	return &Failures{burst: burst, refill: refill, buckets: map[string]*bucket{}}
}

func (f *Failures) bucketFor(key string, now time.Time) *bucket {
	if now.Sub(f.lastSweep) >= sweepInterval {
		for k, b := range f.buckets {
			if now.Sub(b.lastSeen) > bucketIdleTTL && b.lim.TokensAt(now) >= float64(f.burst) {
				delete(f.buckets, k)
			}
		}
		f.lastSweep = now
	}
	b, ok := f.buckets[key]
	if !ok {
		b = &bucket{lim: rate.NewLimiter(rate.Every(f.refill), f.burst)}
		f.buckets[key] = b
	}
	b.lastSeen = now
	return b
}

// Blocked reports whether any of keys has no failures left, and how long
// until it has one again. It spends nothing.
func (f *Failures) Blocked(keys ...string) (bool, time.Duration) {
	now := time.Now()
	f.mu.Lock()
	defer f.mu.Unlock()
	var wait time.Duration
	for _, k := range keys {
		tokens := f.bucketFor(k, now).lim.TokensAt(now)
		if tokens < 1 {
			d := time.Duration(math.Ceil((1 - tokens) * float64(f.refill)))
			if d > wait {
				wait = d
			}
		}
	}
	return wait > 0, wait
}

// Fail spends one failure from each key.
func (f *Failures) Fail(keys ...string) {
	now := time.Now()
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, k := range keys {
		f.bucketFor(k, now).lim.AllowN(now, 1)
	}
}
