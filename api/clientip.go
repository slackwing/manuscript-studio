package api

import (
	"net"
	"net/http"
	"strings"
)

// realIP sets RemoteAddr to the client's address. It replaces chi's
// middleware.RealIP, which believed X-Real-IP / True-Client-IP /
// X-Forwarded-For from anyone — so the per-address login throttle could be
// dodged by sending a new header each time. Here forwarded headers count
// only when the peer is our own reverse proxy (a loopback or private
// address: Apache on the VM, Docker's bridge), and only the LAST
// X-Forwarded-For entry, the one that proxy appended.
func realIP(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if ip := clientIP(r); ip != "" {
			r.RemoteAddr = ip
		}
		next.ServeHTTP(w, r)
	})
}

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	peer := net.ParseIP(host)
	if peer == nil || !(peer.IsLoopback() || peer.IsPrivate()) {
		return "" // not our proxy: its headers are the client's to invent
	}
	xff := r.Header.Get("X-Forwarded-For")
	if xff == "" {
		return ""
	}
	parts := strings.Split(xff, ",")
	last := strings.TrimSpace(parts[len(parts)-1])
	if net.ParseIP(last) == nil {
		return ""
	}
	return last
}
