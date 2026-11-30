package api

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRealIP_BelievesOnlyTheProxysLastHop(t *testing.T) {
	cases := []struct {
		name, remote, xff, xreal, want string
	}{
		{"direct client, forged headers ignored", "203.0.113.9:5555", "1.2.3.4", "1.2.3.4", "203.0.113.9:5555"},
		{"via the proxy: the entry it appended", "172.17.0.1:40000", "1.2.3.4, 198.51.100.7", "", "198.51.100.7"},
		{"via loopback proxy", "127.0.0.1:40000", "198.51.100.7", "", "198.51.100.7"},
		{"X-Real-IP is never believed", "172.17.0.1:40000", "", "1.2.3.4", "172.17.0.1:40000"},
		{"garbage last hop ignored", "172.17.0.1:40000", "1.2.3.4, not-an-ip", "", "172.17.0.1:40000"},
	}
	for _, c := range cases {
		var got string
		h := realIP(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { got = r.RemoteAddr }))
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.RemoteAddr = c.remote
		if c.xff != "" {
			r.Header.Set("X-Forwarded-For", c.xff)
		}
		if c.xreal != "" {
			r.Header.Set("X-Real-IP", c.xreal)
		}
		h.ServeHTTP(httptest.NewRecorder(), r)
		if got != c.want {
			t.Errorf("%s: RemoteAddr %q, want %q", c.name, got, c.want)
		}
	}
}
