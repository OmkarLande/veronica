// Package servers lets Veronica manage other machines over SSH.
//
// Veronica owns one ed25519 key (data/ssh/id_ed25519). Each server gets a
// Host alias "vero-<id>" in data/ssh/config with its pinned host key in
// data/ssh/known_hosts (StrictHostKeyChecking yes). Docker on a server is used
// with DOCKER_HOST=ssh://vero-<id>; shell commands run via `ssh vero-<id>`.
// In the container, /root/.ssh/config is a symlink to data/ssh/config so the
// docker CLI's own ssh calls use the same settings.
package servers

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/OmkarLande/veronica/internal/store"
)

const LocalID = "local"

type Manager struct {
	dir   string // data/ssh
	store *store.Store
	mu    sync.Mutex
}

func New(dataDir string, st *store.Store) *Manager {
	return &Manager{dir: filepath.Join(dataDir, "ssh"), store: st}
}

func (m *Manager) keyPath() string    { return filepath.Join(m.dir, "id_ed25519") }
func (m *Manager) ConfigPath() string { return filepath.Join(m.dir, "config") }
func (m *Manager) knownHosts() string { return filepath.Join(m.dir, "known_hosts") }

// Alias is the ssh Host alias for a server.
func Alias(id string) string { return "vero-" + id }

// DockerHost returns the DOCKER_HOST for a server ("" = local daemon).
func DockerHost(id string) string {
	if id == "" || id == LocalID {
		return ""
	}
	return "ssh://" + Alias(id)
}

// ---------------------------------------------------------------- key

// PublicKey returns Veronica's public key, generating the pair on first use.
func (m *Manager) PublicKey() (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if b, err := os.ReadFile(m.keyPath() + ".pub"); err == nil {
		return strings.TrimSpace(string(b)), nil
	}
	if err := os.MkdirAll(m.dir, 0o700); err != nil {
		return "", err
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return "", err
	}
	host, _ := os.Hostname()
	comment := "veronica@" + host
	if err := os.WriteFile(m.keyPath(), marshalOpenSSHPrivate(pub, priv, comment), 0o600); err != nil {
		return "", err
	}
	line := "ssh-ed25519 " + base64.StdEncoding.EncodeToString(pubBlob(pub)) + " " + comment
	if err := os.WriteFile(m.keyPath()+".pub", []byte(line+"\n"), 0o644); err != nil {
		return "", err
	}
	return line, nil
}

func sshString(b []byte) []byte {
	out := make([]byte, 4+len(b))
	binary.BigEndian.PutUint32(out, uint32(len(b)))
	copy(out[4:], b)
	return out
}

func pubBlob(pub ed25519.PublicKey) []byte {
	return append(sshString([]byte("ssh-ed25519")), sshString(pub)...)
}

// marshalOpenSSHPrivate writes an unencrypted "openssh-key-v1" private key.
func marshalOpenSSHPrivate(pub ed25519.PublicKey, priv ed25519.PrivateKey, comment string) []byte {
	var check [4]byte
	_, _ = rand.Read(check[:])
	var p bytes.Buffer
	p.Write(check[:])
	p.Write(check[:])
	p.Write(sshString([]byte("ssh-ed25519")))
	p.Write(sshString(pub))
	p.Write(sshString(priv)) // 64 bytes: seed || public
	p.Write(sshString([]byte(comment)))
	for i := 1; p.Len()%8 != 0; i++ {
		p.WriteByte(byte(i))
	}
	var b bytes.Buffer
	b.WriteString("openssh-key-v1\x00")
	b.Write(sshString([]byte("none"))) // cipher
	b.Write(sshString([]byte("none"))) // kdf
	b.Write(sshString(nil))            // kdf options
	b.Write([]byte{0, 0, 0, 1})        // one key
	b.Write(sshString(pubBlob(pub)))
	b.Write(sshString(p.Bytes()))
	return pem.EncodeToMemory(&pem.Block{Type: "OPENSSH PRIVATE KEY", Bytes: b.Bytes()})
}

// ---------------------------------------------------------------- host keys

type HostKey struct {
	Line        string `json:"line"`        // known_hosts line as ssh-keyscan printed it
	Type        string `json:"type"`        // ssh-ed25519, ecdsa-sha2-nistp256, ssh-rsa
	Fingerprint string `json:"fingerprint"` // SHA256:...
}

