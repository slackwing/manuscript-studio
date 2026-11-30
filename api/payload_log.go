package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Durable request log: EVERY request is appended to a daily JSONL file
// BEFORE its handler runs, bodies included, so anything a user typed
// survives even when the save itself fails (a silent sketch-note save bug
// once ate real writing — and the docker logs that might have helped died
// with the container on the next redeploy).
//
//   - every method, every path (static assets included), query strings too;
//   - JSON/text bodies are logged verbatim (10MB cap); other content types
//     (e.g. image uploads) log their content-type + byte count — raw binary
//     in a JSONL is noise, and images land in the DB anyway;
//   - credentials never reach the log: any JSON field whose name marks it
//     as a secret (password, token, invite code, …) is written as
//     "[redacted]" wherever it appears, on every route — the rule is a
//     property of the FIELD, not of a path someone has to remember to list
//     (signup and admin user-creation bodies were once logged verbatim).
//     Form-encoded bodies are logged by size only; secret-named query
//     parameters are redacted the same way;
//   - files land in <dir>/YYYY-MM-DD.jsonl (0600, directory 0700). In the
//     container that's the host-mounted /logs, which is what makes them
//     survive redeploys; native dev falls back to a logs dir beside the
//     config file.
//
// Disable with MANUSCRIPT_STUDIO_PAYLOAD_LOG=off.

const payloadLogMaxBody = 10 << 20

// resolvePayloadLogDir picks the mounted /logs when it exists (container),
// else a logs dir beside the config file (native dev), else "" (disabled).
func resolvePayloadLogDir() string {
	if os.Getenv("MANUSCRIPT_STUDIO_PAYLOAD_LOG") == "off" {
		return ""
	}
	if st, err := os.Stat("/logs"); err == nil && st.IsDir() {
		return "/logs/payloads"
	}
	if cfg := os.Getenv("MANUSCRIPT_STUDIO_CONFIG_FILE"); cfg != "" {
		return filepath.Join(filepath.Dir(cfg), "logs", "payloads")
	}
	return ""
}

// textualBody: content types whose bytes are worth logging verbatim.
// Form-encoded bodies are not: nothing in the app posts them, and a login
// form would carry a password with no field structure to redact by.
func textualBody(ct string) bool {
	return strings.HasPrefix(ct, "application/json") ||
		strings.HasPrefix(ct, "text/")
}

const redacted = "[redacted]"

// secretField reports whether a JSON field or query parameter name marks a
// credential. Matching is by substring so new spellings (new_password,
// auth_token, invite_code) are covered without touching this list.
func secretField(name string) bool {
	n := strings.ToLower(name)
	for _, marker := range []string{"password", "passwd", "secret", "token", "invite", "authorization", "api_key", "apikey"} {
		if strings.Contains(n, marker) {
			return true
		}
	}
	return false
}

// redactJSON returns body with every secret-named field's value replaced,
// at any depth. ok is false when body is not JSON.
func redactJSON(body []byte) (out json.RawMessage, ok bool) {
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.UseNumber() // numbers round-trip exactly
	var v interface{}
	if err := dec.Decode(&v); err != nil {
		return nil, false
	}
	if dec.More() {
		return nil, false
	}
	scrubbed, err := json.Marshal(redactValue(v))
	if err != nil {
		return nil, false
	}
	return scrubbed, true
}

func redactValue(v interface{}) interface{} {
	switch x := v.(type) {
	case map[string]interface{}:
		for k, val := range x {
			if secretField(k) {
				x[k] = redacted
			} else {
				x[k] = redactValue(val)
			}
		}
		return x
	case []interface{}:
		for i := range x {
			x[i] = redactValue(x[i])
		}
		return x
	default:
		return v
	}
}

// redactQuery replaces the values of secret-named parameters in a raw query
// string; an unparseable query is logged as redacted whole.
func redactQuery(raw string) string {
	q, err := url.ParseQuery(raw)
	if err != nil {
		return redacted
	}
	changed := false
	for k := range q {
		if secretField(k) {
			q[k] = []string{redacted}
			changed = true
		}
	}
	if !changed {
		return raw
	}
	return q.Encode()
}

type payloadLogger struct {
	mu      sync.Mutex
	dir     string
	tighten sync.Once
}

func (pl *payloadLogger) write(entry map[string]interface{}) {
	line, err := json.Marshal(entry)
	if err != nil {
		return
	}
	pl.mu.Lock()
	defer pl.mu.Unlock()
	if err := os.MkdirAll(pl.dir, 0o700); err != nil {
		return
	}
	// Bodies are users' writing: owner-only, including a directory an
	// earlier build created 0755.
	pl.tighten.Do(func() { _ = os.Chmod(pl.dir, 0o700) })
	name := filepath.Join(pl.dir, time.Now().UTC().Format("2006-01-02")+".jsonl")
	f, err := os.OpenFile(name, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	f.Write(append(line, '\n'))
}

// payloadLogMiddleware tees every request into the log and hands the
// handler an untouched replacement body reader. Logging is best-effort: it
// must never fail or block a request beyond the file append.
func payloadLogMiddleware(dir string) func(http.Handler) http.Handler {
	pl := &payloadLogger{dir: dir}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			entry := map[string]interface{}{
				"ts":     time.Now().UTC().Format(time.RFC3339Nano),
				"method": r.Method,
				"path":   r.URL.Path,
			}
			if q := r.URL.RawQuery; q != "" {
				entry["query"] = redactQuery(q)
			}
			ct := r.Header.Get("Content-Type")
			if r.Body != nil && r.ContentLength != 0 {
				if textualBody(ct) {
					body, err := io.ReadAll(io.LimitReader(r.Body, payloadLogMaxBody))
					if err == nil {
						rest := r.Body // anything beyond the cap still reaches the handler
						r.Body = io.NopCloser(io.MultiReader(bytes.NewReader(body), rest))
						if scrubbed, ok := redactJSON(body); ok {
							entry["body"] = scrubbed
						} else if strings.HasPrefix(ct, "application/json") {
							// Claims JSON but does not parse: no field
							// structure to redact by, so log its size only.
							entry["body_bytes"] = len(body)
						} else if len(body) > 0 {
							entry["body_raw"] = string(body)
						}
					}
				} else {
					entry["content_type"] = ct
					if r.ContentLength > 0 {
						entry["body_bytes"] = r.ContentLength
					}
				}
			}
			pl.write(entry)
			next.ServeHTTP(w, r)
		})
	}
}
