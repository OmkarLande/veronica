// Package secure holds the small crypto helpers Veronica needs:
// password hashing, signed session tokens and encryption of stored secrets.
package secure

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

const pbkdf2Iter = 600_000

// HashPassword returns "pbkdf2-sha256$<iter>$<salt>$<hash>".
func HashPassword(pw string) (string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	dk, err := pbkdf2.Key(sha256.New, pw, salt, pbkdf2Iter, 32)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("pbkdf2-sha256$%d$%s$%s", pbkdf2Iter,
		base64.RawStdEncoding.EncodeToString(salt), base64.RawStdEncoding.EncodeToString(dk)), nil
}

func CheckPassword(encoded, pw string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 4 || parts[0] != "pbkdf2-sha256" {
		return false
	}
	iter, err := strconv.Atoi(parts[1])
	if err != nil || iter < 10_000 {
		return false
	}
	salt, err1 := base64.RawStdEncoding.DecodeString(parts[2])
	want, err2 := base64.RawStdEncoding.DecodeString(parts[3])
	if err1 != nil || err2 != nil {
		return false
	}
	got, err := pbkdf2.Key(sha256.New, pw, salt, iter, len(want))
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(got, want) == 1
}

// Keys derives independent sub-keys from the master secret.
type Keys struct {
	session  []byte // signed form tokens; login cookies before teams
	session2 []byte // login cookies
	enc      []byte
}

func NewKeys(master []byte) *Keys {
	return &Keys{session: derive(master, "session"), session2: derive(master, "session-v2"), enc: derive(master, "encrypt")}
}

func derive(master []byte, label string) []byte {
	m := hmac.New(sha256.New, master)
	m.Write([]byte("veronica:" + label))
	return m.Sum(nil)
}

// Session is what the login cookie carries.
type Session struct {
	User  string    `json:"u"` // user ID
	Epoch int       `json:"e"` // must match the user's, see team.User
	At    time.Time `json:"a"` // when the password was last entered
	Exp   time.Time `json:"x"`
}

// SignSession returns the cookie value. Its key is separate from the one older versions
// used, so they reject each other's cookies.
func (k *Keys) SignSession(s Session) string {
	b, _ := json.Marshal(s)
	enc := base64.RawURLEncoding.EncodeToString(b)
	return enc + "." + sign(k.session2, enc)
}

func (k *Keys) VerifySession(tok string) (Session, bool) {
	var s Session
	enc, sig, _ := strings.Cut(tok, ".")
	if !hmac.Equal([]byte(sig), []byte(sign(k.session2, enc))) {
		return s, false
	}
	b, err := base64.RawURLEncoding.DecodeString(enc)
	if err != nil || json.Unmarshal(b, &s) != nil || time.Now().After(s.Exp) {
		return Session{}, false
	}
	return s, true
}

func sign(key []byte, s string) string {
	m := hmac.New(sha256.New, key)
	m.Write([]byte(s))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

// Encrypt seals plaintext with AES-256-GCM and returns "v1:<base64>".
func (k *Keys) Encrypt(plain string) (string, error) {
	if plain == "" {
		return "", nil
	}
	block, err := aes.NewCipher(k.enc)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	out := gcm.Seal(nonce, nonce, []byte(plain), nil)
	return "v1:" + base64.StdEncoding.EncodeToString(out), nil
}

func (k *Keys) Decrypt(s string) (string, error) {
	if s == "" {
		return "", nil
	}
	if !strings.HasPrefix(s, "v1:") {
		return "", errors.New("unknown ciphertext format")
	}
	raw, err := base64.StdEncoding.DecodeString(s[3:])
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(k.enc)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	if len(raw) < gcm.NonceSize() {
		return "", errors.New("ciphertext too short")
	}
	pt, err := gcm.Open(nil, raw[:gcm.NonceSize()], raw[gcm.NonceSize():], nil)
	if err != nil {
		return "", errors.New("cannot decrypt (was VERONICA_SECRET_KEY changed?)")
	}
	return string(pt), nil
}

// VerifyGitHubSignature checks an X-Hub-Signature-256 header.
func VerifyGitHubSignature(secret string, body []byte, header string) bool {
	if secret == "" || !strings.HasPrefix(header, "sha256=") {
		return false
	}
	m := hmac.New(sha256.New, []byte(secret))
	m.Write(body)
	want := "sha256=" + hex.EncodeToString(m.Sum(nil))
	return hmac.Equal([]byte(want), []byte(header))
}

// RandomToken returns n random bytes as hex.
func RandomToken(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

// MAC returns an HMAC of s with the session key (for signed form tokens).
func (k *Keys) MAC(s string) string { return sign(k.session, s) }
