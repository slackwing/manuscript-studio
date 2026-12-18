package webassets

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

func write(t *testing.T, root, rel, body string) {
	t.Helper()
	p := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	// Distinct mtimes even within one clock tick.
	future := time.Now().Add(time.Duration(len(body)) * time.Millisecond)
	_ = os.Chtimes(p, future, future)
}

var pin = regexp.MustCompile(`\?v=([0-9a-f]+)`)

func pins(s string) []string {
	var out []string
	for _, m := range pin.FindAllStringSubmatch(s, -1) {
		out = append(out, m[1])
	}
	return out
}

func tree(t *testing.T) (*Assets, string) {
	root := t.TempDir()
	write(t, root, "index.html", `<html><head>
<link rel="stylesheet" href="css/book.css?v=252">
<link href="https://fonts.example/x.css" rel="stylesheet">
<script src="https://cdn.example/lib.js"></script>
<script src="js/loader.js?v=7"></script>
</head></html>`)
	write(t, root, "js/loader.js", `const p = import(new URL('scratchpad/modal.mjs?v=91', document.baseURI).href);`)
	write(t, root, "scratchpad/modal.mjs", `import { a } from './core.mjs?v=89';
import './side.mjs';
export const m = a;`)
	write(t, root, "scratchpad/core.mjs", `import { b } from './leaf.mjs?v=3'; export const a = b;`)
	write(t, root, "scratchpad/leaf.mjs", `export const b = 1;`)
	write(t, root, "scratchpad/side.mjs", `import './modal.mjs'; // a cycle back`)
	write(t, root, "css/book.css", `@import url("parts/base.css?v=2"); @import url("https://fonts.example/f.css"); body {}`)
	write(t, root, "css/parts/base.css", `p {}`)
	return &Assets{Root: root}, root
}

func TestRead_StampsEveryLocalReference(t *testing.T) {
	a, _ := tree(t)
	page, _, err := a.Read("index.html")
	if err != nil {
		t.Fatal(err)
	}
	s := string(page)
	if strings.Contains(s, `?v=252"`) || strings.Contains(s, `?v=7"`) {
		t.Errorf("hand pins survived: %s", s)
	}
	if got := len(pins(s)); got != 2 {
		t.Errorf("page has %d stamped refs, want 2 (book.css, loader.js): %s", got, s)
	}
	for _, ext := range []string{"https://fonts.example/x.css\"", "https://cdn.example/lib.js\""} {
		if !strings.Contains(s, ext) {
			t.Errorf("external URL changed: %s", ext)
		}
	}
	loader, _, _ := a.Read("js/loader.js")
	if !regexp.MustCompile(`new URL\('scratchpad/modal\.mjs\?v=[0-9a-f]{10}', document\.baseURI\)`).Match(loader) {
		t.Errorf("document-relative URL not stamped: %s", loader)
	}
	modal, _, _ := a.Read("scratchpad/modal.mjs")
	if !regexp.MustCompile(`from '\./core\.mjs\?v=[0-9a-f]{10}'`).Match(modal) || !regexp.MustCompile(`import '\./side\.mjs\?v=[0-9a-f]{10}'`).Match(modal) {
		t.Errorf("module imports not stamped: %s", modal)
	}
	css, _, _ := a.Read("css/book.css")
	if !regexp.MustCompile(`@import url\("parts/base\.css\?v=[0-9a-f]{10}"\)`).Match(css) || !strings.Contains(string(css), "https://fonts.example/f.css") {
		t.Errorf("stylesheet imports: %s", css)
	}
}

// A change to a leaf changes the URL of everything above it — the page
// included — and nothing beside it.
func TestHash_ChangesUpTheChain(t *testing.T) {
	a, root := tree(t)
	before := map[string]string{}
	for _, f := range []string{"index.html", "js/loader.js", "scratchpad/modal.mjs", "scratchpad/core.mjs", "scratchpad/leaf.mjs", "css/book.css"} {
		h, err := a.Hash(f)
		if err != nil {
			t.Fatal(err)
		}
		before[f] = h
	}
	write(t, root, "scratchpad/leaf.mjs", `export const b = 2; // changed`)
	for f, h0 := range before {
		h, _ := a.Hash(f)
		changed := h != h0
		wantChanged := f != "css/book.css"
		if changed != wantChanged {
			t.Errorf("%s: changed=%v, want %v", f, changed, wantChanged)
		}
	}
}

func TestRead_MissingTargetLeftAsWritten(t *testing.T) {
	root := t.TempDir()
	write(t, root, "p.html", `<script src="js/gone.js?v=4"></script>`)
	a := &Assets{Root: root}
	out, _, err := a.Read("p.html")
	if err != nil {
		t.Fatal(err)
	}
	if string(out) != `<script src="js/gone.js?v=4"></script>` {
		t.Errorf("a missing target was rewritten: %s", out)
	}
}

// A module's stamped URL is the same in every file that imports it — even
// inside an import cycle. When the cycle was cut wherever the walk happened
// to enter it, two importers stamped two different ?v= for the same file
// and the browser loaded it TWICE: two instances, two copies of its state
// (pad-notes.mjs ↔ scroll.mjs — a module reading pad-notes' active editor
// through scroll's copy found none).
func TestRead_OneURLPerFileThroughACycle(t *testing.T) {
	root := t.TempDir()
	write(t, root, "a.mjs", `import './b.mjs'; export const a = 1;`)
	write(t, root, "b.mjs", `import './a.mjs'; export const b = 1;`)
	write(t, root, "c.mjs", `import './a.mjs'; import './b.mjs';`)
	write(t, root, "d.mjs", `import './b.mjs'; import './a.mjs';`)
	as := &Assets{Root: root}
	urls := map[string]map[string]bool{} // target → every ?v= stamped for it
	for _, from := range []string{"a.mjs", "b.mjs", "c.mjs", "d.mjs"} {
		out, _, err := as.Read(from)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range regexp.MustCompile(`'\./([a-z]\.mjs)\?v=([0-9a-f]+)'`).FindAllStringSubmatch(string(out), -1) {
			if urls[m[1]] == nil {
				urls[m[1]] = map[string]bool{}
			}
			urls[m[1]][m[2]] = true
		}
	}
	for target, vs := range urls {
		if len(vs) != 1 {
			t.Errorf("%s stamped %d ways: %v", target, len(vs), vs)
		}
	}
	// Still a content hash: an edit anywhere in the cycle changes both.
	h1, _ := as.Hash("a.mjs")
	write(t, root, "b.mjs", `import './a.mjs'; export const b = 2;`)
	h2, _ := as.Hash("a.mjs")
	if h1 == h2 {
		t.Error("a.mjs's hash ignored an edit to b.mjs")
	}
}
