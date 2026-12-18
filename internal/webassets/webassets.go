// Package webassets serves the web/ tree with content-addressed asset URLs.
//
// Every reference to a local script, module or stylesheet — a page's
// <script src>/<link href>, a module's imports, a classic script's
// `new URL('…', document.baseURI)`, a stylesheet's @import — is rewritten
// on the way out to `path?v=<hash>`, where the hash covers that file AND
// everything it references, transitively. A change anywhere below a page
// changes the URL the page asks for, so hashed URLs can be cached forever
// and no `?v=` pin is ever bumped by hand. (Pins in the sources are
// ignored: whatever follows `?v=` is replaced.)
package webassets

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// Assets reads files under Root (the web/ directory).
type Assets struct {
	Root string

	mu    sync.Mutex
	files map[string]*file
}

type file struct {
	mod  time.Time
	size int64
	raw  []byte
	sum  string // sha256 of raw
	refs []ref
}

// ref is one rewritable URL in a file: raw[start:end] is the URL (with any
// old ?v=), target the clean path it points at, relative to Root.
type ref struct {
	start, end int
	target     string
}

// Rewritable reports whether files of this name carry asset references.
func Rewritable(name string) bool {
	switch path.Ext(name) {
	case ".html", ".js", ".mjs", ".css":
		return true
	}
	return false
}

// Read returns the file at rel (slash path under Root) with its asset
// references stamped, and a hash of the result — the response's ETag.
func (a *Assets) Read(rel string) (data []byte, hash string, err error) {
	memo := map[string]string{}
	f, err := a.load(rel)
	if err != nil {
		return nil, "", err
	}
	out := a.stamp(f, memo)
	sum := sha256.Sum256(out)
	return out, hex.EncodeToString(sum[:8]), nil
}

// Hash is the content hash of rel and everything it references.
func (a *Assets) Hash(rel string) (string, error) {
	if _, err := a.load(rel); err != nil {
		return "", err
	}
	return a.hash(rel, map[string]string{}), nil
}

func (a *Assets) stamp(f *file, memo map[string]string) []byte {
	if len(f.refs) == 0 {
		return f.raw
	}
	var b strings.Builder
	last := 0
	for _, r := range f.refs {
		h := a.hash(r.target, memo)
		url := string(f.raw[r.start:r.end])
		if i := strings.Index(url, "?v="); i >= 0 {
			url = url[:i]
		}
		b.Write(f.raw[last:r.start])
		if h == "" { // missing target: leave the reference as written
			b.Write(f.raw[r.start:r.end])
		} else {
			b.WriteString(url + "?v=" + h)
		}
		last = r.end
	}
	b.Write(f.raw[last:])
	return []byte(b.String())
}

