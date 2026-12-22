// Package dbx runs database work in throwaway containers on the app network,
// so Veronica itself never joins that network:
//
//   - queries / schema / ping → the Veronica DB agent (Node + pg/mysql2), built
//     automatically from files embedded in this binary
//   - dumps → official postgres / mysql client images (pg_dump / mysqldump)
package dbx

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/OmkarLande/veronica/internal/dockerx"
	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/store"
)

const (
	PostgresImage = "postgres:18-alpine" // pg_dump 18 can dump servers 9.2–18
	MySQLImage    = "mysql:8.4"
	agentTimeout  = 70 * time.Second // agent's own watchdog is 55s
	maxAgentOut   = 32 << 20
)

var mysqlUserRe = regexp.MustCompile(`^[A-Za-z0-9_.@%-]{1,80}$`)

//go:embed agent/agent.js agent/package.json agent/package-lock.json agent/Dockerfile
var agentFiles embed.FS

type Runner struct {
	Network    string
	TmpDir     string // under the shared data dir (same path on host)
	AgentImage string // optional override (VERONICA_DBAGENT_IMAGE)
	// Exec, if set, answers agent requests instead of a container (tests).
	Exec func(request []byte) (json.RawMessage, error)

	buildMu sync.Mutex
}

// network picks the docker network a DB client container joins.
func (r *Runner) network(c store.DBConn) string {
	if c.Network != "" {
		return c.Network
	}
	return r.Network
}

// HostFor maps a connection to its DOCKER_HOST (set by the server layer).
var HostFor = func(serverID string) string { return "" }

func (r *Runner) ctxFor(ctx context.Context, c store.DBConn) context.Context {
	return dockerx.WithHost(ctx, HostFor(c.ServerID))
}

// ---------------------------------------------------------------- agent

// QueryResult is the agent's response, passed through to the UI.
type QueryResult = json.RawMessage

