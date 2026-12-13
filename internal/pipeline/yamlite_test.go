package pipeline

import (
	"encoding/json"
	"strings"
	"testing"
)

func mustJSON(t *testing.T, v any) string {
	var buf strings.Builder
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(buf.String())
}

func TestYAMLExample(t *testing.T) {
	src := `# Veronica pipeline
env: { NODE_ENV: production, TZ: "Europe/Berlin" }
dockerfile: Dockerfile
stages:
  - name: Lint
    image: node:22
    run: npm ci && npm run lint   # comment after value
  - build
  - name: Migrate
    on: app
    service: api
    run: |
      npm run migrate
      echo "done: #1"
  - deploy
  - name: Smoke test
    image: 'curlimages/curl'
    run: >-
      curl -fsS
      https://api.example.com/health
    timeout: 2m
tags: [a, "b c", d]
`
	v, err := ParseYAML(src)
	if err != nil {
		t.Fatal(err)
	}
	got := mustJSON(t, v)
	want := `{"dockerfile":"Dockerfile","env":{"NODE_ENV":"production","TZ":"Europe/Berlin"},"stages":[{"image":"node:22","name":"Lint","run":"npm ci && npm run lint"},"build",{"name":"Migrate","on":"app","run":"npm run migrate\necho \"done: #1\"\n","service":"api"},"deploy",{"image":"curlimages/curl","name":"Smoke test","run":"curl -fsS https://api.example.com/health","timeout":"2m"}],"tags":["a","b c","d"]}`
	if got != want {
		t.Fatalf("\n got %s\nwant %s", got, want)
	}
}

func TestYAMLNestedAndSeqUnderKey(t *testing.T) {
	src := "test:\n  image: golang:1.24\n  command: go test ./...\nstages:\n- build\n- deploy\nempty:\n"
	v, err := ParseYAML(src)
	if err != nil {
		t.Fatal(err)
	}
	if got := mustJSON(t, v); got != `{"empty":null,"stages":["build","deploy"],"test":{"command":"go test ./...","image":"golang:1.24"}}` {
		t.Fatal(got)
	}
}

func TestYAMLErrors(t *testing.T) {
	cases := map[string]string{
		"a: 1\n   b: 2\n":           "unexpected indentation",
		"a: 1\na: 2\n":              "duplicate key",
		"a: \"open\n":               "unterminated",
		"stages:\n\t- build\n":      "tabs",
		"just text without colon\n": "expected",
	}
	for src, want := range cases {
		_, err := ParseYAML(src)
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: want error containing %q, got %v", src, want, err)
		}
		if err != nil && !strings.Contains(err.Error(), "line ") {
			t.Errorf("%q: error should carry a line number: %v", src, err)
		}
	}
}
