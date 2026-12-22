package team

import (
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/OmkarLande/veronica/internal/secure"
)

func open(t *testing.T, dir, name, hash string) *Store {
	t.Helper()
	s, err := Open(dir, secure.NewKeys(make([]byte, 32)), name, hash)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// RFC 6238 appendix B, last six digits.
func TestTOTPVectors(t *testing.T) {
	secret := b32.EncodeToString([]byte("12345678901234567890"))
	for at, want := range map[int64]string{59: "287082", 1111111109: "081804", 1234567890: "005924", 20000000000: "353130"} {
		if got, _ := totpCode(secret, at/totpPeriod); got != want {
			t.Errorf("t=%d: got %s, want %s", at, got, want)
		}
	}
	now := time.Unix(1111111109, 0)
	step := now.Unix() / totpPeriod
	for off, ok := range map[int64]bool{-2: false, -1: true, 0: true, 1: true, 2: false} {
		c, _ := totpCode(secret, step+off)
		if _, got := matchTOTP(secret, c, now, 0); got != ok {
			t.Errorf("drift %d: got %v, want %v", off, got, ok)
		}
	}
}

func TestOwnerFollowsEnv(t *testing.T) {
	dir := t.TempDir()
	a := open(t, dir, "omkar", "h1").Owner()
	if !strings.HasPrefix(a.ID, IDPrefix) || a.CreatedBy != "system" || !a.MustSetUpTwoFactor() {
		t.Fatalf("owner: %+v", a)
	}
	if b := open(t, dir, "omkar", "h1").Owner(); b.ID != a.ID || b.Epoch != a.Epoch {
		t.Fatalf("a restart changed the owner: %+v", b)
	}
	if b := open(t, dir, "new-name", "h1").Owner(); b.ID != a.ID || b.Username != "new-name" || b.Epoch != a.Epoch {
		t.Fatalf("rename: %+v", b)
	}
	if b := open(t, dir, "new-name", "h2").Owner(); b.ID != a.ID || b.Epoch != a.Epoch+1 {
		t.Fatalf("a new password must end sessions: %+v", b)
	}
}

func TestTwoFactorCodesWorkOnce(t *testing.T) {
	dir := t.TempDir()
	s := open(t, dir, "omkar", "h")
	id, secret := s.Owner().ID, NewTOTPSecret()
	if _, err := s.EnableTwoFactor(id, secret, "000"); !errors.Is(err, ErrWrongCode) || s.Owner().HasTwoFactor() {
		t.Fatalf("a wrong code switched it on: %v", err)
	}
	step := time.Now().Unix() / totpPeriod
	first, _ := totpCode(secret, step)
	codes, err := s.EnableTwoFactor(id, secret, first)
	if err != nil || len(codes) != recoveryCount {
		t.Fatalf("enable: %v %v", codes, err)
	}
	if _, err := s.UseCode(id, first); err == nil {
		t.Fatal("the setup code worked again")
	}
	next, _ := totpCode(secret, step+1)
	if rec, err := s.UseCode(id, next[:3]+" "+next[3:]); err != nil || rec {
		t.Fatalf("next code: %v %v", rec, err)
	}
	if _, err := s.UseCode(id, next); err == nil {
		t.Fatal("a code worked twice")
	}
	if rec, err := s.UseCode(id, strings.ToLower(codes[3])); err != nil || !rec {
		t.Fatalf("recovery code: %v %v", rec, err)
	}
	if _, err := s.UseCode(id, codes[3]); err == nil {
		t.Fatal("a recovery code worked twice")
	}
	b, _ := os.ReadFile(s.path)
	if strings.Contains(string(b), secret) || strings.Contains(string(b), codes[0]) {
		t.Fatal("the secret or a recovery code is stored readable")
	}
}

// `veronica reset-2fa` runs next to the server, which must notice.
func TestChangeFromAnotherProcess(t *testing.T) {
	dir := t.TempDir()
	server := open(t, dir, "omkar", "h")
	id, secret := server.Owner().ID, NewTOTPSecret()
	c, _ := totpCode(secret, time.Now().Unix()/totpPeriod)
	if _, err := server.EnableTwoFactor(id, secret, c); err != nil {
		t.Fatal(err)
	}
	cli := open(t, dir, "omkar", "h")
	if err := cli.DisableTwoFactor(id); err != nil {
		t.Fatal(err)
	}
	if server.Owner().HasTwoFactor() {
		t.Fatal("the server still uses the old file")
	}
}
