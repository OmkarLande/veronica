package team

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

// Two-factor login: TOTP (RFC 6238) with SHA-1, 6 digits and 30 seconds, the only
// combination every authenticator app supports, plus one-time recovery codes.

const (
	totpPeriod    = 30
	recoveryCount = 10
)

var (
	b32          = base32.StdEncoding.WithPadding(base32.NoPadding)
	ErrWrongCode = errors.New("wrong or already used code")
)

func NewTOTPSecret() string {
	b := make([]byte, 20)
	rand.Read(b) // never fails since Go 1.24
	return b32.EncodeToString(b)
}

func totpCode(secret string, step int64) (string, error) {
	key, err := b32.DecodeString(secret)
	if err != nil {
		return "", err
	}
	m := hmac.New(sha1.New, key)
	var c [8]byte
	binary.BigEndian.PutUint64(c[:], uint64(step))
	m.Write(c[:])
	h := m.Sum(nil)
	o := h[len(h)-1] & 15
	return fmt.Sprintf("%06d", (binary.BigEndian.Uint32(h[o:])&0x7fffffff)%1_000_000), nil
}

// matchTOTP returns the step a code belongs to, allowing one step of clock drift and
// refusing steps up to last, so a code can't be used twice.
func matchTOTP(secret, code string, now time.Time, last int64) (int64, bool) {
	cur := now.Unix() / totpPeriod
	for step := cur - 1; step <= cur+1; step++ {
		want, err := totpCode(secret, step)
		if err == nil && step > last && subtle.ConstantTimeCompare([]byte(want), []byte(code)) == 1 {
			return step, true
		}
	}
	return 0, false
}

func cleanCode(c string) string {
	return strings.ToUpper(strings.NewReplacer(" ", "", "-", "").Replace(c))
}

func hashRecovery(c string) string {
	h := sha256.Sum256([]byte(cleanCode(c))) // 80 random bits: no slow hash needed
	return hex.EncodeToString(h[:])
}

// EnableTwoFactor turns two-factor login on if code proves the app has the secret, and
// returns new recovery codes. They are stored only as hashes.
func (s *Store) EnableTwoFactor(id, secret, code string) ([]string, error) {
	step, ok := matchTOTP(secret, cleanCode(code), time.Now(), 0)
	if !ok {
		return nil, ErrWrongCode
	}
	enc, err := s.keys.Encrypt(secret)
	if err != nil {
		return nil, err
	}
	var codes, hashes []string
	for range recoveryCount {
		b := make([]byte, 10)
		rand.Read(b)
		c := b32.EncodeToString(b)
		codes = append(codes, c[:4]+"-"+c[4:8]+"-"+c[8:12]+"-"+c[12:])
		hashes = append(hashes, hashRecovery(c))
	}
	err = s.update(id, func(u *User) error {
		u.TOTPSecret, u.TOTPLastStep, u.RecoveryHash, u.UpdatedAt = enc, step, hashes, time.Now().UTC()
		return nil
	})
	return codes, err
}

// UseCode spends an app code or a recovery code. recovery says which one it was.
func (s *Store) UseCode(id, code string) (recovery bool, err error) {
	code = cleanCode(code)
	err = s.update(id, func(u *User) error {
		secret, err := s.keys.Decrypt(u.TOTPSecret)
		if err != nil {
			return err
		}
		if step, ok := matchTOTP(secret, code, time.Now(), u.TOTPLastStep); ok && secret != "" {
			u.TOTPLastStep = step
			return nil
		}
		i := slices.Index(u.RecoveryHash, hashRecovery(code))
		if i < 0 {
			return ErrWrongCode
		}
		u.RecoveryHash = slices.Delete(u.RecoveryHash, i, i+1)
		recovery = true
		return nil
	})
	return recovery, err
}

// DisableTwoFactor removes the secret and recovery codes.
func (s *Store) DisableTwoFactor(id string) error {
	return s.update(id, func(u *User) error {
		u.TOTPSecret, u.TOTPLastStep, u.RecoveryHash, u.UpdatedAt = "", 0, nil, time.Now().UTC()
		return nil
	})
}

// CodeAt is the code an authenticator app shows at a time. Used by tests.
func CodeAt(secret string, at time.Time) string {
	c, _ := totpCode(secret, at.Unix()/totpPeriod)
	return c
}
