// Package fractional generates order keys: strings that sort in the order of
// the items they label, so an item can be placed between two others without
// renumbering anything.
//
// A key is a base-36 fraction written with the digits 0-9a-z — "a0000" is
// 0.a0000 — so comparing two keys as strings compares the fractions. Between
// any two keys there is always another (the midpoint, one digit longer at
// most), and keys only grow where items are packed tightly.
//
// The alphabet is lowercase letters and digits only: for those, byte order
// (Go's) and the database's en_US collation (ORDER BY position) agree.
//
// Trailing zeros: "b" and "b0000" are the same fraction but different
// strings, and nothing sorts between "k" and "k0". Keys made here never end
// in "0", but stored keys from the first scheme ("a0000", "a0010") do, so
// the arithmetic runs on keys with their trailing zeros stripped. A result
// strictly between two fractions is also strictly between the strings.
package fractional

import (
	"fmt"
	"strings"
)

const digits = "0123456789abcdefghijklmnopqrstuvwxyz"

// First is the key for the first item of an empty list.
const First = "a0000"

// Between returns a key that sorts strictly after `before` and strictly
// before `after`. "" means the open end: ("", "") is First, (k, "") appends,
// ("", k) prepends. Keys outside the alphabet, or before >= after, are an
// error — never a guess.
func Between(before, after string) (string, error) {
	if before == "" && after == "" {
		return First, nil
	}
	if err := check(before); err != nil {
		return "", err
	}
	if err := check(after); err != nil {
		return "", err
	}
	a, b := strings.TrimRight(before, "0"), strings.TrimRight(after, "0")
	if after != "" && (before >= after || a >= b) {
		return "", fmt.Errorf("fractional: %q is not before %q", before, after)
	}
	return midpoint(a, b), nil
}

// AtIndex returns a key for inserting at index into keys (sorted ascending):
// 0 is before the first, len(keys) after the last.
func AtIndex(keys []string, index int) (string, error) {
	if index < 0 || index > len(keys) {
		return "", fmt.Errorf("fractional: index %d out of range [0, %d]", index, len(keys))
	}
	before, after := "", ""
	if index > 0 {
		before = keys[index-1]
	}
	if index < len(keys) {
		after = keys[index]
	}
	return Between(before, after)
}

// Spread returns n keys, evenly spaced and ascending, for relabelling a
// whole list — the way out when stored keys leave no room (two keys of the
// same value, such as "a0" and "a0000", or keys from outside the alphabet).
func Spread(n int) []string {
	width, room := 1, len(digits)
	for room <= n {
		width++
		room *= len(digits)
	}
	keys := make([]string, n)
	for i := range keys {
		v := (i + 1) * room / (n + 1)
		b := make([]byte, width)
		for j := width - 1; j >= 0; j-- {
			b[j] = digits[v%len(digits)]
			v /= len(digits)
		}
		keys[i] = strings.TrimRight(string(b), "0")
	}
	return keys
}

func check(k string) error {
	for i := 0; i < len(k); i++ {
		if strings.IndexByte(digits, k[i]) < 0 {
			return fmt.Errorf("fractional: key %q has %q, outside 0-9a-z", k, k[i])
		}
	}
	return nil
}

// midpoint: a < b as fractions; b == "" is 1 (the open end). Returns a
// string strictly between them that does not end in "0".
func midpoint(a, b string) string {
	if b != "" {
		// Shared leading digits stay; recurse on what differs. A shorter a
		// reads as padded with zeros.
		n := 0
		for n < len(b) && digitAt(a, n) == b[n] {
			n++
		}
		if n > 0 {
			rest := ""
			if n < len(a) {
				rest = a[n:]
			}
			return b[:n] + midpoint(rest, b[n:])
		}
	}
	da := 0
	if a != "" {
		da = strings.IndexByte(digits, a[0])
	}
	db := len(digits)
	if b != "" {
		db = strings.IndexByte(digits, b[0])
	}
	if db-da > 1 {
		return string(digits[(da+db+1)/2])
	}
	// Adjacent first digits. A longer b: its first digit alone is already
	// between. Otherwise keep a's first digit and go one place deeper,
	// towards the open end.
	if len(b) > 1 {
		return b[:1]
	}
	rest := ""
	if len(a) > 1 {
		rest = a[1:]
	}
	return string(digits[da]) + midpoint(rest, "")
}

func digitAt(s string, i int) byte {
	if i < len(s) {
		return s[i]
	}
	return '0'
}
