package backups

import (
	"testing"
	"time"

	"github.com/OmkarLande/veronica/internal/store"
)

func TestDue(t *testing.T) {
	at := func(h int) time.Time { return time.Date(2026, 11, 29, h, 5, 0, 0, time.Local) }
	c := store.DBConn{BackupSchedule: "daily", BackupHour: 3}
	if !Due(c, at(3)) {
		t.Error("never backed up, at hour: should be due")
	}
	if Due(c, at(4)) {
		t.Error("wrong hour: not due")
	}
	c.LastBackupAt = at(3).Add(-2 * time.Hour)
	if Due(c, at(3)) {
		t.Error("backed up 2h ago: not due")
	}
	c.LastBackupAt = at(3).Add(-24 * time.Hour)
	if !Due(c, at(3)) {
		t.Error("backed up yesterday: due")
	}
	c.BackupSchedule = "weekly"
	if Due(c, at(3)) {
		t.Error("weekly, 1 day ago: not due")
	}
	c.LastBackupAt = at(3).Add(-7 * 24 * time.Hour)
	if !Due(c, at(3)) {
		t.Error("weekly, 7 days ago: due")
	}
	c.BackupSchedule = "off"
	if Due(c, at(3)) {
		t.Error("off: never due")
	}
}
