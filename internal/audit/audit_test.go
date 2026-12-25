package audit

import (
	"bytes"
	"fmt"
	"os"
	"testing"
	"time"
)

func TestPageHasNoGapsOrDuplicates(t *testing.T) {
	l := Open(t.TempDir())
	if page, next := l.Page(5, 0); page == nil || len(page) != 0 || next != 0 {
		t.Fatalf("empty log: %v, %d", page, next)
	}
	const total = 23
	for i := range total {
		l.Write(Entry{Target: fmt.Sprint(i)})
	}
	// Give every entry the same time: the order must not depend on it.
	b, _ := os.ReadFile(l.path)
	lines := bytes.SplitAfter(b, []byte("\n"))
	for i, ln := range lines[:total] {
		lines[i] = append([]byte(`{"time":"2026-01-02T03:04:05Z"`), ln[bytes.IndexByte(ln, ','):]...)
	}
	if err := os.WriteFile(l.path, bytes.Join(lines, nil), 0o600); err != nil {
		t.Fatal(err)
	}

	for _, n := range []int{1, 5, 23, 50} {
		want, cursor := total-1, int64(0)
		for {
			page, next := l.Page(n, cursor)
			for _, e := range page {
				if e.Target != fmt.Sprint(want) || !e.Time.Equal(time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)) {
					t.Fatalf("pages of %d: got %s at %s, want %d", n, e.Target, e.Time, want)
				}
				want--
			}
			if next == 0 {
				break
			}
			cursor = next
		}
		if want != -1 {
			t.Errorf("pages of %d stopped before entry %d", n, want)
		}
	}

	_, next := l.Page(5, 0)
	l.Write(Entry{Target: "new"})
	if page, _ := l.Page(1, next); page[0].Target != "17" {
		t.Errorf("a new entry moved the next page to %s", page[0].Target)
	}
}
