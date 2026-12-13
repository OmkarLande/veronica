package dockerx

import (
	"context"
	"os/exec"
	"testing"
)

// Runs only where a Docker daemon is reachable; guards against `docker ps`
// JSON gaining non-string fields again (Docker 29 added "Platform": {...}).
func TestListParsesCurrentDocker(t *testing.T) {
	if exec.Command("docker", "info").Run() != nil {
		t.Skip("no docker daemon")
	}
	out, err := Run(context.Background(), "ps", "-aq")
	if err != nil || out == "" {
		t.Skip("no containers to list")
	}
	cs, err := List(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(cs) == 0 {
		t.Fatal("docker ps has containers but List returned none")
	}
	if cs[0].Name == "" || cs[0].State == "" {
		t.Fatalf("fields not parsed: %+v", cs[0])
	}
}
