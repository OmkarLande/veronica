// Package audit appends every state-changing action to a JSON-lines log.
package audit

import (
	"bufio"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type Entry struct {
	Time   time.Time `json:"time"`
	User   string    `json:"user"`             // the name at that time
	UserID string    `json:"userId,omitempty"` // empty for Veronica itself and failed logins
	Client string    `json:"client,omitempty"` // MCP client the person worked through
	IP     string    `json:"ip"`
	Action string    `json:"action"`
	Target string    `json:"target"`
	Detail string    `json:"detail,omitempty"`
}

type Log struct {
	mu   sync.Mutex
	path string
}

func Open(dataDir string) *Log { return &Log{path: filepath.Join(dataDir, "audit.log")} }

func (l *Log) Write(e Entry) {
	e.Time = time.Now().UTC()
	l.mu.Lock()
	defer l.mu.Unlock()
	f, err := os.OpenFile(l.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	b, _ := json.Marshal(e)
	f.Write(append(b, '\n'))
}

// Page returns up to n entries, newest first, and the cursor of the next older page, 0 when
// there is none. before is such a cursor, or 0 for the newest entries. A cursor is where an
// entry starts in the file, so new entries never move it.
func (l *Log) Page(n int, before int64) (page []Entry, next int64) {
	page = []Entry{}
	l.mu.Lock()
	defer l.mu.Unlock()
	f, err := os.Open(l.path)
	if err != nil {
		return page, 0
	}
	defer f.Close()
	var in io.Reader = f
	if before > 0 {
		in = io.LimitReader(f, before)
	}
	type line struct {
		at   int64
		text []byte
	}
	last := make([]line, n) // a ring of the newest n lines, so only those are decoded
	count, at := 0, int64(0)
	for r := bufio.NewReader(in); ; count++ {
		text, err := r.ReadBytes('\n')
		if err != nil { // the end, or a line that was cut off
			break
		}
		last[count%n] = line{at, text}
		at += int64(len(text))
	}
	for i := count - 1; i >= max(count-n, 0); i-- {
		var e Entry
		if json.Unmarshal(last[i%n].text, &e) == nil {
			page = append(page, e)
		}
		next = last[i%n].at
	}
	return page, next
}
