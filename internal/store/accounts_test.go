package store

import (
	"errors"
	"testing"
	"time"

	"github.com/OmkarLande/veronica/internal/secure"
)

func TestLegacySettingsMigrateToAccounts(t *testing.T) {
	dir := t.TempDir()
	keys := secure.NewKeys(make([]byte, 32))
	st, err := Open(dir, keys)
	if err != nil {
		t.Fatal(err)
	}
	st.UpdateSettings(func(s *Settings) {
		s.S3Bucket, s.S3Prefix, s.S3Secret, s.S3AccessKey = "mybucket", "vps-backups", "sek", "AKIA"
		s.VercelToken, s.VercelTeamID = "vtok", "team_1"
		s.GitToken = "ghp"
	})

	st, err = Open(dir, keys) // reopen: migration runs
	if err != nil {
		t.Fatal(err)
	}
	b, ok := st.ResolveAccount("backup", "")
	if !ok || b.Name != "mybucket" || b.Prefix != "vps-backups" || b.Secret != "sek" {
		t.Fatalf("backup account: %+v", b)
	}
	if v, ok := st.ResolveAccount("vercel", "VERCEL"); !ok || v.Secret != "vtok" || v.TeamID != "team_1" {
		t.Fatalf("vercel account: %+v", v)
	}
	if len(st.Accounts("render")) != 0 || len(st.Accounts("storage")) != 0 {
		t.Fatal("accounts invented for unset services")
	}
	if s := st.Settings(); s.S3Bucket != "" || s.VercelToken != "" || s.GitToken != "ghp" {
		t.Fatalf("legacy fields not cleared, or git token lost: %+v", s)
	}

	st, _ = Open(dir, keys) // and it stays migrated, secrets intact
	if len(st.Accounts("")) != 2 {
		t.Fatalf("migrated twice: %d accounts", len(st.Accounts("")))
	}
	if b, _ := st.ResolveAccount("backup", b.ID); b.Secret != "sek" {
		t.Fatal("secret lost across reopen")
	}

	// removal is refused while something depends on the account, and refusing changes nothing
	st.AddAccount(Account{ID: "stor1", Kind: "storage", Name: "assets"}, "u_1")
	st.AddShare(Share{Token: "t", Key: "a", Account: "stor1"})
	if err := st.DeleteAccount("stor1"); !errors.Is(err, ErrInUse) {
		t.Fatalf("deleted a bucket with a live share link: %v", err)
	}
	if _, ok := st.Share("t"); !ok || len(st.Accounts("storage")) != 1 {
		t.Fatal("a refused delete changed something")
	}
	st.DeleteShare("t")
	if err := st.DeleteAccount("stor1"); err != nil {
		t.Fatal(err)
	}

	// a database using the default backup bucket (no pin) blocks removing it; pinning it elsewhere unblocks
	st.AddAccount(Account{ID: "bk2", Kind: "backup", Name: "second", CreatedAt: time.Now().Add(time.Hour)}, "u_1")
	st.AddDBConn(DBConn{ID: "db1", Name: "prod"}, "u_1")
	first, _ := st.ResolveAccount("backup", "")
	if err := st.DeleteAccount(first.ID); !errors.Is(err, ErrInUse) {
		t.Fatalf("deleted the default backup bucket while a database uses it: %v", err)
	}
	st.UpdateDBConn("db1", func(c *DBConn) { c.BackupAccount = "bk2" })
	if err := st.DeleteAccount(first.ID); err != nil {
		t.Fatalf("could not delete an unused backup bucket: %v", err)
	}
	if err := st.DeleteAccount("bk2"); !errors.Is(err, ErrInUse) {
		t.Fatal("deleted a backup bucket a database is pinned to")
	}
}
