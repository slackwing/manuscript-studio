// Package problem is how a service says "the caller asked for something
// the rules refuse" — as opposed to failing. A service returns a
// *problem.Error for the caller's mistakes and any other error for its own
// failures; the HTTP layer maps the kinds to statuses in one place
// (handlers.serviceError), so services never import net/http.
package problem

import (
	"errors"
	"fmt"
)

type Kind int

const (
	Invalid  Kind = iota + 1 // the request breaks a rule (400)
	NotFound                 // the thing isn't there, or isn't the caller's to see (404)
	Conflict                 // it collides with the current state (409)
)

// Error carries a message meant for the person who made the request.
type Error struct {
	Kind Kind
	Msg  string
}

func (e *Error) Error() string { return e.Msg }

func Invalidf(format string, a ...any) error {
	return &Error{Kind: Invalid, Msg: fmt.Sprintf(format, a...)}
}

func NotFoundf(format string, a ...any) error {
	return &Error{Kind: NotFound, Msg: fmt.Sprintf(format, a...)}
}

func Conflictf(format string, a ...any) error {
	return &Error{Kind: Conflict, Msg: fmt.Sprintf(format, a...)}
}

// As reports whether err is (or wraps) a problem.
func As(err error) (*Error, bool) {
	var p *Error
	ok := errors.As(err, &p)
	return p, ok
}
