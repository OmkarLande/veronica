// Veronica — a self-hosted control panel that drops your apps onto your server.
package main

import (
	"bufio"
	"context"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/OmkarLande/veronica/internal/audit"
	"github.com/OmkarLande/veronica/internal/config"
	"github.com/OmkarLande/veronica/internal/dockerx"
	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/server"
	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/internal/team"
	"github.com/OmkarLande/veronica/web"
)

var version = "dev"

// drainTimeout is how long a stopping Veronica waits for running builds. Docker must wait
// a little longer before it kills the container: stop_grace_period in the compose file.
const drainTimeout = 10 * time.Minute

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "hash-password":
			hashPassword()
			return
		case "gen-key":
			fmt.Println(secure.RandomToken(32))
			return
		case "reset-2fa":
			resetTwoFactor()
			return
		case "version":
			fmt.Println("veronica", version)
			return
		case "serve":
		default:
			fmt.Fprintln(os.Stderr, "usage: veronica [serve|hash-password|gen-key|reset-2fa|version]")
			os.Exit(2)
		}
	}
	serve()
}

func hashPassword() {
	fmt.Fprint(os.Stderr, "Password: ")
	pw, _ := bufio.NewReader(os.Stdin).ReadString('\n')
	pw = strings.TrimRight(pw, "\r\n")
	if len(pw) < 12 {
		fmt.Fprintln(os.Stderr, "\nUse at least 12 characters.")
		os.Exit(1)
	}
	h, err := secure.HashPassword(pw)
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(h)
}

// resetTwoFactor switches off the owner's two-factor login for when the phone and the
// recovery codes are gone. The running server notices and asks for a new setup.
func resetTwoFactor() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	t, err := team.Open(cfg.DataDir, secure.NewKeys(cfg.SecretKey), cfg.AdminUser, cfg.AdminPasswordHash)
	if err != nil {
		log.Fatal(err)
	}
	o := t.Owner()
	if err := t.DisableTwoFactor(o.ID); err != nil {
		log.Fatal(err)
	}
	if err := t.SignOut(o.ID); err != nil {
		log.Fatal(err)
	}
	audit.Open(cfg.DataDir).Write(audit.Entry{User: "server", IP: "-", Action: "2fa.reset", Target: o.Username})
	fmt.Printf("Two-factor login is off for %s and every session is signed out.\nSign in with the password to set it up again.\n", o.Username)
}

func serve() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	for _, d := range []string{"", "services", "builds", "logs", "tmp", "backups"} {
		if err := os.MkdirAll(cfg.DataDir+"/"+d, 0o700); err != nil {
			log.Fatalf("data dir: %v", err)
		}
	}
	keys := secure.NewKeys(cfg.SecretKey)
	st, err := store.Open(cfg.DataDir, keys)
	if err != nil {
		log.Fatalf("store: %v", err)
	}
	srv := server.New(cfg, keys, st, audit.Open(cfg.DataDir), web.FS())
	srv.Version = version

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	if err := dockerx.Ping(ctx); err != nil {
		log.Printf("warning: docker not reachable yet: %v", err)
	} else if err := dockerx.EnsureNetwork(ctx, cfg.AppNetwork); err != nil {
		log.Printf("warning: network %s: %v", cfg.AppNetwork, err)
	}
	if err := srv.ApplyRoutes(ctx); err != nil {
		log.Printf("warning: could not push routes to Caddy: %v", err)
	}
	cancel()

	// Builds start last, so a taken port or an early stop signal can't cut them off.
	ln, err := net.Listen("tcp", cfg.Addr)
	if err != nil {
		log.Fatal(err)
	}
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	if err := srv.ResumeBuilds(); err != nil {
		log.Printf("warning: could not resume all waiting builds: %v", err)
	}

	httpSrv := &http.Server{
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 120 * time.Second,
	}
	go func() {
		log.Printf("Veronica %s online at %s", version, cfg.Addr)
		if err := httpSrv.Serve(ln); err != nil && err != http.ErrServerClosed {
			log.Fatal(err)
		}
	}()
	<-stop
	// The dashboard stays up meanwhile. A second signal ends the wait.
	dctx, dcancel := context.WithTimeout(context.Background(), drainTimeout)
	go func() {
		<-stop
		dcancel()
	}()
	log.Println("Stopping once the running builds finish.")
	if n := srv.DrainBuilds(dctx); n > 0 {
		log.Printf("warning: stopping with %d unfinished builds", n)
	}
	dcancel()
	sctx, scancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer scancel()
	_ = httpSrv.Shutdown(sctx)
	log.Println("Veronica offline.")
}