type agentConn struct {
	Kind     string `json:"kind"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	User     string `json:"user"`
	Password string `json:"password"`
	Database string `json:"database"`
	SSLMode  string `json:"sslMode"`
}

type agentReq struct {
	Op       string    `json:"op"`
	Conn     agentConn `json:"conn"`
	SQL      string    `json:"sql,omitempty"`
	ReadOnly bool      `json:"readOnly"`
	MaxRows  int       `json:"maxRows,omitempty"`
	// OnlyReader refuses to run if the database user could write.
	OnlyReader bool `json:"onlyReader,omitempty"`
}

// Query runs a script (one or more statements) and returns the agent's JSON. With
// onlyReader it runs only if the database user itself can't write: readOnly is a session
// setting, and SQL can switch it off.
func (r *Runner) Query(ctx context.Context, c store.DBConn, sql string, readOnly, onlyReader bool) (json.RawMessage, error) {
	return r.agent(r.ctxFor(ctx, c), c, agentReq{Op: "query", Conn: toAgent(c), SQL: sql, ReadOnly: readOnly, OnlyReader: onlyReader, MaxRows: 5000})
}

// Schema returns tables with their columns; onlyReader as in Query.
func (r *Runner) Schema(ctx context.Context, c store.DBConn, onlyReader bool) (json.RawMessage, error) {
	return r.agent(r.ctxFor(ctx, c), c, agentReq{Op: "schema", Conn: toAgent(c), ReadOnly: true, OnlyReader: onlyReader})
}

// Ping checks the connection.
func (r *Runner) Ping(ctx context.Context, c store.DBConn) error { return r.ping(ctx, c, false) }

// CheckReader fails unless the connection works and its database user can't write.
func (r *Runner) CheckReader(ctx context.Context, c store.DBConn) error { return r.ping(ctx, c, true) }

func (r *Runner) ping(ctx context.Context, c store.DBConn, onlyReader bool) error {
	out, err := r.agent(r.ctxFor(ctx, c), c, agentReq{Op: "ping", Conn: toAgent(c), ReadOnly: true, OnlyReader: onlyReader})
	if err != nil {
		return err
	}
	var res struct {
		OK    bool `json:"ok"`
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(out, &res); err != nil {
		return err
	}
	if !res.OK {
		return errors.New(res.Error.Message)
	}
	return nil
}

func toAgent(c store.DBConn) agentConn {
	return agentConn{Kind: c.Kind, Host: c.Host, Port: c.Port, User: c.User, Password: c.Password, Database: c.Database, SSLMode: c.SSLMode}
}

func (r *Runner) agent(ctx context.Context, c store.DBConn, req agentReq) (json.RawMessage, error) {
	body, err := json.Marshal(req)
	if err != nil {
		return nil, err
	}
	if r.Exec != nil {
		return r.Exec(body)
	}
	img, err := r.ensureAgent(ctx)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, agentTimeout)
	defer cancel()
	name := "vero-dbq-" + secure.RandomToken(4)
	host := dockerx.HostOf(ctx)
	cmd := dockerx.Command(ctx, "run", "--rm", "-i", "--name", name,
		"--network", r.network(c), "--memory", "512m", "--cpus", "1", "--pids-limit", "128",
		"--read-only", "--tmpfs", "/tmp:size=16m", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
		"--label", "veronica.role=db-client", img)
	cmd.WaitDelay = 5 * time.Second
	cmd.Stdin = bytes.NewReader(body) // credentials travel on stdin only
	var stdout limitBuf
	var stderr bytes.Buffer
	stdout.max = maxAgentOut
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	runErr := cmd.Run()
	_ = dockerx.Command(dockerx.WithHost(context.Background(), host), "rm", "-f", name).Run() // in case the CLI was killed
	out := bytes.TrimSpace(stdout.Bytes())
	if len(out) > 0 && out[0] == '{' && json.Valid(out) {
		return json.RawMessage(append([]byte(nil), out...)), nil
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return nil, errors.New("query timed out")
	}
	if runErr != nil {
		return nil, fmt.Errorf("db agent failed: %s", cleanErr(stderr.String(), runErr))
	}
	return nil, errors.New("db agent returned no result")
}

// ensureAgent builds veronica-dbagent:<hash> from the embedded files when the target
// docker host doesn't have it. It inspects every time rather than caching: images get
// pruned, and a remembered tag then fails with "pull access denied".
func (r *Runner) ensureAgent(ctx context.Context) (string, error) {
	if r.AgentImage != "" {
		return r.AgentImage, nil
	}
	r.buildMu.Lock()
	defer r.buildMu.Unlock()
	host := dockerx.HostOf(ctx)
	h := sha256.New()
	_ = fs.WalkDir(agentFiles, "agent", func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			b, _ := agentFiles.ReadFile(p)
			h.Write([]byte(p))
			h.Write(b)
		}
		return nil
	})
	tag := "veronica-dbagent:" + hex.EncodeToString(h.Sum(nil))[:12]
	if dockerx.Command(ctx, "image", "inspect", tag).Run() == nil {
		return tag, nil
	}
	dir, err := os.MkdirTemp(r.TmpDir, "dbagent-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	err = fs.WalkDir(agentFiles, "agent", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := agentFiles.ReadFile(p)
		if err != nil {
			return err
		}
		return os.WriteFile(filepath.Join(dir, filepath.Base(p)), b, 0o644)
	})
	if err != nil {
		return "", err
	}
	bctx, cancel := context.WithTimeout(dockerx.WithHost(context.Background(), host), 10*time.Minute)
	defer cancel()
	out, err := dockerx.Command(bctx, "build", "-t", tag, "--label", "veronica.role=db-agent", dir).CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("building the DB agent image failed: %s", cleanErr(string(out), err))
	}
	return tag, nil
}

// ---------------------------------------------------------------- dumps

// Dump streams a gzipped logical dump into w.
func (r *Runner) Dump(ctx context.Context, c store.DBConn, w io.Writer) error {
	if err := os.MkdirAll(r.TmpDir, 0o700); err != nil {
		return err
	}
	name := "vero-dump-" + secure.RandomToken(4)
	credPath := filepath.Join(r.TmpDir, name+".cred")
	defer os.Remove(credPath)
	ctx = r.ctxFor(ctx, c)
	host := dockerx.HostOf(ctx)
	args := []string{"run", "--rm", "--name", name, "--network", r.network(c), "--memory", "1g", "--label", "veronica.role=db-client"}

	switch c.Kind {
	case "postgres":
		port := c.Port
		if port == 0 {
			port = 5432
		}
		ssl := c.SSLMode
		if ssl == "" {
			ssl = "prefer"
		}
		env := [][2]string{{"PGHOST", c.Host}, {"PGPORT", fmt.Sprint(port)}, {"PGUSER", c.User}, {"PGPASSWORD", c.Password},
			{"PGDATABASE", c.Database}, {"PGSSLMODE", ssl}, {"PGCONNECT_TIMEOUT", "10"}, {"PGAPPNAME", "veronica-backup"}}
		var b strings.Builder
		for _, kv := range env {
			if strings.ContainsAny(kv[1], "\n\r") {
				return fmt.Errorf("%s contains a newline", kv[0])
			}
			fmt.Fprintf(&b, "%s=%s\n", kv[0], kv[1])
		}
		if err := os.WriteFile(credPath, []byte(b.String()), 0o600); err != nil {
			return err
		}
		args = append(args, "--env-file", credPath, PostgresImage,
			"pg_dump", "--no-owner", "--no-privileges", "--clean", "--if-exists")
	case "mysql":
		port := c.Port
		if port == 0 {
			port = 3306
		}
		if strings.ContainsAny(c.Host+c.User+c.Password, "\n\r") {
			return errors.New("connection fields may not contain newlines")
		}
		// Env file is read by the local docker CLI, so this works on remote
		// servers too (no bind mount). Only options mysqldump understands.
		env := fmt.Sprintf("MYSQL_HOST=%s\nMYSQL_TCP_PORT=%d\nMYSQL_PWD=%s\n", c.Host, port, c.Password)
		if err := os.WriteFile(credPath, []byte(env), 0o600); err != nil {
			return err
		}
		if !mysqlUserRe.MatchString(c.User) {
			return errors.New("unsupported MySQL user name")
		}
		args = append(args, "--env-file", credPath, MySQLImage,
			"mysqldump", "--user="+c.User,
			"--single-transaction", "--routines", "--triggers", "--no-tablespaces", "--set-gtid-purged=OFF", c.Database)
	default:
		return fmt.Errorf("unsupported database kind %q", c.Kind)
	}

	gz := gzip.NewWriter(w)
	cmd := dockerx.Command(ctx, args...)
	cmd.WaitDelay = 5 * time.Second
	var stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = gz, &stderr
	err := cmd.Run()
	_ = dockerx.Command(dockerx.WithHost(context.Background(), host), "rm", "-f", name).Run()
	if err != nil {
		return fmt.Errorf("dump failed: %s", cleanErr(stderr.String(), err))
	}
	return gz.Close()
}

// ---------------------------------------------------------------- helpers

func cleanErr(stderr string, err error) string {
	s := strings.TrimSpace(stderr)
	if s == "" {
		return err.Error()
	}
	var keep []string
	for _, l := range strings.Split(s, "\n") {
		if strings.Contains(l, "Pulling") || strings.Contains(l, "Pull complete") || strings.Contains(l, "Download") ||
			strings.Contains(l, "Waiting") || strings.Contains(l, "Verifying") || strings.Contains(l, "Digest:") ||
			strings.Contains(l, "Status: Downloaded") || strings.Contains(l, "Unable to find image") ||
			strings.HasPrefix(strings.TrimSpace(l), "#") {
			continue
		}
		keep = append(keep, l)
	}
	if len(keep) > 6 {
		keep = keep[len(keep)-6:]
	}
	if len(keep) == 0 {
		return err.Error()
	}
	return strings.Join(keep, "\n")
}

type limitBuf struct {
	bytes.Buffer
	max int
}

func (l *limitBuf) Write(p []byte) (int, error) {
	if room := l.max - l.Len(); room > 0 {
		if len(p) > room {
			l.Buffer.Write(p[:room])
		} else {
			l.Buffer.Write(p)
		}
	}
	return len(p), nil
}
