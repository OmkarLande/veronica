package pipeline

import (
	"testing"

	"github.com/OmkarLande/veronica/internal/store"
)

func TestGitTokenFor(t *testing.T) {
	cases := []struct {
		name, repo, own, global, want string
	}{
		{"own token wins", "https://github.com/o/r", "own", "global", "own"},
		{"global for github", "https://github.com/o/r", "", "global", "global"},
		{"host is case-insensitive", "https://GitHub.com/o/r", "", "global", "global"},
		{"own token on other host", "https://gitlab.com/o/r", "own", "global", "own"},
		{"global never leaves github", "https://gitlab.com/o/r", "", "global", ""},
		{"lookalike host", "https://github.com.evil.example/o/r", "", "global", ""},
		{"credentials in url", "https://github.com@evil.example/o/r", "", "global", ""},
		{"no global token", "https://github.com/o/r", "", "", ""},
		{"bad url", "://nope", "", "global", ""},
	}
	for _, c := range cases {
		got := gitTokenFor(store.Project{RepoURL: c.repo, GitToken: c.own}, c.global)
		if got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}