var hostRe = regexp.MustCompile(`^[A-Za-z0-9.-]{1,253}$|^[0-9a-fA-F:]{2,45}$`)
var userRe = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,31}$`)

func ValidHost(h string) bool { return hostRe.MatchString(h) && !strings.HasPrefix(h, "-") }
func ValidUser(u string) bool { return userRe.MatchString(u) }

// Scan fetches a server's host keys (trust-on-first-use; the person confirms
// the fingerprint before it's pinned).
func Scan(ctx context.Context, host string, port int) ([]HostKey, error) {
	if !ValidHost(host) {
		return nil, errors.New("invalid host")
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "ssh-keyscan", "-T", "10", "-p", fmt.Sprint(port), "-t", "ed25519,ecdsa,rsa", "--", host).Output()
	if err != nil && len(out) == 0 {
		return nil, fmt.Errorf("could not reach %s:%d over SSH (%v)", host, port, err)
	}
	var keys []HostKey
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		f := strings.Fields(line)
		if len(f) < 3 {
			continue
		}
		blob, err := base64.StdEncoding.DecodeString(f[2])
		if err != nil {
			continue
		}
		sum := sha256.Sum256(blob)
		keys = append(keys, HostKey{Line: line, Type: f[1], Fingerprint: "SHA256:" + base64.RawStdEncoding.EncodeToString(sum[:])})
	}
	if len(keys) == 0 {
		return nil, fmt.Errorf("%s:%d returned no SSH host keys", host, port)
	}
	return keys, nil
}

// ---------------------------------------------------------------- config

// Sync rewrites data/ssh/config and known_hosts from the stored servers.
func (m *Manager) Sync() error {
	if _, err := m.PublicKey(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	var cfg, kh strings.Builder
	cfg.WriteString("# Managed by Veronica. Do not edit.\n")
	for _, s := range m.store.Servers() {
		fmt.Fprintf(&cfg, "\nHost %s\n  HostName %s\n  Port %d\n  User %s\n  IdentityFile %s\n  IdentitiesOnly yes\n"+
			"  UserKnownHostsFile %s\n  StrictHostKeyChecking yes\n  ConnectTimeout 10\n  ServerAliveInterval 15\n  ServerAliveCountMax 3\n"+
			"  ControlMaster auto\n  ControlPath /tmp/vero-ssh-%%C\n  ControlPersist 120\n  BatchMode yes\n",
			Alias(s.ID), s.Host, s.Port, s.User, m.keyPath(), m.knownHosts())
		for _, l := range s.HostKeys {
			kh.WriteString(l + "\n")
		}
	}
	if err := os.WriteFile(m.ConfigPath(), []byte(cfg.String()), 0o600); err != nil {
		return err
	}
	return os.WriteFile(m.knownHosts(), []byte(kh.String()), 0o600)
}

// ---------------------------------------------------------------- exec

// Command builds `ssh -F config vero-<id> -- <script>`. The script runs in the
// remote user's shell; callers must quote every dynamic value with Quote.
func (m *Manager) Command(ctx context.Context, id, script string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "ssh", "-F", m.ConfigPath(), Alias(id), "--", script)
	cmd.WaitDelay = 5 * time.Second
	return cmd
}

// Run executes a script on a server, streaming output to w.
func (m *Manager) Run(ctx context.Context, id, script string, w io.Writer) error {
	cmd := m.Command(ctx, id, script)
	cmd.Stdout, cmd.Stderr = w, w
	return cmd.Run()
}

// Quote single-quotes s for a POSIX shell.
func Quote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// Test checks SSH and Docker on a server; returns the Docker version.
func (m *Manager) Test(ctx context.Context, id string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var out bytes.Buffer
	err := m.Run(ctx, id, "docker version --format '{{.Server.Version}}'", &out)
	s := strings.TrimSpace(out.String())
	if err != nil {
		low := strings.ToLower(s)
		switch {
		case strings.Contains(low, "permission denied (publickey"):
			return "", errors.New("SSH refused Veronica's key. Add the public key to ~/.ssh/authorized_keys for that user")
		case strings.Contains(low, "host key verification failed"), strings.Contains(low, "remote host identification has changed"):
			return "", errors.New("the server's SSH host key doesn't match the pinned one. If the server was rebuilt, re-scan it in Veronica")
		case strings.Contains(low, "permission denied") && strings.Contains(low, "docker"):
			return "", errors.New("SSH works but this user can't use Docker. Add it to the docker group (sudo usermod -aG docker <user>) and reconnect")
		case strings.Contains(low, "command not found"):
			return "", errors.New("SSH works but Docker isn't installed on that server")
		}
		if s == "" {
			s = err.Error()
		}
		return "", errors.New(lastLines(s, 4))
	}
	return s, nil
}

func lastLines(s string, n int) string {
	l := strings.Split(strings.TrimSpace(s), "\n")
	if len(l) > n {
		l = l[len(l)-n:]
	}
	return strings.Join(l, "\n")
}
