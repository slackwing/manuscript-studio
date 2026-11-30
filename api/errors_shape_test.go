package api

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// The API answers every error in one JSON shape (internal/httperr; HTTP
// review F14): 496 plain-text http.Error calls with five spellings of
// "invalid body" once lived beside three hand-built JSON bodies. A source
// scan keeps http.Error out of the server.
func TestEveryErrorGoesThroughHTTPErr(t *testing.T) {
	plain := regexp.MustCompile(`\bhttp\.Error\(`)
	var offenders []string
	for _, root := range []string{".", "../internal"} {
		_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() && d.Name() == "segman" { // vendored
				return filepath.SkipDir
			}
			if d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return nil
			}
			src, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			for i, line := range strings.Split(string(src), "\n") {
				if plain.MatchString(line) && !strings.HasPrefix(strings.TrimSpace(line), "//") {
					offenders = append(offenders, path+":"+strconv.Itoa(i+1))
				}
			}
			return nil
		})
	}
	if len(offenders) > 0 {
		t.Errorf("plain-text errors (use httperr.Write / WriteCode): %v", offenders)
	}
}
