// Package httperr is the API's one error shape (HTTP review F14): every
// non-2xx answer is JSON
//
//	{"error": "<what went wrong, in words a person can read>",
//	 "code":  "<machine-readable reason, when a client branches on one>",
//	 ...extra fields the code documents}
//
// The browser's transport (web/js/auth.js WriteSysHttp) shows "error" as the
// message and exposes the body as ApiError.data. Plain-text bodies (496
// http.Error calls, five spellings of "invalid body") are gone.
package httperr

import (
	"encoding/json"
	"net/http"
)

// Write answers status with {"error": message}.
func Write(w http.ResponseWriter, status int, message string) {
	WriteCode(w, status, "", message, nil)
}

// WriteCode answers status with {"error": message, "code": code} plus
// extra's fields (never overriding those two). An empty code is left out.
func WriteCode(w http.ResponseWriter, status int, code, message string, extra map[string]any) {
	body := make(map[string]any, len(extra)+2)
	for k, v := range extra {
		body[k] = v
	}
	body["error"] = message
	if code != "" {
		body["code"] = code
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body) // the header is out; nothing left to tell the client
}
