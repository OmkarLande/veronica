// Package backups dumps databases on demand or on a schedule, uploads them to
// S3 (or keeps them locally when S3 isn't configured) and applies retention.
package backups

import (
	"context"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/OmkarLande/veronica/internal/dbx"
	"github.com/OmkarLande/veronica/internal/s3"
	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/store"
)

const defaultKeep = 7

type Manager struct {
	store   *store.Store
	runner  *dbx.Runner
	dataDir string
	mu      sync.Mutex
	active  map[string]bool // connID -> backup running
	tried   map[string]time.Time
	OnEvent func(action, target, detail string)
}

func New(st *store.Store, runner *dbx.Runner, dataDir string) *Manager {
	m := &Manager{store: st, runner: runner, dataDir: dataDir, active: map[string]bool{}, tried: map[string]time.Time{}}
	go m.scheduler()
	return m
}

// s3For is the backup bucket a database writes to: its chosen account, else the oldest one.
func (m *Manager) s3For(c store.DBConn) (*s3.Client, store.Account) {
	a, _ := m.store.ResolveAccount("backup", c.BackupAccount)
	return &s3.Client{Endpoint: a.Endpoint, Region: a.Region, Bucket: a.Bucket, AccessKey: a.AccessKey, SecretKey: a.Secret}, a
}

func (m *Manager) LocalDir(connName string) string {
	return filepath.Join(m.dataDir, "backups", connName)
}

// Start kicks off a backup in the background and returns its record.
func (m *Manager) Start(connID, trigger string) (store.Backup, error) {
	c, err := m.store.DBConn(connID)
	if err != nil {
		return store.Backup{}, err
	}
	m.mu.Lock()
	if m.active[connID] {
		m.mu.Unlock()
		return store.Backup{}, fmt.Errorf("a backup of %s is already running", c.Name)
	}
	m.active[connID] = true
	m.mu.Unlock()

	b := &store.Backup{ID: secure.RandomToken(6), ConnID: connID, Trigger: trigger, Status: "running", CreatedAt: time.Now().UTC()}
	if err := m.store.AddBackup(b); err != nil {
		m.done(connID)
		return store.Backup{}, err
	}
	go m.run(c, *b)
	return *b, nil
}

func (m *Manager) done(connID string) {
	m.mu.Lock()
	delete(m.active, connID)
	m.mu.Unlock()
}

var safeName = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)

func (m *Manager) run(c store.DBConn, b store.Backup) {
	defer m.done(c.ID)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Hour)
	defer cancel()

	fail := func(err error) {
		_ = m.store.UpdateBackup(b.ID, func(x *store.Backup) { x.Status, x.Error = "failed", err.Error() })
		m.event("backup.failed", c.Name, err.Error())
		log.Printf("backup %s failed: %v", c.Name, err)
	}

	dir := m.LocalDir(safeName.ReplaceAllString(c.Name, "_"))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		fail(err)
		return
	}
	stamp := time.Now().UTC().Format("2006-01-02T150405Z")
	file := fmt.Sprintf("%s-%s.sql.gz", safeName.ReplaceAllString(c.Name, "_"), stamp)
	path := filepath.Join(dir, file)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		fail(err)
		return
	}
	err = m.runner.Dump(ctx, c, f)
	f.Close()
	if err != nil {
		os.Remove(path)
		fail(err)
		return
	}
	st, _ := os.Stat(path)
	size := st.Size()

	keep := c.BackupKeep
	if keep <= 0 {
		keep = defaultKeep
	}
	cl, acct := m.s3For(c)
	if cl.Configured() {
		prefix := m.prefix(c, acct)
		key := prefix + file
		if err := cl.PutFile(ctx, key, path, "application/gzip"); err != nil {
			os.Remove(path)
			fail(fmt.Errorf("upload: %w", err))
			return
		}
		os.Remove(path) // S3 holds it now
		_ = m.store.UpdateBackup(b.ID, func(x *store.Backup) { x.Status, x.Location, x.Key, x.Size = "success", "s3", key, size })
		m.pruneS3(ctx, cl, prefix, keep)
	} else {
		_ = m.store.UpdateBackup(b.ID, func(x *store.Backup) { x.Status, x.Location, x.Key, x.Size = "success", "local", path, size })
		m.pruneLocal(dir, keep)
	}
	_ = m.store.UpdateDBConn(c.ID, func(x *store.DBConn) { x.LastBackupAt = time.Now().UTC() })
	m.event("backup.success", c.Name, fmt.Sprintf("%d bytes", size))
}

func (m *Manager) prefix(c store.DBConn, a store.Account) string {
	p := strings.Trim(a.Prefix, "/")
	if p != "" {
		p += "/"
	}
	return p + "veronica/" + safeName.ReplaceAllString(c.Name, "_") + "/"
}

func (m *Manager) pruneS3(ctx context.Context, cl *s3.Client, prefix string, keep int) {
	objs, err := cl.List(ctx, prefix)
	if err != nil || len(objs) <= keep {
		return
	}
	gone := map[string]bool{}
	for _, o := range objs[:len(objs)-keep] { // keys sort by timestamp
		if err := cl.Delete(ctx, o.Key); err == nil {
			gone[o.Key] = true
		}
	}
	_ = m.store.MarkBackupsDeleted(gone)
}

func (m *Manager) pruneLocal(dir string, keep int) {
	matches, _ := filepath.Glob(filepath.Join(dir, "*.sql.gz"))
	sort.Strings(matches)
	if len(matches) <= keep {
		return
	}
	gone := map[string]bool{}
	for _, p := range matches[:len(matches)-keep] {
		if os.Remove(p) == nil {
			gone[p] = true
		}
	}
	_ = m.store.MarkBackupsDeleted(gone)
}

func (m *Manager) event(action, target, detail string) {
	if m.OnEvent != nil {
		m.OnEvent(action, target, detail)
	}
}

// scheduler checks every minute for due backups. Times are in the server's
// local timezone (set TZ on the container, e.g. Europe/Berlin).
func (m *Manager) scheduler() {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for now := range t.C {
		for _, c := range m.store.DBConns() {
			if Due(c, now) && now.Sub(m.tried[c.ID]) > 55*time.Minute {
				m.tried[c.ID] = now // a failed run won't retry every minute
				if _, err := m.Start(c.ID, "schedule"); err != nil {
					log.Printf("scheduled backup %s: %v", c.Name, err)
				}
			}
		}
	}
}

// Due reports whether a scheduled backup should run at now.
func Due(c store.DBConn, now time.Time) bool {
	if now.Hour() != c.BackupHour {
		return false
	}
	since := now.Sub(c.LastBackupAt)
	switch c.BackupSchedule {
	case "daily":
		return since > 20*time.Hour
	case "weekly":
		return since > 6*24*time.Hour+12*time.Hour
	}
	return false
}
