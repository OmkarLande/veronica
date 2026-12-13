package pipeline

import "testing"

func TestComposeFiles(t *testing.T) {
	ok := []string{"", "docker-compose.yml", "deploy/a.yml:deploy/b.yml"}
	for _, f := range ok {
		if err := ValidateCompose("/opt/app", f, "", "main"); err != nil {
			t.Errorf("%q should be valid: %v", f, err)
		}
	}
	bad := []string{"a.yml:", ":b.yml", "a.yml:/etc/b.yml", "a.yml:../b.yml", "a.yml:b.yml;rm", "a.yml::b.yml"}
	for _, f := range bad {
		if err := ValidateCompose("/opt/app", f, "", "main"); err == nil {
			t.Errorf("%q should be rejected", f)
		}
	}
	cs := &composeState{file: "deploy/a.yml:deploy/b.yml"}
	if got, want := cs.compose(), "docker compose -f 'deploy/a.yml' -f 'deploy/b.yml'"; got != want {
		t.Errorf("compose() = %q, want %q", got, want)
	}
	cs = &composeState{file: "docker-compose.yml"}
	if got, want := cs.compose(), "docker compose -f 'docker-compose.yml'"; got != want {
		t.Errorf("compose() = %q, want %q", got, want)
	}
}