// hash: sha256 over every file rel reaches, itself included — each as its
// path and the sha256 of its bytes, in path order; "" when rel cannot be
// read. A SET, not a walk: a file inside an import cycle hashes the same
// whichever file the walk entered the cycle from, so every importer stamps
// it with ONE url (two urls load two instances of a module — two copies of
// its state). A reference that can't be read still counts by name, so its
// appearing changes the hash.
func (a *Assets) hash(rel string, memo map[string]string) string {
	if h, ok := memo[rel]; ok {
		return h
	}
	if _, err := a.load(rel); err != nil {
		return ""
	}
	sums := map[string]string{}
	var visit func(p string)
	visit = func(p string) {
		if _, ok := sums[p]; ok {
			return
		}
		f, err := a.load(p)
		if err != nil {
			sums[p] = ""
			return
		}
		sums[p] = f.sum
		for _, r := range f.refs {
			visit(r.target)
		}
	}
	visit(rel)
	paths := make([]string, 0, len(sums))
	for p := range sums {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	h := sha256.New()
	for _, p := range paths {
		h.Write([]byte(p + "=" + sums[p] + ";"))
	}
	sum := hex.EncodeToString(h.Sum(nil)[:5])
	memo[rel] = sum
	return sum
}

// load reads and parses rel, re-reading when the file changed on disk.
func (a *Assets) load(rel string) (*file, error) {
	full := filepath.Join(a.Root, filepath.FromSlash(rel))
	st, err := os.Stat(full)
	if err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.files == nil {
		a.files = map[string]*file{}
	}
	if f, ok := a.files[rel]; ok && f.mod.Equal(st.ModTime()) && f.size == st.Size() {
		return f, nil
	}
	raw, err := os.ReadFile(full)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(raw)
	f := &file{mod: st.ModTime(), size: st.Size(), raw: raw, sum: hex.EncodeToString(sum[:])}
	if Rewritable(rel) {
		f.refs = findRefs(rel, raw)
	}
	a.files[rel] = f
	return f, nil
}

var (
	// <script src="…"> / <link href="…"> in a page: relative to the page.
	htmlRef = regexp.MustCompile(`(?:src|href)="([^"]+?\.(?:m?js|css))(?:\?v=[^"]*)?"`)
	// import … from '…' / import '…' / import('…') in a module: relative to
	// the module.
	moduleRef = regexp.MustCompile(`(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}/[^'"]+?\.m?js)(?:\?v=[^'"]*)?['"]`)
	// new URL('…', document.baseURI) in a script: relative to the document,
	// i.e. the site root (pages live at the root of web/).
	baseURIRef = regexp.MustCompile(`new URL\((['"])([^'"]+?\.(?:m?js|css))(?:\?v=[^'"]*)?['"],\s*document\.baseURI\)`)
	// @import url("…") / @import "…" in a stylesheet: relative to it.
	cssRef = regexp.MustCompile(`@import\s+(?:url\(\s*)?(['"])([^'"]+?\.css)(?:\?v=[^'"]*)?['"]`)
)

func findRefs(rel string, raw []byte) []ref {
	dir := path.Dir(rel)
	var refs []ref
	add := func(m []int, group int, base string) {
		start, end := m[2*group], m[2*group+1]
		url := string(raw[start:end])
		// The URL span includes any old ?v= that follows it.
		if rest := raw[end:]; len(rest) > 3 && string(rest[:3]) == "?v=" {
			j := end + 3
			for j < len(raw) && raw[j] != '"' && raw[j] != '\'' {
				j++
			}
			end = j
		}
		if strings.Contains(url, "://") || strings.HasPrefix(url, "//") || strings.HasPrefix(url, "data:") {
			return
		}
		target := path.Clean(path.Join(base, url))
		if strings.HasPrefix(url, "/") {
			target = path.Clean(strings.TrimPrefix(url, "/"))
		}
		if strings.HasPrefix(target, "../") || target == ".." {
			return // outside Root
		}
		refs = append(refs, ref{start: start, end: end, target: target})
	}
	switch path.Ext(rel) {
	case ".html":
		for _, m := range htmlRef.FindAllSubmatchIndex(raw, -1) {
			add(m, 1, dir)
		}
		for _, m := range moduleRef.FindAllSubmatchIndex(raw, -1) { // inline modules
			add(m, 2, dir)
		}
	case ".mjs":
		for _, m := range moduleRef.FindAllSubmatchIndex(raw, -1) {
			add(m, 2, dir)
		}
		for _, m := range baseURIRef.FindAllSubmatchIndex(raw, -1) {
			add(m, 2, ".")
		}
	case ".js":
		for _, m := range baseURIRef.FindAllSubmatchIndex(raw, -1) {
			add(m, 2, ".")
		}
		for _, m := range moduleRef.FindAllSubmatchIndex(raw, -1) {
			add(m, 2, dir)
		}
	case ".css":
		for _, m := range cssRef.FindAllSubmatchIndex(raw, -1) {
			add(m, 2, dir)
		}
	}
	sortRefs(refs)
	return refs
}

func sortRefs(refs []ref) {
	for i := 1; i < len(refs); i++ {
		for j := i; j > 0 && refs[j].start < refs[j-1].start; j-- {
			refs[j], refs[j-1] = refs[j-1], refs[j]
		}
	}
}
